import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { read, utils } from "@e965/xlsx";
import { compare } from "../core/compare.mjs";
import { createTaskRunner } from "../core/task-runner.mjs";
import { Workspace } from "../core/workspace.mjs";
import { BULK_ITEMS } from "../core/inputs.mjs";
import { priceClass } from "./fixtures/price-class.mjs";
import { temporary, workbook, zip } from "./helpers.mjs";

const worker = new URL("../core/worker.mjs", import.meta.url);

test("filter draft statuses and trim unchanged content before transferring a snapshot to the worker", async (t) => {
  const root = await temporary(t);
  const pad = Object.fromEntries(
    Array.from({ length: BULK_ITEMS }, (_, i) => [
      "equal/" + i + ".txt",
      "compact-same-text",
    ]),
  );
  const stableBook = await workbook({ Data: [["unchanged"]] });
  const stableArchive = await zip({ "member.txt": "omitted" });
  const paths = [];
  for (const side of ["before", "after"]) {
    const filename = path.join(root, side + ".zip");
    await fs.writeFile(
      filename,
      await zip({
        ...pad,
        "equal/Price.class": priceClass(),
        "equal/data.xlsx": stableBook,
        "equal/archive.war": stableArchive,
        "draft/merge.txt": side,
        "src/changed.sql": "original-context\n" + side,
        "src/equal.txt": "same-sibling",
        ...(side === "before"
          ? { "src/removed.txt": "removed-line", "empty/": "" }
          : {}),
      }),
    );
    paths.push(filename);
  }
  const request = { mode: "files", paths };
  const report = await compare(request);
  let received;
  const ws = new Workspace(async ({ report, output }) => {
    received = report;
    await fs.writeFile(output, "done");
  }, root);
  ws.add(report, request);
  const item = (p) => report.items.find((i) => i.path === p);
  assert.ok(item("equal/Price.class").details.classBytes);
  const doc = await ws.open(report.id, item("draft/merge.txt").key);
  ws.preview(doc.id, doc.left, doc.left);

  const target = path.join(root, "test.html");
  const options = { id: report.id, format: "html", changesOnly: true };
  await ws.exportReport(options, target);
  assert.equal(received.summary.total, report.summary.total);
  assert.ok(received.draft);
  assert.doesNotMatch(
    JSON.stringify(received),
    /classBytes|compact-same-text|original-context|same-sibling/,
  );
  await ws.exportReport({ ...options, excludeEqual: true }, target);
  assert.deepEqual(received.items.map((i) => i.status).sort(), [
    "changed",
    "removed",
    "removed", // empty archive directory
  ]);
  assert.equal(received.summary.total, 3);
  assert.equal(received.objectSummary.equal, 0);
  assert.ok(
    received.folders.some((f) => f.path === "empty" && f.status === "removed"),
  );
  const src = received.folders.find((f) => f.path === "src");
  assert.equal(src.counts.total, 2);
  assert.equal(src.counts.equal, 0);
  assert.equal(
    received.items.find((i) => i.status === "changed").details.rows[0]
      .rightLine,
    2,
  );
  assert.match(JSON.stringify(received), /removed-line/);
  assert.doesNotMatch(JSON.stringify(received), /merge.txt|Price.class/);

  await ws.exportReport(
    { id: report.id, format: "xlsx", layout: "per-file" },
    path.join(root, "test.xlsx"),
  );
  assert.equal(received.summary.total, report.summary.total);
  assert.equal(received.summary.equal, report.summary.equal + 1);
  const exported = (name) => received.items.find((i) => i.path === name);
  assert.equal(exported("draft/merge.txt").status, "equal");
  for (const entry of received.items.filter((i) => i.status === "equal")) {
    for (const field of ["rows", "sameText", "classBytes", "changes", "sheets"])
      assert.equal(entry.details?.[field], undefined, entry.path + "." + field);
  }
  assert.equal(exported("equal/data.xlsx").details.totalChanges, 0);
  assert.equal(
    exported("equal/archive.war").details.md5,
    item("equal/archive.war").details.md5,
  );
  assert.equal(
    exported("src/changed.sql").details.rows[0].left,
    "original-context",
  );
  assert.ok(item("equal/data.xlsx").details.sheets.length);
  assert.ok(item("equal/Price.class").details.classBytes);

  await ws.exportReport({ ...options, changesOnly: false }, target);
  assert.ok(
    received.items.find((i) => i.path === "equal/Price.class").details
      .classBytes,
  );
  assert.match(JSON.stringify(received), /original-context/);
  assert.equal(item("draft/merge.txt").status, "changed");
  assert.equal(report.folders.find((f) => f.path === "src").counts.total, 3);
});

