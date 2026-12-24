import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { excelReport } from "../core/export.mjs";
import { MAX_DIFF_ROWS } from "../core/text.mjs";
import { priceClass } from "./fixtures/price-class.mjs";
import { temporary, workbook, zip } from "./helpers.mjs";

async function readBack(report) {
  const book = new Workbook();
  await book.xlsx.load(await excelReport({ ...report, layout: "per-file" }));
  return book;
}

function linkedFiles(book, items, { includeEqualSheets = false } = {}) {
  const files = book.getWorksheet("文件清单");
  assert.equal(files.rowCount, items.length + 1);
  return items.flatMap((item, i) => {
    const row = files.getRow(i + 2);
    const link = row.getCell(1);
    assert.equal(link.text, path.posix.basename(item.path));
    const folder = path.posix.dirname(item.path);
    assert.equal(row.getCell(2).text, folder === "." ? "" : folder);
    const target = row.getCell(files.columnCount);
    if (item.status === "equal" && !includeEqualSheets) {
      assert.equal(link.value, path.posix.basename(item.path));
      assert.equal(link.hyperlink, undefined);
      assert.equal(target.text, "");
      return [];
    }
    const sheet = book.getWorksheet(target.text);
    assert.ok(sheet, item.path);
    assert.equal(link.hyperlink, `#'${sheet.name}'!A1`);
    assert.equal(sheet.getCell("A1").hyperlink, `#'文件清单'!A${row.number}`);
    assert.equal(sheet.getCell("B1").value, item.path);
    return sheet;
  });
}

