import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createService } from "../native/service.mjs";
import { temporary, workbook, zip } from "./helpers.mjs";

async function setup(t) {
  const dir = await temporary(t),
    nativeToken = randomBytes(32).toString("hex");
  const service = await createService({
    appRoot: path.resolve(import.meta.dirname, ".."),
    dataDir: path.join(dir, "profile"),
    nativeToken,
  });
  t.after(() => service.close());
  const launched = await fetch(service.launchURL, { redirect: "manual" });
  const cookie = launched.headers.get("set-cookie").split(";")[0];
  async function post(route, value = {}, native = false) {
    const response = await fetch(service.origin + route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(native
          ? { "X-WiiMerge-Native": nativeToken }
          : { cookie, origin: service.origin }),
      },
      body: JSON.stringify(value),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }
  return { ...service, dir, cookie, post, nativeToken };
}

test("native service rejects unauthenticated, cross-origin and renderer file-grant requests", async (t) => {
  const s = await setup(t);
  assert.equal(
    (await fetch(s.origin + "/api/compare", { method: "POST", body: "{}" }))
      .status,
    403,
  );
  assert.equal(
    (
      await fetch(s.origin + "/api/compare", {
        method: "POST",
        headers: { cookie: s.cookie, origin: "https://example.com" },
        body: "{}",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(s.origin + "/native/authorize", {
        method: "POST",
        headers: { cookie: s.cookie, origin: s.origin },
        body: JSON.stringify({ path: process.execPath }),
      })
    ).status,
    403,
  );
  await assert.rejects(
    s.post("/api/compare", {
      mode: "files",
      left: process.execPath,
      right: process.execPath,
    }),
    /授权/,
  );
  const report = await s.post("/api/compare", {
    mode: "text",
    left: "before",
    right: "after",
  });
  assert.equal(report.summary.changed, 1);
});

test("native service grants only host-selected paths and retains archive and Excel behavior", async (t) => {
  const s = await setup(t),
    left = path.join(s.dir, "a.zip"),
    right = path.join(s.dir, "b.zip");
  await fs.writeFile(
    left,
    await zip({
      "data.xlsx": await workbook({
        Data: [
          ["id", "value"],
          [1, 10],
        ],
      }),
    }),
  );
  await fs.writeFile(
    right,
    await zip({
      "data.xlsx": await workbook({
        Data: [
          ["id", "value"],
          [1, 20],
        ],
      }),
    }),
  );
  await s.post("/native/authorize", { path: left }, true);
  await s.post("/native/authorize", { path: right }, true);
  const report = await s.post("/api/compare", { mode: "files", left, right });
  assert.equal(report.items[0].type, "excel");
  assert.equal(report.items[0].details.changes[0].left, "10");
  const target = path.join(s.dir, "report.html");
  assert.equal(
    (
      await fetch(s.origin + "/native/export-report", {
        method: "POST",
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: report.id, path: target, format: "html" }),
      })
    ).status,
    403,
  );
  await s.post(
    "/native/export-report",
    { id: report.id, path: target, format: "html" },
    true,
  );
  assert.match(await fs.readFile(target, "utf8"), /data.xlsx/);
  await assert.rejects(
    s.post(
      "/native/export-report",
      { id: "stale", path: target, format: "html" },
      true,
    ),
    /比较/,
  );
});

test("native scoped exports isolate multi-version file details and preserve overview counts", async (t) => {
  const { dir, post } = await setup(t);
  const paths = [];
  for (const label of ["A", "B", "C"]) {
    const filename = path.join(dir, label + ".zip");
    await fs.writeFile(
      filename,
      await zip({
        "src/selected.txt": "private-" + label,
        "other.txt": "private-shared",
      }),
    );
    await post("/native/authorize", { path: filename }, true);
    paths.push(filename);
  }
  const { id, items } = await post("/api/compare", { mode: "files", paths });
  const key = items.find((item) => item.path === "src/selected.txt").key;
  const target = path.join(dir, "report.html");
  const save = (scope, itemKey) =>
    post(
      "/native/export-report",
      { id, format: "html", path: target, scope, itemKey },
      true,
    );

  await save("file", key);
  const file = await fs.readFile(target, "utf8");
  assert.match(file, /共 1 项/);
  assert.match(file, /有差异 1/);
  assert.match(file, /private-A.*private-B.*private-C/s);
  assert.doesNotMatch(file, /other\.txt|private-shared/);

  await save("overview");
  const overview = await fs.readFile(target, "utf8");
  assert.match(overview, /共 3 项/); // Both files and their source folder.
  assert.match(overview, /有差异 2/);
  assert.match(overview, /一致 1/);
  assert.match(overview, /<td>selected\.txt<\/td><td>src<\/td>/);
  assert.match(overview, /other\.txt/);
  assert.doesNotMatch(overview, /private-/);

  await assert.rejects(save("invalid"), /报告范围/);
  await assert.rejects(save("file", "stale"), /不存在/);
  assert.equal(await fs.readFile(target, "utf8"), overview);
});

