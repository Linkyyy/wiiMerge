import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import fs from "node:fs/promises";
import path from "node:path";
import { temporary, workbook, zip } from "./helpers.mjs";
import { compare } from "../core/compare.mjs";
import { htmlReport, excelReport } from "../core/export.mjs";

test("HTML report is standalone, includes all statuses and escapes executable markup", async () => {
  const report = await compare({
    mode: "text",
    left: "<script>alert(1)</script>",
    right: '<img src=x onerror="alert(1)">',
  });
  const html = htmlReport(report);
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img "));
  assert.ok(html.includes("Content-Security-Policy"));
  assert.ok(html.includes("有差异 1"));
});

test("XLSX export round-trips non-ASCII, exact original contents and safe formula-like strings", async () => {
  const report = await compare({
    mode: "text",
    left: '=HYPERLINK("https://example.com","x")',
    right: "中文 <b>值</b>",
  });
  const buffer = await excelReport(report);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  assert.equal(wb.getWorksheet("比较摘要").getCell("B3").value, "左侧文本");
  const sheet = wb.getWorksheet("文本差异");
  assert.equal(sheet.getCell("D2").type, ExcelJS.ValueType.String);
  assert.equal(
    sheet.getCell("D2").value,
    '=HYPERLINK("https://example.com","x")',
  );
  assert.equal(sheet.getCell("F2").value, "中文 <b>值</b>");
  assert.equal(wb.getWorksheet("文件清单").rowCount, 2);
  assert.ok(wb.getWorksheet("Excel差异"));
  assert.ok(wb.getWorksheet("工作表清单"));
});

async function archiveReport(t) {
  const dir = await temporary(t);
  const paths = [];
  for (const name of ["A", "B", "C"]) {
    const filename = path.join(dir, name + ".jar");
    const archive = await zip({
      "data.txt": "match\nsensitiveOld-" + name + "\nextra-" + name,
      "next.txt": "return a < b" + name,
      "prices.xlsx": await workbook({ sheet: [["sensitivePrice-" + name]] }),
      "test.class": "invalid class " + name,
    });
    await fs.writeFile(filename, archive);
    paths.push(filename);
  }
  return compare({ mode: "files", paths });
}

test("overview exports include difference counts without content, hashes or dangling links", async (t) => {
  const report = await archiveReport(t);
  report.scope = "overview";
  const [text, next, excel, binary] = report.items;
  const html = htmlReport(report);
  assert.doesNotMatch(html, /sensitive|href="#file-|id="file-/);
  assert.ok(!html.includes(binary.details.hashes[0]));
  assert.match(html, /反编译失败/);
  assert.match(html, /<td>2 行<\/td>/);
  assert.match(html, /<td>1 个单元格<\/td>/);

  // Worker snapshots can omit all heavy rows without changing the overview.
  delete text.details.rows;
  delete next.details.rows;
  delete excel.details.changes;
  assert.equal(htmlReport(report), html);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await excelReport(report));
  assert.deepEqual(
    wb.worksheets.map((sheet) => sheet.name),
    ["比较摘要", "文件清单"],
  );
  const files = wb.getWorksheet("文件清单");
  assert.equal(files.getCell("N2").value, 2);
  assert.equal(files.getCell("O4").value, 1);
  assert.equal(files.getCell("P5").value, binary.details.note);
  for (const sheet of wb.worksheets)
    sheet.eachRow((row) => {
      const values = JSON.stringify(row.values);
      assert.doesNotMatch(values, /sensitive/);
      assert.ok(!values.includes(binary.details.hashes[0]));
    });
});

test("full reports link to the correct text, cell and binary details from the file overview", async (t) => {
  const report = await archiveReport(t);
  const html = htmlReport(report);
  assert.match(html, /href="#file-1">next.txt/);
  assert.match(html, /href="#entry-1"/);
  assert.match(html, /return a &lt; bB/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await excelReport(report));
  const files = wb.getWorksheet("文件清单");
  assert.equal(files.getCell("Q2").hyperlink, "#'文本差异'!A2");
  assert.equal(files.getCell("Q3").hyperlink, "#'文本差异'!A4");
  assert.equal(files.getCell("Q4").hyperlink, "#'Excel差异'!A2");
  assert.equal(files.getCell("Q5").hyperlink, "#'二进制指纹'!A2");
  assert.equal(
    wb.getWorksheet("文本差异").getCell("F4").value,
    "return a < bB",
  );
});