test("empty filtered Excel report remains readable and rejects invalid option combinations", async (t) => {
  const root = await temporary(t);
  const runner = createTaskRunner(worker);
  t.after(() => runner.close());
  const ws = new Workspace(runner.execute, root);
  const input = { mode: "text", left: "private", right: "private" };
  const { id } = ws.add(await compare(input), input);
  const filename = path.join(root, "empty.xlsx");
  const options = {
    id,
    format: "xlsx",
    layout: "per-file",
    excludeEqual: true,
  };
  await assert.rejects(
    ws.exportReport({ ...options, changesOnly: "false" }, filename),
    /导出选项/,
  );
  await assert.rejects(
    ws.exportReport(
      { ...options, layout: "combined", scope: "file" },
      filename,
    ),
    /当前文件/,
  );
  await ws.exportReport(options, filename);
  const { Sheets, SheetNames } = read(await fs.readFile(filename));
  assert.deepEqual(SheetNames, ["比较摘要", "文件清单"]);
  assert.equal(
    utils.sheet_to_json(Sheets["文件清单"], { header: 1 }).length,
    1,
  );
  assert.match(JSON.stringify(Sheets["比较摘要"]), /略过 1 个一致对象/);
});

test("cancelling a running export preserves existing reports and allows a fresh export", async (t) => {
  const root = await temporary(t);
  let cancel = true,
    stopped = false;
  const events = [];
  const runner = createTaskRunner(worker, (event) => {
    if (event.phase !== "export") return;
    events.push(event);
    if (cancel) {
      assert.equal(runner.cancel("another-report"), undefined);
      assert.equal(runner.cancel(), undefined);
      stopped = !!runner.cancel(event.reportId);
    }
  });
  t.after(() => runner.close());
  const input = { mode: "text", left: "shared\nold", right: "shared\nnew" };
  const ws = new Workspace(runner.execute, root);
  const { id } = ws.add(await compare(input), input);
  const target = path.join(root, "report.html");
  await fs.writeFile(target, "previous");
  for (const layout of ["combined", "per-file"]) {
    stopped = false;
    await assert.rejects(
      ws.exportReport({ id, format: "html", layout }, target),
      /任务已取消/,
    );
    assert.ok(stopped);
    assert.equal(await fs.readFile(target, "utf8"), "previous");
    assert.deepEqual(await fs.readdir(root), ["report.html"]);
  }
  cancel = false;
  events.length = 0;
  await ws.exportReport({ id, format: "html", changesOnly: true }, target);
  assert.ok(events.every((e) => e.reportId === id && e.total === 1));
  assert.deepEqual(
    events.map((e) => e.completed),
    [0, 1],
  );
  const html = await fs.readFile(target, "utf8");
  assert.match(html, />old<.*>new</);
  assert.doesNotMatch(html, /shared/);
  assert.deepEqual(await fs.readdir(root), ["report.html"]);
});

test("streamed HTML keeps all sections, escaping and ignored lines identical across output chunks", async (t) => {
  const root = await temporary(t);
  const runner = createTaskRunner(worker);
  t.after(() => runner.close());
  const ws = new Workspace(runner.execute, root);
  const source = "中文🌐<&>".repeat(2000);
  const input = { mode: "text", left: source, right: "after" };
  const report = await compare(input);
  report.items = Array.from({ length: 32 }, (_, i) => ({
    ...report.items[0],
    path: "文件-" + i,
  }));
  report.rules.ignoreBlankLines = true;
  report.items[1].details = {
    kind: "text",
    equal: true,
    differences: 0,
    sameText: "a\n\nb",
  };
  report.items[1].status = "equal";
  ws.add(report, input);
  const file = path.join(root, "large.html");
  await ws.exportReport({ id: report.id, format: "html" }, file);
  const { htmlReport } = await import("../core/html-report.mjs");
  const actual = await fs.readFile(file, "utf8");
  assert.ok(actual.length > 524288);
  assert.ok(actual === htmlReport(ws.snapshot(report.id)));
});
