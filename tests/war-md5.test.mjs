import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import yauzl from "yauzl";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { excelReport, htmlReport } from "../core/export.mjs";
import { Workspace } from "../core/workspace.mjs";
import { zip, temporary } from "./helpers.mjs";

const md5 = (buffer) => createHash("md5").update(buffer).digest("hex");

test("identical input WARs are hashed before the ZIP reader runs and stay read-only", async (t) => {
  const dir = await temporary(t);
  const paths = ["first.WAR", "second.war", "third.war"].map((name) =>
    path.join(dir, name),
  );
  const data = await zip({
    "lib/core.jar": await zip({ "private.txt": "sensitive" }),
  });
  for (const name of paths) await fs.writeFile(name, data);
  const reader = t.mock.method(yauzl, "fromBufferPromise");
  for (const inputs of [paths.slice(0, 2), paths]) {
    const request = { mode: "files", paths: inputs };
    const result = await compare(request);
    assert.equal(reader.mock.callCount(), 0);
    assert.equal(result.summary.total, 1);
    assert.equal(result.objectSummary.equal, 1);
    assert.equal(result.folders.length, 0);
    const [item] = result.items;
    assert.equal(item.type, "archive");
    assert.equal(item.details.md5, md5(data));
    const ws = new Workspace(null, dir);
    ws.add(result, request);
    if (inputs.length === 2)
      await assert.rejects(ws.adoptFile(result.id, item.key, "left"), /不支持/);
    const full = htmlReport(result);
    assert.ok(full.includes(md5(data)));
    assert.doesNotMatch(full, /core\.jar|private\.txt|sensitive/);
    const overview = htmlReport(ws.snapshot(result.id, "overview"));
    assert.match(overview, /MD5 一致/);
    assert.ok(!overview.includes(md5(data)));
  }
});

test("only changed branches open inside a WAR, including ZIPs with renamed JARs", async (t) => {
  const root = await temporary(t);
  const paths = [path.join(root, "left"), path.join(root, "right")];
  const stable = await zip({ "internal.txt": "hidden" });
  for (const [index, dir] of paths.entries()) {
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "app.war"),
      await zip({
        "common.zip": stable,
        "lib.zip": await zip({
          [`core-v${index}.jar`]: stable,
          "delta.jar": await zip({ "flag.txt": String(index) }),
        }),
      }),
    );
  }
  const reader = t.mock.method(yauzl, "fromBufferPromise");
  const report = await compare({
    mode: "folders",
    paths,
    rules: { pathReplacements: [{ pattern: "-v[01]", replacement: "" }] },
  });
  assert.equal(reader.mock.callCount(), 6); // app.war, lib.zip and delta.jar per side
  assert.equal(report.summary.equal, 2);
  assert.equal(report.summary.changed, 1);
  assert.ok(report.items.every((item) => !item.path.includes("internal.txt")));
  assert.equal(
    report.items.find((item) => item.path.endsWith("flag.txt")).details.rows[0]
      .right,
    "1",
  );
  const book = new Workbook();
  await book.xlsx.load(await excelReport(report));
  const files = book.getWorksheet("文件清单");
  assert.equal(files.rowCount, 4);
  assert.equal(
    files.getColumn(14).values.filter((v) => v?.includes(md5(stable))).length,
    2,
  );
});

test("missing versions and unequal same-size bytes still follow normal archive parsing", async (t) => {
  const root = await temporary(t);
  const common = await zip({ "info.txt": "value" });
  const paths = [];
  for (const [i, bad] of ["aa", "aa", "ab"].entries()) {
    const file = path.join(root, i + ".war");
    paths.push(file);
    await fs.writeFile(
      file,
      await zip({
        "broken.jar": bad,
        ...(i === 1 ? {} : { "partial.jar": common }),
        "unopened.jar": "identical bytes that are not a ZIP",
      }),
    );
  }
  const result = await compare({ mode: "files", paths });
  assert.equal(
    result.folders.find((f) => f.path === "broken.jar").status,
    "error",
  );
  assert.equal(
    result.items.find((i) => i.path === "partial.jar!/info.txt").status,
    "missing",
  );
  assert.equal(
    result.items.find((i) => i.path === "unopened.jar").status,
    "equal",
  );
});
