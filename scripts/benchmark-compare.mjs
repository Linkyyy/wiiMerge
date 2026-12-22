// Time one cold worker per run, including result transfer to its host.
// Optional arguments allow alternating runs against other copies of core/.
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createTaskRunner } from "../core/task-runner.mjs";
import { zip } from "../tests/helpers.mjs";
import { priceClass } from "../tests/fixtures/price-class.mjs";

const cores = process.argv.slice(2);
if (!cores.length) cores.push("core");
const rounds = Number(process.env.ROUNDS ?? 3);
const count = Number(process.env.FILES ?? 5000);
const every = Number(process.env.CHANGE_EVERY ?? 100);
for (const n of [count, rounds, every])
  assert.ok(Number.isSafeInteger(n) && n > 0);
const changed = Math.ceil(count / every);
const workspaces = await Promise.all(
  cores.map(async (dir) => {
    const { Workspace } = await import(
      pathToFileURL(resolve(dir, "workspace.mjs"))
    );
    return Workspace;
  }),
);
const root = await mkdtemp(join(tmpdir(), "wiimerge-bench-"));
console.log("file pairs", count, "changed", changed, "rounds", rounds);
const cases = [
  {
    label: "folders",
    mode: "folders",
    name: "folder",
    total: count,
    changed,
  },
  { label: "jar", mode: "files", name: "files.jar", total: count, changed },
  {
    label: "war-class",
    mode: "files",
    name: "app.war",
    total: 300,
    changed: 1,
  },
];
const input = (i, test) => join(root, String(i), test.name);
async function prepare(side) {
  const dir = input(side, cases[0]);
  await mkdir(dir, { recursive: true });
  const files = Array.from({ length: count }, (_, i) => [
    "file-" + i + ".txt",
    "id=" +
      i +
      "\n" +
      "setting=true\n".repeat(18) +
      "value=" +
      ((count - 1 - i) % every === 0 ? side : 0) +
      "\n",
  ]);
  for (let i = 0; i < files.length; i += 32)
    await Promise.all(
      files
        .slice(i, i + 32)
        .map(([name, data]) => writeFile(join(dir, name), data)),
    );
  await writeFile(input(side, cases[1]), await zip(files));
  const classes = Array.from({ length: 300 }, (_, i) => {
    const name = "A" + String(i).padStart(4, "0");
    const data = priceClass(i === 299 ? side + 1 : 1);
    data.write(name, data.indexOf("Price"));
    return ["example/" + name + ".class", data];
  });
  await writeFile(
    input(side, cases[2]),
    await zip({ "WEB-INF/lib/example.jar": await zip(classes) }),
  );
}
try {
  await prepare(0);
  await prepare(1);
  for (const test of cases) {
    const request = {
      mode: test.mode,
      left: input(0, test),
      right: input(1, test),
    };
    const results = cores.map(() => []);
    for (let n = 0; n < rounds; n++)
      for (let i = 0; i < cores.length; i++) {
        const k = (n + i) % cores.length;
        const url = pathToFileURL(resolve(cores[k], "worker.mjs"));
        const runner = createTaskRunner(url);
        const start = performance.now();
        const report = await runner.execute({ action: "compare", request });
        const elapsed = Math.round(performance.now() - start);
        assert.equal(report.summary.total, test.total);
        assert.equal(report.summary.changed, test.changed);
        assert.equal(report.summary.equal, test.total - test.changed);
        assert.equal(report.summary.error, 0);
        assert.ok(
          report.items.some(
            (item) =>
              item.path.endsWith(
                test.label === "war-class"
                  ? "A0299.class"
                  : `file-${count - 1}.txt`,
              ) &&
              item.status === "changed" &&
              item.details.rows.some((r) => r.status === "changed"),
          ),
        );
        const view = new workspaces[k]().add(report, request);
        results[k].push(elapsed);
        console.log(
          test.label,
          cores[k],
          "worker ms",
          elapsed,
          "core ms",
          report.durationMs,
          "overview KiB",
          Math.round(Buffer.byteLength(JSON.stringify(view)) / 1024),
        );
      }
    for (const [k, runs] of results.entries())
      console.log(
        test.label,
        cores[k],
        "median worker ms",
        runs.sort((a, b) => a - b)[Math.floor(rounds / 2)],
      );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
