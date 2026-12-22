import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { excelReport, htmlReport } from "../core/export.mjs";
import { createHtmlReport } from "../core/html-report.mjs";
import { temporary, zip } from "./helpers.mjs";

const examples = new Map([
  ["data.txt", ["data.txt", ""]],
  ["a&b/data.txt", ["data.txt", "a&b"]],
  ["文件夹/data.txt", ["data.txt", "文件夹"]],
  ["app.war!/lib/api.jar!/data.txt", ["data.txt", "app.war!/lib/api.jar!"]],
  [
    "app.war!/lib/api.jar!/src/data.txt",
    ["data.txt", "app.war!/lib/api.jar!/src"],
  ],
  ["win\\src\\data.txt", ["data.txt", "win\\src"]],
]);

async function fixture(t) {
  const dir = await temporary(t);
  const paths = [];
  for (const side of ["before", "after"]) {
    const file = path.join(dir, side + ".zip");
    await fs.writeFile(
      file,
      await zip({
        "data.txt": side,
        "a&b/data.txt": side,
        "文件夹/data.txt": side,
        "app.war": await zip({
          "lib/api.jar": await zip({ "data.txt": side, "src/data.txt": side }),
        }),
        "win.txt": side,
      }),
    );
    paths.push(file);
  }
  const report = await compare({ mode: "files", paths });
  // ZIP entry names must use forward slashes. Model a Windows path in the
  // report itself, independently of the host running the tests.
  const win = report.items.find((item) => item.path === "win.txt");
  win.path = win.leftPath = win.rightPath = "win\\src\\data.txt";
  assert.deepEqual(
    new Set(report.items.map((item) => item.path)),
    new Set(examples.keys()),
  );
  return report;
}

const labels = {
  zh: ["文件清单", "文件名", "文件夹路径"],
  ja: ["ファイル一覧", "ファイル名", "フォルダーパス"],
};

for (const language of ["zh", "ja"]) {
  const [title, first, second] = labels[language];
  test(`${language} Excel overview separates filenames and directories without losing link identity`, async (t) => {
    const report = await fixture(t);
    for (const options of [
      { scope: "overview" },
      { layout: "combined" },
      { layout: "per-file" },
    ]) {
      const book = new Workbook();
      await book.xlsx.load(
        await excelReport({ ...report, language, ...options }),
      );
      const list = book.getWorksheet(title);
      assert.deepEqual(list.getRow(1).values.slice(1, 3), [first, second]);
      for (const [index, item] of report.items.entries()) {
        const row = list.getRow(index + 2);
        const filename = row.getCell(1);
        assert.deepEqual(
          [filename.text, row.getCell(2).text],
          examples.get(item.path),
        );
        if (options.scope === "overview") {
          assert.equal(filename.hyperlink, undefined);
        } else if (options.layout === "per-file") {
          const sheet = book.getWorksheet(row.getCell(list.columnCount).text);
          assert.equal(filename.hyperlink, `#'${sheet.name}'!A1`);
          assert.equal(sheet.getCell("B1").text, item.path);
          assert.equal(
            sheet.getCell("A1").hyperlink,
            `#'${title}'!A${row.number}`,
          );
        } else {
          const link = row.getCell(list.columnCount).hyperlink;
          const [, name, cell] = link.match(/^#'(.+)'!(A\d+)$/);
          assert.equal(book.getWorksheet(name).getCell(cell).text, item.path);
        }
      }
    }
  });

  test(`${language} HTML overview links duplicate filenames to their full original paths`, async (t) => {
    const report = { ...(await fixture(t)), language };
    const overview = htmlReport({ ...report, scope: "overview" });
    const combined = htmlReport(report);
    const pages = createHtmlReport(report, {
      folder: "pages",
      index: "index.html",
    });
    const details = report.items.map(pages.add);
    const index = pages.finish();
    for (const html of [overview, combined, index]) {
      const files = html
        .split('<section id="files">')[1]
        .split("</section>")[0];
      assert.ok(
        files.includes(`<thead><tr><th>${first}</th><th>${second}</th>`),
      );
      const rows = files
        .split("<tbody>")[1]
        .split("</tbody>")[0]
        .split("</tr>")
        .slice(0, -1);
      assert.equal(rows.length, report.items.length);
      for (const [i, item] of report.items.entries()) {
        const [name, folder] = examples.get(item.path);
        const link =
          html === index ? "pages/" + details[i].filename : "#file-" + i;
        const text = html === overview ? name : `<a href="${link}">${name}</a>`;
        assert.ok(
          rows[i].includes(
            `><td>${text}</td><td>${folder.replaceAll("&", "&amp;")}</td>`,
          ),
          rows[i],
        );
        if (html === overview) continue;
        const content =
          html === index
            ? details[i].content
            : combined
                .split(`<section id="file-${i}"`)[1]
                .split("</section>")[0];
        assert.ok(
          content.includes(`<h2>${item.path.replaceAll("&", "&amp;")}</h2>`),
        );
        assert.ok(content.includes(`#entry-${i}"`));
      }
    }
  });
}
