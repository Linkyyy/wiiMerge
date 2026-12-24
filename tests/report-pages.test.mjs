import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { createTaskRunner } from "../core/task-runner.mjs";
import { Workspace } from "../core/workspace.mjs";
import { BULK_ITEMS } from "../core/inputs.mjs";
import { temporary, zip } from "./helpers.mjs";
import { priceClass } from "./fixtures/price-class.mjs";

async function prepare(t, root, request) {
  const runner = createTaskRunner(
    new URL("../core/worker.mjs", import.meta.url),
  );
  t.after(() => runner.close());
  const ws = new Workspace(runner.execute, root);
  const report = await compare(request);
  ws.add(report, request);
  return {
    ws,
    report,
    options: { id: report.id, format: "html", layout: "per-file" },
  };
}

async function readPages(target) {
  const index = await fs.readFile(target, "utf8");
  const links = [...index.matchAll(/href="([^"]+\/file-\d+\.html)"/gu)];
  const urls = links.map((m) => new URL(m[1], pathToFileURL(target)));
  assert.equal(new Set(urls.map((u) => u.href)).size, links.length);
  for (const url of urls)
    assert.equal(
      path.dirname(path.dirname(fileURLToPath(url))),
      path.dirname(target),
    );
  return {
    index,
    urls,
    async detail(i) {
      const html = await fs.readFile(urls[i], "utf8");
      const back = html.match(/<a href="([^"]+)">返回一览/)[1];
      const destination = new URL(back, urls[i]);
      assert.equal(fileURLToPath(destination), target);
      assert.equal(destination.hash, "#entry-" + i);
      assert.match(html, /Content-Security-Policy/);
      return html;
    },
  };
}

