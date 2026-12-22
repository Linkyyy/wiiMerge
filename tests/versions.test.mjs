import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { excelReport, htmlReport } from "../core/export.mjs";
import { overviewTree, treeRows } from "../core/tree.mjs";
import { temporary, workbook, zip } from "./helpers.mjs";

test("three text files align shared insertions and preserve each version's line numbers", async (t) => {
  const dir = await temporary(t);
  const texts = [
    "Start\nShared\nA-value\nTail\n",
    "start\nextra\ninserted\nshared\nB-value\ntail\n",
    "# ignore\nstart\ninserted\nshared\nC-value\ntail\n",
  ];
  const paths = [];
  for (const [i, content] of texts.entries()) {
    const filename = path.join(dir, `version-${i}.txt`);
    await fs.writeFile(filename, content);
    paths.push(filename);
  }
  const report = await compare({
    mode: "files",
    paths,
    rules: { ignoreCase: true, ignoreLines: ["^#"] },
  });
  assert.deepEqual(report.paths, paths);
  assert.equal(report.summary.changed, 1);
  const { rows } = report.items[0].details;
  assert.deepEqual(
    rows.map((row) => row.status),
    ["equal", "missing", "missing", "equal", "changed", "equal", "equal"],
  );
  assert.deepEqual(rows[2].values, [
    null,
    { line: 3, text: "inserted" },
    { line: 3, text: "inserted" },
  ]);
  assert.deepEqual(
    rows[4].values.map((value) => value.text),
    ["A-value", "B-value", "C-value"],
  );
});

test("four folder versions retain missing files, empty folders and nested archive variants", async (t) => {
  const dir = await temporary(t);
  const paths = ["A", "B", "C", "D"].map((label) => path.join(dir, label));
  const stable = await zip({ "config.txt": "stable" });
  const before = await zip({ "config.txt": "before" });
  const updated = await zip({ "config.txt": "updated" });
  for (const [i, root] of paths.entries()) {
    const folder = path.join(root, i === 3 ? "SRC" : "src");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "same.txt"), "same");
    if (i >= 1)
      await fs.writeFile(path.join(folder, "partial.txt"), `version ${i}`);
    if (i === 3) await fs.mkdir(path.join(folder, "only-empty"));
    await fs.writeFile(
      path.join(root, "app.war"),
      await zip([
        ["lib/app.jar", stable],
        ["lib/app.jar", i === 3 ? updated : before],
      ]),
    );
  }
  await fs.mkdir(path.join(paths[0], "collision"));
  await fs.writeFile(path.join(paths[3], "collision"), "file");
  const report = await compare({
    mode: "folders",
    paths,
    rules: { pathIgnoreCase: true },
  });
  const folder = (suffix) =>
    report.folders.find((f) => f.path.endsWith(suffix));
  const partial = report.items.find((item) =>
    item.path.endsWith("/partial.txt"),
  );
  assert.deepEqual(
    partial.versions.map((version) => version?.path ?? null),
    [null, "src/partial.txt", "src/partial.txt", "SRC/partial.txt"],
  );
  assert.deepEqual(
    partial.details.rows[0].values.map((value) => value?.text),
    [undefined, "version 1", "version 2", "version 3"],
  );
  assert.equal(partial.status, "missing");
  assert.equal(folder("src").status, "changed");
  assert.equal(folder("src").counts.missing, 1);
  assert.equal(folder("only-empty").status, "missing");
  assert.equal(folder("collision").status, "changed");
  assert.deepEqual(
    folder("collision").versions.map((version) => version?.type),
    ["directory", undefined, undefined, "file"],
  );
  const skipped = report.items.find(
    (item) => item.path === "app.war!/lib/app.jar",
  );
  assert.equal(skipped?.type, "archive");
  assert.equal(skipped.status, "equal");
  assert.equal(skipped.versions.filter(Boolean).length, 4);
  const opened = report.items.filter((item) =>
    item.path.endsWith("/config.txt"),
  );
  assert.equal(opened.length, 1);
  assert.match(opened[0].path, /同名#2/);
  assert.equal(opened[0].status, "changed");
  assert.deepEqual(
    opened[0].details.rows[0].values.map((v) => v.text),
    ["before", "before", "before", "updated"],
  );
  assert.ok(report.warnings.some((warning) => warning.side === "版本 D"));
  const tree = overviewTree(report, { filter: "missing" });
  assert.ok(
    treeRows(tree, tree.autoExpanded).some(
      (row) => row.item === partial && row.level === 1,
    ),
  );
});

test("four-way HTML and Excel reports include cells, paths and binary fingerprints from every version", async (t) => {
  const dir = await temporary(t);
  const paths = ["A", "B", "C", "D"].map((label) => path.join(dir, label));
  for (const [i, root] of paths.entries()) {
    await fs.mkdir(root);
    const rows = [
      ["id", "value"],
      [1, i === 3 ? "<updated>" : "old"],
    ];
    if (i === 3) rows.splice(1, 0, [2, "first"]);
    await fs.writeFile(
      path.join(root, "data.xlsx"),
      await workbook(i === 3 ? { Data: rows, New: [] } : { Data: rows }),
    );
    await fs.writeFile(
      path.join(root, "data.bin"),
      Buffer.from([0, i === 3 ? 1 : 0]),
    );
  }
  const report = await compare({
    mode: "folders",
    paths,
    rules: { excelKeyColumns: "A" },
  });
  const excel = report.items.find((item) => item.type === "excel");
  assert.deepEqual(excel.details.sheets[1], {
    name: "New",
    status: "missing",
    rowCounts: [null, null, null, 0],
  });
  assert.deepEqual(excel.details.changes[0].values, [
    { row: 2, value: "old" },
    { row: 2, value: "old" },
    { row: 2, value: "old" },
    { row: 3, value: "<updated>" },
  ]);
  const binary = report.items.find((item) => item.type === "binary");
  assert.equal(binary.details.hashes[0], binary.details.hashes[2]);
  assert.notEqual(binary.details.hashes[0], binary.details.hashes[3]);
  assert.equal(report.summary.changed, 2);
  const html = htmlReport(report);
  assert.ok(html.includes(paths[3]) && html.includes(binary.details.hashes[3]));
  assert.match(html, /&lt;updated&gt;/);
  const book = new Workbook();
  await book.xlsx.load(await excelReport(report));
  assert.equal(book.getWorksheet("Excel差异").getCell("M2").value, "<updated>");
  assert.equal(
    book.getWorksheet("二进制指纹").getCell("E2").value,
    binary.details.hashes[3],
  );
});
