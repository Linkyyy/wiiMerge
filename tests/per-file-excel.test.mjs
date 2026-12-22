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

function linkedFiles(book, items) {
  const files = book.getWorksheet("文件清单");
  assert.equal(files.rowCount, items.length + 1);
  return items.map((item, i) => {
    const row = files.getRow(i + 2);
    const link = row.getCell(1);
    assert.equal(link.text, path.posix.basename(item.path));
    const folder = path.posix.dirname(item.path);
    assert.equal(row.getCell(2).text, folder === "." ? "" : folder);
    const sheet = book.getWorksheet(row.getCell(files.columnCount).text);
    assert.equal(link.hyperlink, `#'${sheet.name}'!A1`);
    assert.equal(sheet.getCell("A1").hyperlink, `#'文件清单'!A${row.number}`);
    assert.equal(sheet.getCell("B1").value, item.path);
    return sheet;
  });
}

test("per-file Excel links each input path to safe unique tabs and restores compact equal context", async () => {
  const report = await compare({ mode: "text", left: "a", right: "a" });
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
    details: {
      kind: "text",
      equal: true,
      differences: 0,
      sameText: "=SUM(1,2)",
    },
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
  const contents = (name) =>
    sheets
      .find((s) => s.getCell("B1").text === name)
      .getSheetValues()
      .flat()
      .join(" ");
  assert.match(
    contents("src/note.txt"),
    /same.*version 1.*version 2.*version 3/,
  );
  assert.match(contents("src/note⟦同名#2⟧.txt"), /归档条目版本信息.*copy 3/s);
  assert.match(contents("Price.class"), /Java 反编译.*return var1 \* 3;/);
  assert.match(contents("data.xlsx"), /工作表.*Data.*主键.*版本 C 值/);
  assert.match(contents("bad.xlsx"), /错误.*XLS/);
  assert.match(contents("same.war"), /MD5.*[0-9a-f]{32}/);
  assert.match(contents("data.bin"), /不存在.*SHA-256.*[0-9a-f]{64}/);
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
