import { test } from "node:test";
import assert from "node:assert/strict";
import Workbook from "exceljs/lib/doc/workbook.js";
import { read } from "@e965/xlsx";
import { compare } from "../core/compare.mjs";
import { excelReport } from "../core/export.mjs";

test("changes-only file sheets retain changed lines and set the filter to exported rows", async () => {
  const report = await compare({
    mode: "text",
    left: "hidden\nbefore\ntail",
    right: "hidden\nafter\nadded\ntail",
  });
  const wb = new Workbook();
  await wb.xlsx.load(
    await excelReport({ ...report, layout: "per-file", changesOnly: true }),
  );
  const detail = wb.worksheets[2];
  assert.equal(detail.autoFilter, "A5:E7");
  assert.equal(detail.rowCount, 7);
  assert.deepEqual(detail.getRow(6).values.slice(1), [
    "有差异",
    2,
    "before",
    2,
    "after",
  ]);
  assert.equal(detail.getCell("E7").value, "added");
  assert.equal(detail.getCell("E7").fill.fgColor.argb, "FFF0CE00");
  assert.equal(detail.getCell("A1").hyperlink, "#'文件清单'!A2");
  assert.equal(detail.getCell("A1").font.underline, true);
  assert.equal(detail.getCell("B1").font.bold, true);
  assert.equal(detail.getRow(1).height, 18);
  assert.equal(detail.getRow(5).height, 18);
  for (const column of ["C", "E"])
    assert.equal(detail.getColumn(column).width, 80);
  assert.equal(detail.getCell("C6").alignment.wrapText, true);
  assert.equal(detail.views[0].ySplit, 1);
});

test("async Excel sheet batches skip equal files while preserving file ordinals and original row links", async () => {
  const report = await compare({
    mode: "text",
    left: "private line\nbefore",
    right: "private line\nafter",
  });
  const changed = report.items[0];
  const equal = {
    ...changed,
    status: "equal",
    details: {
      kind: "text",
      equal: true,
      differences: 0,
      sameText: "private line",
    },
  };
  const count = 65;
  report.items = Array.from({ length: count * 2 }, (_, i) => ({
    ...(i % 2 ? changed : equal),
    path: `doc-${i}.txt`,
  }));
  report.summary = {
    ...report.summary,
    total: report.items.length,
    equal: count,
    changed: count,
  };
  async function* entries() {
    yield* report.items.entries();
  }
  const wb = new Workbook();
  await wb.xlsx.load(
    await excelReport(
      { ...report, layout: "per-file", changesOnly: true },
      entries(),
    ),
  );
  const list = wb.getWorksheet("文件清单");
  assert.equal(list.rowCount, report.items.length + 1);
  assert.equal(wb.worksheets.length, count + 2);
  for (const [i, sheet] of wb.worksheets.slice(2).entries()) {
    const index = i * 2 + 1;
    const path = report.items[index].path;
    const row = list.getRow(index + 2);
    const preceding = list.getRow(index + 1);
    assert.equal(preceding.getCell(1).value, report.items[index - 1].path);
    assert.equal(preceding.getCell(list.columnCount).text, "");
    assert.equal(sheet.name, String(index + 1).padStart(3, "0") + " " + path);
    assert.equal(sheet.getCell("B1").text, path);
    assert.equal(row.getCell(1).hyperlink, `#'${sheet.name}'!A1`);
    assert.equal(sheet.getCell("A1").hyperlink, `#'文件清单'!A${row.number}`);
    assert.equal(sheet.rowCount, 6);
    assert.equal(sheet.getCell("C6").text, "before");
    assert.equal(sheet.getCell("E6").text, "after");
    assert.ok(!sheet.getSheetValues().flat().includes("private line"));
  }
});

test("ExcelJS and SheetJS read literal control escapes, Unicode, whitespace, markup and formula-like source", async () => {
  const left = "  =1+2\t<&> \"' \x00 _x0041_ 🌐  ";
  const right = "=1+2 " + "  文档<&>".repeat(100) + "  ";
  const report = await compare({ mode: "text", left, right });
  const data = await excelReport(report);
  const wb = new Workbook();
  await wb.xlsx.load(data);
  assert.equal(wb.creator, "wiiMerge");
  assert.equal(wb.created.toISOString(), report.createdAt);
  const text = wb.getWorksheet("文本差异");
  assert.equal(text.getCell("D2").value, left);
  assert.equal(text.getCell("F2").value, right);
  const { Sheets } = read(data);
  assert.equal(Sheets["文件清单"].O2.l.Target, "#'文本差异'!A2");
  const sheet = Sheets["文本差异"];
  assert.equal(sheet.D2.v, left);
  assert.equal(sheet.F2.v, right);
  assert.equal(sheet.F2.f, undefined);
});
