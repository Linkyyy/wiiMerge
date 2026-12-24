import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { createTaskRunner } from "../core/task-runner.mjs";
import { Workspace } from "../core/workspace.mjs";
import { temporary, zip } from "./helpers.mjs";

const reviewHeaders = ["確認者", "確認結果", "確認コメント"];
const both = { summaryRow: true, reviewColumns: true };

function checkReviewWidths(sheet) {
  assert.deepEqual(
    sheet.columns.slice(-3).map((column) => column.width),
    [12, 13, 24],
  );
}

async function exportWorkbook(t, options) {
  const root = await temporary(t);
  const paths = [];
  for (const side of ["before", "after"]) {
    const file = path.join(root, side + ".zip");
    await fs.writeFile(
      file,
      await zip({ "z-diff.txt": side, "same.txt": "unchanged" }),
    );
    paths.push(file);
  }
  const runner = createTaskRunner(
    new URL("../core/worker.mjs", import.meta.url),
  );
  t.after(() => runner.close());
  const ws = new Workspace(runner.execute, root);
  const request = { mode: "files", paths };
  const { id } = ws.add(await compare(request), request);
  const target = path.join(root, "review.xlsx");
  await ws.exportReport({ id, format: "xlsx", ...options }, target);
  const book = new Workbook();
  await book.xlsx.readFile(target);
  return book;
}

function checkList(book, { summaryRow, reviewColumns }) {
  const files = book.getWorksheet("文件清单");
  const header = summaryRow ? 2 : 1;
  if (summaryRow) assert.match(files.getCell("A1").text, /^统计/);
  const headers = files.getRow(header).values;
  assert.deepEqual(headers.slice(1, 4), ["文件名", "文件夹路径", "状态"]);
  if (reviewColumns) {
    assert.deepEqual(headers.slice(-3), reviewHeaders);
    checkReviewWidths(files);
  } else for (const name of reviewHeaders) assert.ok(!headers.includes(name));
  const last = files.getColumn(headers.length - 1).letter;
  assert.equal(files.autoFilter, `A${header}:${last}${header + 2}`);
  assert.equal(files.rowCount, header + 2);
  const rows = files.getRows(header + 1, 2);
  const diff = rows.find((row) => row.getCell(1).text === "z-diff.txt");
  const same = rows.find((row) => row.getCell(1).text === "same.txt");
  assert.equal(diff.getCell(2).text, "");
  assert.equal(diff.getCell(3).text, "有差异");
  assert.equal(same.getCell(2).text, "");
  assert.equal(same.getCell(3).text, "一致");
  if (reviewColumns) {
    for (const row of rows)
      for (const name of reviewHeaders)
        assert.equal(row.getCell(headers.indexOf(name)).text, "");
  }
  return { headers, diff, same };
}

