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
  assert.equal(detail.getCell("C6").alignment.wrapText, true);
  assert.equal(detail.views[0].ySplit, 1);
});

test("file sheet batches keep async entry order without restoring equal lines for changes-only exports", async () => {
  const report = await compare({ mode: "text", left: "one", right: "one" });
  report.items = Array.from({ length: 65 }, (_, i) => ({
    ...report.items[0],
    path: `doc-${i}.txt`,
    details: {
      kind: "text",
      equal: true,
      differences: 0,
      sameText: "private line",
    },
  }));
  async function* entries() {
    for (const entry of report.items.entries()) yield entry;
  }
  const wb = new Workbook();
  await wb.xlsx.load(
    await excelReport(
      { ...report, layout: "per-file", changesOnly: true },
      entries(),
    ),
  );
  assert.equal(wb.worksheets.length, 67);
  for (const [index, sheet] of wb.worksheets.slice(2).entries()) {
    assert.equal(sheet.getCell("B1").text, report.items[index].path);
    assert.equal(sheet.rowCount, 4);
    assert.ok(!sheet.autoFilter);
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
