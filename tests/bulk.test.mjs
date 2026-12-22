import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { compare } from "../core/compare.mjs";
import { Workspace } from "../core/workspace.mjs";
import { createTaskRunner } from "../core/task-runner.mjs";
import { htmlReport } from "../core/export.mjs";
import { BULK_ITEMS } from "../core/inputs.mjs";
import { temporary, zip } from "./helpers.mjs";
import { priceClass } from "./fixtures/price-class.mjs";

const padding = () =>
  Object.fromEntries(
    Array.from({ length: BULK_ITEMS }, (_, i) => [`pad/${i}.txt`, "stable"]),
  );

test("bulk comparison checks bytes despite identical file metadata, and preserves error, draft and rule semantics", async (t) => {
  const root = await temporary(t);
  const paths = [path.join(root, "a"), path.join(root, "b")];
  for (const [i, dir] of paths.entries()) {
    await fs.mkdir(dir);
    const target = path.join(dir, "diff.txt");
    await fs.writeFile(target, i ? "right!" : "before");
    await fs.utimes(target, 100000, 100000);
    await fs.writeFile(path.join(dir, "ignore.txt"), i ? "ITEM" : "item");
    await fs.writeFile(path.join(dir, "same.txt"), "skip me\nkept <line>\n");
    await fs.writeFile(path.join(dir, "same.bin"), Buffer.from([0, 1, 2]));
    await fs.writeFile(path.join(dir, "bad.xlsx"), "corrupt");
    await fs.writeFile(path.join(dir, "padding.zip"), await zip(padding()));
  }
  const request = {
    mode: "folders",
    paths,
    rules: { ignoreCase: true, ignoreLines: ["^skip"] },
  };
  const progress = [];
  const report = await compare(request, (p) => progress.push(p));
  assert.equal(report.summary.changed, 1);
  assert.equal(report.summary.error, 1);
  assert.equal(report.summary.equal, BULK_ITEMS + 3);
  assert.equal(progress[0].phase, "scan");
  assert.equal(progress.find((p) => p.phase === "compare").completed, 0);
  assert.equal(progress.at(-1).completed, report.items.length);
  assert.equal(progress.at(-1).phase, "complete");
  const ws = new Workspace(null, root);
  const view = ws.add(report, request);
  const file = (name) => view.items.find((i) => i.path === name);
  assert.equal(file("bad.xlsx").status, "error");
  assert.equal(file("same.bin").type, "binary");
  assert.ok(file("same.bin").needsDetails);
  assert.equal(
    (await ws.getItem(report.id, file("same.bin").key)).details.kind,
    "binary",
  );
  assert.equal(file("ignore.txt").status, "equal");
  const ignored = await ws.getItem(report.id, file("ignore.txt").key);
  assert.notEqual(ignored.leftFingerprint, ignored.rightFingerprint);
  assert.equal(file("diff.txt").needsDetails, true);
  assert.equal(file("diff.txt").details, undefined);
  assert.equal(file("same.txt").details, undefined);
  assert.equal(
    (await ws.getItem(report.id, file("diff.txt").key)).details.rows[0].right,
    "right!",
  );
  const same = await ws.getItem(report.id, file("same.txt").key);
  assert.equal(same.details.rows[0].left, "kept <line>");
  assert.equal(same.details.rows[0].rightLine, 2);
  await assert.rejects(ws.getItem(report.id, "no such item"), /不存在/);
  const doc = await ws.open(report.id, file("same.txt").key);
  ws.preview(doc.id, doc.left, "new draft");
  assert.equal(ws.getReport(report.id).summary.changed, 2);
  assert.match(
    htmlReport(ws.snapshot(report.id, "file", file("same.txt").key)),
    /new draft/,
  );
  assert.doesNotMatch(
    JSON.stringify(ws.snapshot(report.id, "overview")),
    /new draft|kept <line>|stable/,
  );
});

test("compact snapshots restore identical text and Java for HTML and single-item details even if the archive changed", async (t) => {
  const root = await temporary(t);
  const paths = [];
  const common = await zip({
    ...padding(),
    "example/Price.class": priceClass(),
    "example/source.txt": "snapshot <only>",
  });
  for (const side of ["one", "two", "three"]) {
    const file = path.join(root, side + ".jar");
    await fs.writeFile(file, common);
    paths.push(file);
  }
  const request = { mode: "files", paths };
  const runner = createTaskRunner(
    new URL("../core/worker.mjs", import.meta.url),
  );
  t.after(() => runner.cancel());
  const report = await runner.execute({ action: "compare", request });
  const ws = new Workspace(runner.execute, root);
  const view = ws.add(report, request);
  assert.equal(report.summary.equal, BULK_ITEMS + 2);
  assert.ok(report.items.find((i) => i.type === "class").details.classBytes);
  const source = view.items.find((i) => i.path.endsWith("source.txt"));
  const java = view.items.find((i) => i.type === "class");
  assert.ok(java.needsDetails);
  assert.doesNotMatch(
    JSON.stringify(ws.getReport(report.id)),
    /classBytes|sameText|snapshot <only>/,
  );
  assert.doesNotMatch(
    JSON.stringify(ws.snapshot(report.id, "overview")),
    /classBytes|sameText|snapshot <only>/,
  );
  await fs.writeFile(paths[0], "changed since scan");
  const html = path.join(root, "full.html");
  await ws.exportReport({ id: report.id, format: "html" }, html);
  const output = await fs.readFile(html, "utf8");
  assert.match(output, /snapshot &lt;only&gt;/);
  assert.match(output, /return var1 \* 1;/);
  const details = await ws.getItem(report.id, java.key);
  assert.equal(details.type, "class");
  assert.deepEqual(
    details.details.rows[4].values.map((v) => v.text.trim()),
    Array(3).fill("return var1 * 1;"),
  );
  assert.equal(
    (await ws.getItem(report.id, source.key)).details.rows[0].values[2].text,
    "snapshot <only>",
  );
});

test("a cancelled refresh keeps the saved item and its ancestor counts up to date", async (t) => {
  const root = await temporary(t);
  const paths = [path.join(root, "left"), path.join(root, "right")];
  for (const [i, folder] of paths.entries()) {
    await fs.mkdir(path.join(folder, "sub"), { recursive: true });
    await fs.writeFile(
      path.join(folder, "sub/data.txt"),
      i ? "old" : "new value",
    );
  }
  const request = { mode: "folders", paths };
  const report = await compare(request);
  const ws = new Workspace(async () => {
    throw new Error("任务已取消");
  }, root);
  ws.add(report, request);
  const doc = await ws.open(report.id, report.items[0].key);
  ws.preview(doc.id, doc.left, doc.left);
  await ws.save(doc.id, "right");
  const refreshed = ws.getReport(report.id);
  assert.equal(refreshed.summary.equal, 1);
  assert.equal(refreshed.objectSummary.equal, 2);
  assert.equal(refreshed.folders[0].status, "equal");
  assert.equal(refreshed.items[0].rightSize, 9);
  assert.equal(
    refreshed.items[0].rightFingerprint,
    refreshed.items[0].leftFingerprint,
  );
});