for (const [label, options] of [
  ["defaults", {}],
  ["review columns alone", { reviewColumns: true }],
  ["summary row alone", { summaryRow: true }],
  ["both options", both],
]) {
  test(`combined Excel keeps headers, filter and detail links aligned with ${label}`, async (t) => {
    const book = await exportWorkbook(t, options);
    const { headers, diff } = checkList(book, options);
    const link = diff.getCell(headers.indexOf("查看明细")).hyperlink;
    assert.match(link, /^#'文本差异'!A\d+$/);
    const target = book.getWorksheet("文本差异").getCell(link.split("!")[1]);
    assert.equal(target.text, "z-diff.txt");
    const values = target.worksheet.getRow(target.row).values;
    assert.ok(values.includes("before") && values.includes("after"));
    const cells = book.getWorksheet("Excel差异");
    for (const column of ["D", "F"])
      assert.equal(target.worksheet.getColumn(column).width, 52);
    for (const column of ["G", "I"])
      assert.equal(cells.getColumn(column).width, 52);
    if (options.reviewColumns) checkReviewWidths(target.worksheet);
  });
}

test("per-file Excel skips the equal tab and returns to the correct list row after summary and equal rows", async (t) => {
  const book = await exportWorkbook(t, { layout: "per-file", ...both });
  const { headers, diff, same } = checkList(book, both);
  const sheetColumn = headers.indexOf("工作表");
  assert.equal(book.worksheets.length, 3);
  assert.match(
    book.getWorksheet("文件清单").getCell("A1").text,
    /共 2 项.*有差异 1.*一致 1/,
  );
  assert.equal(same.getCell(1).value, "same.txt");
  assert.equal(same.getCell(1).hyperlink, undefined);
  assert.equal(same.getCell(sheetColumn).text, "");
  const sheet = book.getWorksheet(diff.getCell(sheetColumn).text);
  assert.equal(diff.getCell(1).hyperlink, `#'${sheet.name}'!A1`);
  assert.equal(diff.number, 4);
  assert.equal(sheet.getCell("A2").hyperlink, "#'文件清单'!A4");
  const values = sheet.getSheetValues().flat();
  assert.ok(values.includes("z-diff.txt") && values.includes("after"));
});

test("overview Excel retains summary and review columns without detail links", async (t) => {
  const book = await exportWorkbook(t, { scope: "overview", ...both });
  const { headers, diff, same } = checkList(book, both);
  assert.ok(!headers.includes("查看明细"));
  assert.equal(book.getWorksheet("文本差异"), undefined);
  for (const row of [diff, same])
    assert.equal(row.getCell(1).hyperlink, undefined);
});

test("Excel export options reject non-boolean values before writing", async (t) => {
  const root = await temporary(t);
  const ws = new Workspace(
    ({ output }) => fs.writeFile(output, "unexpected export"),
    root,
  );
  const input = { mode: "text", left: "old", right: "new" };
  const { id } = ws.add(await compare(input), input);
  const file = path.join(root, "existing.xlsx");
  await fs.writeFile(file, "original");
  for (const options of [
    { reviewColumns: "false" },
    { summaryRow: 1 },
    { includeEqualSheets: "false" },
  ]) {
    await assert.rejects(
      ws.exportReport({ id, format: "xlsx", ...options }, file),
      /导出选项/,
    );
  }
  assert.equal(await fs.readFile(file, "utf8"), "original");
});

test("Japanese sheets use white content, highlighted changes and real line numbers while preserving input text", async () => {
  const report = await compare({
    mode: "text",
    left: "文件\nunchanged\nold\nremoved\nend",
    right: "文件\nunchanged\nnew\nend\nadded",
  });
  const { excelReport } = await import("../core/export.mjs");
  const book = new Workbook();
  await book.xlsx.load(
    await excelReport({
      ...report,
      ...both,
      language: "ja",
      layout: "per-file",
    }),
  );
  const files = book.getWorksheet("ファイル一覧");
  assert.ok(files.getCell("A1").text.includes("合計 1 件"));
  assert.deepEqual(files.getRow(2).values.slice(1, 3), [
    "ファイル名",
    "フォルダーパス",
  ]);
  assert.equal(files.getCell("A3").text, "テキスト比較");
  assert.equal(files.getCell("B3").text, "");
  const detail = book.worksheets[2];
  assert.match(
    detail.getCell("A1").text,
    /集計.*差分 3 行.*変更 1.*追加 1.*削除 1.*一致 3/,
  );
  assert.equal(detail.getCell("A2").hyperlink, "#'ファイル一覧'!A3");
  assert.equal(detail.getCell("C2").text, "左側のテキスト");
  assert.equal(detail.getRow(1).height, 24);
  assert.equal(detail.getRow(2).height, 18);
  assert.deepEqual(detail.getRow(2).values.slice(-3), reviewHeaders);
  checkReviewWidths(detail);
  assert.equal(detail.autoFilter, "A2:H8");
  assert.equal(detail.views[0].ySplit, 2);
  assert.equal(detail.getCell("C3").value, "文件");
  assert.equal(detail.getCell("D8").value, 5);
  const color = (cell) => detail.getCell(cell).fill.fgColor.argb;
  assert.equal(color("C3"), "FFFFFFFF");
  for (const cell of ["C5", "E5", "C6", "E8"])
    assert.equal(color(cell), "FFF0CE00");
  for (const cell of ["E6", "C8"]) assert.equal(color(cell), "FFBFBFBF");
  for (const column of ["F", "G", "H"]) {
    assert.equal(color(column + "2"), "FFA9D08E");
    assert.equal(color(column + "5"), "FFFFFFFF");
    assert.equal(detail.getCell(column + "5").value, null);
  }
});

test("Excel Java notice follows the selected language without becoming a counted source row", async () => {
  const report = await compare({
    mode: "text",
    left: "package a;\nold",
    right: "package a;\nnew",
  });
  const item = report.items[0];
  item.type = "class";
  item.path = "sample.class";
  const { excelReport } = await import("../core/export.mjs");
  for (const language of ["zh", "ja"]) {
    const book = new Workbook();
    await book.xlsx.load(
      await excelReport({
        ...report,
        ...both,
        mode: "files",
        language,
        layout: "per-file",
      }),
    );
    const sheet = book.worksheets[2];
    assert.match(
      sheet.getCell("A1").text,
      language === "ja" ? /差分 1 行/ : /差异 1 行/,
    );
    assert.match(
      sheet.getCell("A3").text,
      language === "ja" ? /逆コンパイル/ : /反编译生成/,
    );
    assert.equal(sheet.getCell("B4").value, 1);
    assert.equal(sheet.getCell("C4").value, "package a;");
    for (const column of ["C", "E"])
      assert.equal(sheet.getColumn(column).width, 80);
    assert.equal(sheet.getCell("D5").value, 2);
  }
});
