// Example: ROUNDS=3 CHANGES_ONLY=1 node scripts/benchmark-export.mjs .cache/export-before/core core
// Additional options apply only to the last core. Equivalent unfiltered runs
// are always measured side by side. Comparison and readback are not timed.
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { read, utils } from "@e965/xlsx";
import { priceClass } from "../tests/fixtures/price-class.mjs";
import { zip } from "../tests/helpers.mjs";

const rounds = Number(process.env.ROUNDS ?? 3);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
const directories = process.argv.slice(2);
if (!directories.length) directories.push("core");
const cores = await Promise.all(
  directories.map(async (dir) => {
    const moduleURL = (name) => pathToFileURL(resolve(dir, name + ".mjs"));
    const { Workspace } = await import(moduleURL("workspace"));
    const { createTaskRunner } = await import(moduleURL("task-runner"));
    return { dir, Workspace, runner: createTaskRunner(moduleURL("worker")) };
  }),
);
const cases = [
  { count: 3000, layout: "combined" },
  { count: 500, layout: "per-file" },
  { count: 150, layout: "combined", java: true },
];

function member(i, java, side) {
  const name = "A" + String(i).padStart(4, "0");
  if (java) {
    const data = priceClass(side + 1);
    data.write(name, data.indexOf("Price"));
    return [name + ".class", data];
  }
  return [
    name + ".txt",
    `context-${name}\n` + "setting=true\n".repeat(18) + `value-${name}-${side}`,
  ];
}

async function prepare(root, { count, java }) {
  const paths = [];
  for (const side of [0, 1]) {
    const members = Array.from({ length: count }, (_, i) =>
      member(i, java, (count - 1 - i) % 100 === 0 ? side : 0),
    );
    const filename = join(root, side + ".jar");
    await writeFile(filename, await zip(members));
    paths.push(filename);
  }
  const request = { mode: "files", paths };
  const report = await cores[0].runner.execute({ action: "compare", request });
  assert.equal(report.summary.total, count);
  assert.equal(report.summary.changed, Math.ceil(count / 100));
  assert.equal(report.summary.error, 0);
  assert.equal(
    report.items.filter(({ details }) =>
      java ? details.classBytes : details.sameText,
    ).length,
    report.summary.equal,
  );
  assert.equal(report.items.at(-1).status, "changed");
  return { report, request };
}

// Read actual output with an independent XLSX reader or check the HTML
// index and its linked pages. Include per-file page sizes in the total.
async function verify(dir, filename, options, report, java, current) {
  const { format, layout, changesOnly, excludeEqual } = options;
  const split = layout === "per-file";
  const count = excludeEqual ? report.summary.changed : report.summary.total;
  const first = report.items[0].path;
  const last = report.items.at(-1).path;
  const changedValue = java
    ? "return var1 * 2;"
    : "value-" + last.slice(0, 5) + "-1";
  const context = java ? "public class A0000" : "context-A0000";
  const data = await readFile(filename);
  let bytes = data.length;
  if (format === "html") {
    const index = data.toString("utf8");
    assert.ok(index.includes(last));
    assert.equal(index.includes(first), !excludeEqual);
    assert.equal(new Set(index.match(/A\d{4}\.(?:txt|class)/g)).size, count);
    let sample = index;
    if (split) {
      const links = Array.from(
        index.matchAll(/href="([^"]+\.html)"/g),
        (match) => decodeURIComponent(match[1]),
      );
      assert.equal(links.length, count);
      const folder = (await readdir(dir, { withFileTypes: true })).find(
        (entry) => entry.isDirectory(),
      );
      assert.equal((await readdir(join(dir, folder.name))).length, count);
      for (const name of links) bytes += (await stat(join(dir, name))).size;
      sample =
        (await readFile(join(dir, links[0]), "utf8")) +
        (await readFile(join(dir, links.at(-1)), "utf8"));
    }
    assert.ok(
      sample.includes(changedValue),
      "last changed value missing from HTML",
    );
    assert.equal(sample.includes(context), !changesOnly && !excludeEqual);
  } else {
    const { Sheets } = read(data, { type: "buffer" });
    const rows = (sheet) => utils.sheet_to_json(Sheets[sheet], { header: 1 });
    const files = rows("文件清单");
    assert.equal(files.length, count + 1);
    assert.equal(files.at(-1)[0], last);
    assert.equal(files[1][0] === first, !excludeEqual);
    if (split) {
      const target = files[0].indexOf("工作表");
      const changed = new Set(
        report.items
          .filter((item) => item.status !== "equal")
          .map((item) => item.path),
      );
      for (const file of files.slice(1)) {
        if (changed.has(file[0])) assert.ok(Sheets[file[target]]);
        else if (current) assert.ok(!file[target]);
      }
      const detail = rows(files.at(-1)[target]).flat();
      assert.ok(detail.includes(changedValue));
      assert.equal(
        detail.includes("context-" + last.slice(0, 5)),
        !changesOnly,
      );
    } else {
      const changed = rows("文本差异");
      assert.equal(changed.length, report.summary.changed + 1);
      assert.ok(changed.at(-1).includes(changedValue));
    }
  }
  return Math.round(bytes / 1024);
}

async function benchmark(root, test, snapshot, format) {
  const { report, request } = snapshot;
  const label = [
    test.count,
    test.java ? "class" : "text",
    test.layout,
    format,
  ].join(" ");
  const variants = cores.map((core) => ({ core, filter: {}, times: [] }));
  for (const option of ["changesOnly", "excludeEqual"]) {
    const flag = option === "changesOnly" ? "CHANGES_ONLY" : "EXCLUDE_EQUAL";
    if (process.env[flag] === "1")
      variants.push({
        core: cores.at(-1),
        filter: { [option]: true },
        times: [],
      });
  }
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < variants.length; i++) {
      const { core, filter, times } = variants[(round + i) % variants.length];
      const dir = join(root, "report");
      await mkdir(dir);
      const filename = join(dir, "report." + format);
      const ws = new core.Workspace(core.runner.execute, root);
      ws.add(structuredClone(report), request);
      const options = {
        id: report.id,
        format,
        scope: "full",
        layout: test.layout,
        ...filter,
      };
      const start = performance.now();
      await ws.exportReport(options, filename);
      const elapsed = Math.round(performance.now() - start);
      const size = await verify(
        dir,
        filename,
        options,
        report,
        test.java,
        core === cores.at(-1),
      );
      times.push(elapsed);
      console.log(label, core.dir, filter, elapsed, "ms", size, "KiB");
      await rm(dir, { recursive: true, force: true });
    }
  }
  for (const { core, filter, times } of variants) {
    times.sort((a, b) => a - b);
    const median =
      (times[Math.floor((rounds - 1) / 2)] + times[Math.floor(rounds / 2)]) / 2;
    console.log(label, core.dir, filter, "median", median, "ms");
  }
}

const root = await mkdtemp(join(tmpdir(), "wiimerge-export-"));
try {
  for (const test of cases) {
    const snapshot = await prepare(root, test);
    for (const format of test.java ? ["html"] : ["xlsx", "html"])
      await benchmark(root, test, snapshot, format);
  }
} finally {
  await Promise.all(cores.map(({ runner }) => runner.close()));
  await rm(root, { recursive: true, force: true });
}