test("linked HTML pages preserve duplicates, drafts and escaped characters across user-chosen paths", async (t) => {
  const root = await temporary(t),
    paths = [];
  for (const version of ["before", "after"]) {
    const file = path.join(root, version + ".jar");
    await fs.writeFile(
      file,
      await zip([
        ["a/同名.sql", "v1-" + version],
        ["a/同名.sql", "v2-" + version],
        ["b/同名.sql", "<script>unsafe()</script>"],
        ["b/aa.bin", Buffer.from([0, 32])],
      ]),
    );
    paths.push(file);
  }
  const { ws, report, options } = await prepare(t, root, {
    mode: "files",
    paths,
  });
  const item = report.items.find((i) => i.duplicateVariant);
  const doc = await ws.open(report.id, item.key);
  ws.preview(doc.id, doc.left, "draft-copy");
  const target = path.join(root, "季度 #1 & 20% + 结果.html");
  assert.equal(await ws.exportReport(options, target), target);
  const pages = await readPages(target);
  assert.equal(pages.urls.length, 4);
  assert.match(pages.index, /未保存/);
  assert.doesNotMatch(pages.index, /v1-after|draft-copy|<section id="file-/);
  const details = await Promise.all(
    report.items.map((_, i) => pages.detail(i)),
  );
  assert.match(details.join(""), /v1-before/);
  assert.match(details.join(""), /&lt;script&gt;unsafe/);
  assert.doesNotMatch(details.join(""), /<script>/);
  assert.match(details[report.items.indexOf(item)], /draft-copy/);
  assert.doesNotMatch(details[report.items.indexOf(item)], /v1-before/);
  await ws.exportReport(options, target);
  const again = await readPages(target);
  assert.notEqual(again.urls[0].href, pages.urls[0].href);
  assert.equal(await pages.detail(0), details[0]);
});

test("per-file HTML keeps deferred content while Excel expands equal files only on request", async (t) => {
  const root = await temporary(t),
    paths = [];
  const pad = Object.fromEntries(
    Array.from({ length: BULK_ITEMS }, (_, i) => [i + ".txt", "same"]),
  );
  for (const side of ["one", "two", "three"]) {
    const name = path.join(root, side + ".zip");
    await fs.writeFile(
      name,
      await zip({
        ...pad,
        "Price.class": priceClass(),
        "change.txt": "side-" + side,
        "same.txt": "shared text",
        "data.bin": Buffer.from([0, 1]),
      }),
    );
    paths.push(name);
  }
  const { ws, report, options } = await prepare(t, root, {
    mode: "files",
    paths,
  });
  const target = path.join(root, "custom.html");
  const find = (name) => report.items.findIndex((item) => item.path === name);
  assert.ok(report.items[find("Price.class")].details.classBytes);
  assert.equal(report.items[find("same.txt")].details.sameText, "shared text");
  await ws.exportReport(options, target);
  const pages = await readPages(target);
  assert.equal(pages.urls.length, report.items.length);
  assert.match(await pages.detail(find("Price.class")), /return var1 \* 1;/);
  assert.match(
    await pages.detail(find("change.txt")),
    /side-one.*side-two.*side-three/s,
  );
  assert.match(await pages.detail(find("same.txt")), /shared text/);
  assert.match(await pages.detail(find("data.bin")), /SHA-256/);
  const xlsx = path.join(root, "custom.xlsx");
  await ws.exportReport({ ...options, format: "xlsx" }, xlsx);
  const wb = new Workbook();
  await wb.xlsx.readFile(xlsx);
  const files = wb.getWorksheet("文件清单");
  assert.equal(files.rowCount, report.items.length + 1);
  assert.equal(wb.worksheets.length, 3);
  for (const name of ["Price.class", "same.txt", "data.bin"]) {
    const row = files.getRow(find(name) + 2);
    assert.equal(row.getCell(1).value, name);
    assert.equal(row.getCell(3).text, "一致");
    assert.equal(row.getCell(files.columnCount).text, "");
  }
  const changed = files.getRow(find("change.txt") + 2);
  const detail = wb.worksheets[2];
  assert.equal(changed.getCell(1).hyperlink, `#'${detail.name}'!A1`);
  assert.equal(
    detail.getCell("A1").hyperlink,
    `#'文件清单'!A${changed.number}`,
  );
  assert.match(
    detail.getSheetValues().flat().join(" "),
    /side-one.*side-two.*side-three/s,
  );
  await ws.exportReport(
    { ...options, format: "xlsx", includeEqualSheets: true },
    xlsx,
  );
  const all = new Workbook();
  await all.xlsx.readFile(xlsx);
  assert.equal(all.worksheets.length, report.items.length + 2);
  const list = all.getWorksheet("文件清单");
  const values = (name) => {
    const row = list.getRow(find(name) + 2);
    const sheet = all.getWorksheet(row.getCell(list.columnCount).text);
    assert.equal(row.getCell(1).hyperlink, `#'${sheet.name}'!A1`);
    assert.equal(sheet.getCell("A1").hyperlink, `#'文件清单'!A${row.number}`);
    return sheet.getSheetValues().flat();
  };
  assert.match(values("Price.class").join(" "), /return var1 \* 1;/);
  assert.equal(values("same.txt").filter((v) => v === "shared text").length, 3);
  assert.match(values("data.bin").join(" "), /SHA-256/);
  assert.ok(report.items[find("Price.class")].details.classBytes);
});

test("invalid options and failed exports leave the previous index and unrelated directories intact", async (t) => {
  const root = await temporary(t);
  const target = path.join(root, "keep.html");
  await fs.writeFile(target, "old contents");
  await fs.mkdir(path.join(root, "keep_files"));
  const ws = new Workspace(async (job) => {
    await fs.writeFile(
      path.join(job.pages.directory, "partial.html"),
      "partial",
    );
    throw new Error("任务已取消");
  }, root);
  const input = { mode: "text", left: "a", right: "b" };
  const report = ws.add(await compare(input), input);
  const options = { id: report.id, format: "html", layout: "per-file" };
  await assert.rejects(
    ws.exportReport({ ...options, scope: "overview" }, target),
    /仅适用/,
  );
  await assert.rejects(
    ws.exportReport({ ...options, layout: "unknown" }, target),
    /布局/,
  );
  await assert.rejects(ws.exportReport(options, target), /任务已取消/);
  assert.equal(await fs.readFile(target, "utf8"), "old contents");
  assert.deepEqual((await fs.readdir(root)).sort(), [
    "keep.html",
    "keep_files",
  ]);
});