test("per-file Excel links changed paths to safe unique tabs and retains equal lines as context", async () => {
  const report = await compare({
    mode: "text",
    left: "=SUM(1,2)\nbefore",
    right: "=SUM(1,2)\nafter",
  });
  const paths = [
    "src/History",
    "比较摘要",
    "文件清单",
    "a/README",
    "b/ReadMe",
    "'[]*?:!#%'",
    "文档/" + "🍎".repeat(16) + ".java",
    "x/" + "🍎".repeat(18) + ".java",
  ];
  report.items = paths.map((path) => ({
    ...report.items[0],
    path,
  }));
  const book = await readBack(report);
  const sheets = linkedFiles(book, report.items);
  assert.equal(book.worksheets.length, 2 + paths.length);
  assert.equal(
    new Set(sheets.map((s) => s.name.toLowerCase())).size,
    paths.length,
  );
  for (const s of sheets) {
    assert.ok(s.name.length <= 31 && s.name.isWellFormed());
    assert.doesNotMatch(s.name, /[\\/*?:[\]'!#%]/);
    assert.equal(s.getCell("C6").value, "=SUM(1,2)");
    assert.equal(s.getCell("E6").value, "=SUM(1,2)");
  }
  assert.match(sheets.at(-1).name, /🍎.*\.java$/);
  const overview = await readBack({ ...report, scope: "overview" });
  assert.equal(overview.worksheets.length, 2);
  assert.equal(
    overview.getWorksheet("文件清单").getCell("A2").hyperlink,
    undefined,
  );
});

test("multi-version sheets retain text, Java, spreadsheet, binary, archive, warnings and errors", async (t) => {
  const root = await temporary(t);
  const stable = await zip({ "omitted.txt": "stable" });
  const paths = [];
  for (const n of [1, 2, 3]) {
    const file = path.join(root, n + ".zip");
    await fs.writeFile(
      file,
      await zip([
        ["src/note.txt", "same\nversion " + n],
        ["src/note.txt", "copy " + n],
        ["Price.class", priceClass(n)],
        ["data.xlsx", await workbook({ Data: [[n]] })],
        ["bad.xlsx", "broken"],
        ["same.war", stable],
        ...(n === 2 ? [] : [["data.bin", Buffer.from([0, n])]]),
      ]),
    );
    paths.push(file);
  }
  const report = await compare({ mode: "files", paths });
  const book = await readBack(report);
  const sheets = linkedFiles(book, report.items);
  assert.ok(
    book.getWorksheet("文件夹与归档") && book.getWorksheet("归档重复路径"),
  );
  assert.equal(book.worksheets.length, sheets.length + 4);
  const sheetFor = (name) => sheets.find((s) => s.getCell("B1").text === name);
  const contents = (name) => sheetFor(name).getSheetValues().flat().join(" ");
  assert.match(
    contents("src/note.txt"),
    /same.*version 1.*version 2.*version 3/,
  );
  assert.match(contents("src/note⟦同名#2⟧.txt"), /归档条目版本信息.*copy 3/s);
  assert.match(contents("Price.class"), /Java 反编译.*return var1 \* 3;/);
  assert.match(contents("data.xlsx"), /工作表.*Data.*主键.*版本 C 值/);
  for (const column of ["F", "H", "J"])
    assert.equal(sheetFor("data.xlsx").getColumn(column).width, 52);
  assert.match(contents("bad.xlsx"), /错误.*XLS/);
  const archive = report.items.findIndex((item) => item.path === "same.war");
  assert.equal(report.items[archive].status, "equal");
  const list = book.getWorksheet("文件清单");
  const note = list
    .getRow(archive + 2)
    .getCell(list.getRow(1).values.indexOf("说明"));
  assert.match(note.text, /MD5.*[0-9a-f]{32}/);
  assert.equal(sheets.length, report.items.length - 1);
  assert.match(contents("data.bin"), /不存在.*SHA-256.*[0-9a-f]{64}/);
});

test("one-sided empty files still get tabs even when the content comparison finds no changed lines", async (t) => {
  const root = await temporary(t);
  const paths = [];
  for (const side of ["left", "right"]) {
    const file = path.join(root, side + ".zip");
    await fs.writeFile(
      file,
      await zip({
        "a.txt": "same",
        [side + ".txt"]: "",
        "middle.txt": "same",
        "z.txt": side,
      }),
    );
    paths.push(file);
  }
  const report = await compare({ mode: "files", paths });
  assert.deepEqual(
    report.items.map((item) => item.status),
    ["equal", "removed", "equal", "added", "changed"],
  );
  const book = await readBack({ ...report, changesOnly: true });
  const sheets = linkedFiles(book, report.items);
  assert.equal(book.worksheets.length, 5);
  assert.deepEqual(
    sheets.map((sheet) => sheet.getCell("B1").text),
    ["left.txt", "right.txt", "z.txt"],
  );
});

test("all-equal per-file Excel retains the full localized list and statistics, combined Excel retains binary and sheet details", async (t) => {
  const root = await temporary(t);
  const paths = [];
  const data = await workbook({ Data: [["unchanged"]] });
  for (const version of ["BEFORE", "before"]) {
    const file = path.join(root, paths.length + 1 + ".zip");
    await fs.writeFile(
      file,
      await zip({
        "data.bin": Buffer.from([0, 1]),
        "prices.xlsx": data,
        "same.txt": version,
      }),
    );
    paths.push(file);
  }
  const report = await compare({
    mode: "files",
    paths,
    rules: { ignoreCase: true },
  });
  assert.equal(report.summary.equal, 3);
  const book = await readBack({ ...report, language: "ja", summaryRow: true });
  assert.deepEqual(
    book.worksheets.map((sheet) => sheet.name),
    ["比較概要", "ファイル一覧"],
  );
  const list = book.getWorksheet("ファイル一覧");
  assert.match(list.getCell("A1").text, /合計 3 件.*一致 3/);
  assert.equal(list.rowCount, 5);
  const sheetColumn = list.getRow(2).values.indexOf("シート");
  assert.ok(sheetColumn > 0);
  for (const [i, item] of report.items.entries()) {
    const row = list.getRow(i + 3);
    assert.equal(row.getCell(1).value, item.path);
    assert.equal(row.getCell(1).hyperlink, undefined);
    assert.equal(row.getCell(3).text, "一致");
    assert.equal(row.getCell(sheetColumn).text, "");
  }

  const options = { includeEqualSheets: true };
  const all = await readBack({ ...report, ...options });
  const sheets = linkedFiles(all, report.items, options);
  assert.equal(sheets.length, 3);
  assert.equal(all.worksheets.length, 5);
  const text = sheets.find((s) => s.getCell("B1").text === "same.txt");
  assert.ok(text.getColumn("C").values.includes("BEFORE"));
  assert.ok(text.getColumn("E").values.includes("before"));

  const combined = new Workbook();
  await combined.xlsx.load(
    await excelReport({ ...report, layout: "combined" }),
  );
  const files = combined.getWorksheet("文件清单");
  assert.equal(files.getCell("A2").text, "data.bin");
  assert.equal(
    files.getRow(2).getCell(files.columnCount).hyperlink,
    "#'二进制指纹'!A2",
  );
  assert.equal(files.getCell("A3").text, "prices.xlsx");
  assert.equal(
    files.getRow(3).getCell(files.columnCount).hyperlink,
    "#'工作表清单'!A2",
  );
});

test("per-file Excel flags row truncation and preserves valid Unicode at the cell limit", async () => {
  const prefix = "line\n".repeat(MAX_DIFF_ROWS);
  const report = await compare({
    mode: "text",
    left: prefix + "x".repeat(32719) + "🌐".repeat(40),
    right: prefix + "right",
  });
  const book = await readBack(report);
  const [sheet] = linkedFiles(book, report.items);
  const values = sheet.getSheetValues().flat();
  assert.ok(values.includes("明细截断"));
  const truncated = values.find(
    (v) => typeof v === "string" && v.includes("超过 Excel"),
  );
  assert.ok(truncated.length <= 32767 && truncated.isWellFormed());
  assert.ok(values.includes("right"));
});