test("native preferences round-trip and progress streams close with the service", async (t) => {
  const s = await setup(t);
  const saved = await s.post("/api/save-rules", {
    ignoreCase: true,
    excelKeyColumns: "A",
  });
  assert.equal(saved.ignoreCase, true);
  assert.equal((await s.post("/api/load-rules")).excelKeyColumns, "A");
  const filename = path.join(s.dir, "rules.json");
  await s.post("/native/export-rules", { path: filename, rules: saved }, true);
  assert.equal(
    (await s.post("/native/import-rules", { path: filename }, true)).ignoreCase,
    true,
  );
  const progress = await fetch(s.origin + "/api/progress", {
    headers: { cookie: s.cookie },
  });
  assert.equal(progress.headers.get("content-type"), "text/event-stream");
  await progress.body.cancel();
  await s.close();
});

test("every multi-file path must be host-authorized and the report opens read-only", async (t) => {
  const s = await setup(t);
  const paths = await Promise.all(
    ["A", "B", "C", "D"].map(async (label) => {
      const filename = path.join(s.dir, label + ".txt");
      await fs.writeFile(filename, label);
      return filename;
    }),
  );
  for (const filename of paths.slice(0, 3))
    await s.post("/native/authorize", { path: filename }, true);
  const request = { mode: "files", paths };
  await assert.rejects(s.post("/api/compare", request), /授权/);
  await assert.rejects(
    s.post("/api/compare", { mode: "files", paths: [...paths, paths[0]] }),
    /2 至 4/,
  );
  await s.post("/native/authorize", { path: paths[3] }, true);
  const report = await s.post("/api/compare", request);
  assert.deepEqual(report.paths, paths);
  const retrieved = await s.post("/api/report", { id: report.id });
  assert.equal(retrieved.items[0].details.rows[0].values[3].text, "D");
  await assert.rejects(
    s.post("/api/open-document", { reportId: report.id, itemKey: "file" }),
    /仅支持查看和导出/,
  );
});

test("multiple native windows keep separate authentication cookies", async (t) => {
  const a = await setup(t),
    b = await setup(t);
  assert.notEqual(a.cookie.split("=")[0], b.cookie.split("=")[0]);
  for (const s of [a, b]) {
    const response = await fetch(s.origin + "/api/load-rules", {
      method: "POST",
      headers: { cookie: a.cookie + "; " + b.cookie, origin: s.origin },
      body: "{}",
    });
    assert.equal(response.status, 200);
  }
});

test("native JSON transport accepts text beyond the old text and 25 MiB transport caps", async (t) => {
  const s = await setup(t),
    text = "\t".repeat(7 * 1024 * 1024);
  const report = await s.post("/api/compare", {
    mode: "text",
    left: text,
    right: text,
  });
  assert.equal(report.summary.equal, 1);
  assert.equal(report.items[0].details.rows[0].left.length, text.length);
});

test("native bulk overview resolves only requested details from the existing session", async (t) => {
  const { dir, post } = await setup(t);
  const paths = [];
  for (const label of ["A", "B", "C"]) {
    const file = path.join(dir, label + ".jar");
    const entries = Array.from({ length: 150 }, (_, i) => [
      `file-${i}.txt`,
      i === 149 ? "last-" + label : "retained body",
    ]);
    await fs.writeFile(file, await zip(entries));
    await post("/native/authorize", { path: file }, true);
    paths.push(file);
  }
  const report = await post("/api/compare", { mode: "files", paths });
  assert.equal(report.summary.changed, 1);
  assert.doesNotMatch(JSON.stringify(report), /retained body|last-A/);
  const changed = report.items.find((item) => item.status === "changed");
  assert.equal(changed.needsDetails, true);
  const item = await post("/api/item", {
    reportId: report.id,
    itemKey: changed.key,
  });
  assert.deepEqual(
    item.details.rows[0].values.map((cell) => cell.text),
    ["last-A", "last-B", "last-C"],
  );
  await assert.rejects(
    post("/api/item", { reportId: report.id, itemKey: paths[0] }),
    /不存在/,
  );
  await assert.rejects(
    post("/api/item", { reportId: "expired", itemKey: changed.key }),
    /过期/,
  );
});

test("native detail recovery uses existing report authorization and preserves interrupted SQL edits", async (t) => {
  const { dir, post } = await setup(t);
  const paths = [];
  for (const [index, label] of ["a", "b"].entries()) {
    const folder = path.join(dir, label);
    await fs.mkdir(folder);
    await fs.writeFile(
      path.join(folder, "B1A7022Action.sql"),
      `select ${index};`,
    );
    await post("/native/authorize", { path: folder }, true);
    paths.push(folder);
  }
  const report = await post("/api/compare", { mode: "folders", paths });
  const args = { reportId: report.id, itemKey: report.items[0].key };
  const read = (method, values = args) =>
    post("/native/read-detail", { method, ...values }, true);
  await assert.rejects(
    post("/native/read-detail", { method: "open-document", ...args }),
    /未授权/,
  );
  await assert.rejects(read("save-document"), /不支持/);
  await assert.rejects(
    read("open-document", { ...args, itemKey: process.execPath }),
    /不支持/,
  );
  const [browser, host] = await Promise.all([
    post("/api/open-document", args),
    read("open-document"),
  ]);
  assert.equal(browser.id, host.id);
  await post("/api/preview-document", {
    id: host.id,
    left: browser.left,
    right: "select 100;",
  });
  assert.equal((await read("open-document")).right, "select 100;");
  assert.equal((await read("item")).details.rows[0].right, "select 100;");
  assert.equal((await read("report", { id: report.id })).draft, true);
});
