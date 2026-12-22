import assert from "node:assert/strict";
import { test } from "node:test";
import { createTaskRunner } from "../core/task-runner.mjs";

const workerURL = new URL("../core/worker.mjs", import.meta.url);
const task = {
  action: "compare",
  request: { mode: "text", left: "before", right: "after" },
};

test("a busy runner rejects overlapping work and accepts a new job immediately on cancellation", async () => {
  const progress = [];
  const { execute, cancel } = createTaskRunner(workerURL, (p) =>
    progress.push(p),
  );
  const first = execute(task);
  await assert.rejects(execute(task), /已有任务/);
  const stopped = cancel();
  const next = execute(task);
  await assert.rejects(first, /已取消/);
  await stopped;
  const report = await next;
  assert.equal(report.summary.changed, 1);
  assert.deepEqual(
    progress.map((p) => p.phase),
    ["complete"],
  );
  await cancel();
});

test("a failed comparison releases the worker slot", async () => {
  const { execute } = createTaskRunner(workerURL);
  await assert.rejects(execute({ request: { mode: "text" } }), /文本/);
  assert.equal((await execute(task)).summary.total, 1);
});

test("unexpected exit and worker crashes are distinct from cancellation", async () => {
  const url = new URL(
    "data:text/javascript," +
      encodeURIComponent(`
        import { workerData, parentPort } from "node:worker_threads";
        if (workerData === "fail") throw new Error("crashed");
        if (workerData === "exit") process.exit(1);
        parentPort.postMessage({ type: "result", value: workerData });
      `),
  );
  const { execute } = createTaskRunner(url);
  await assert.rejects(execute("fail"), /crashed/);
  await assert.rejects(execute("exit"), /意外退出/);
  assert.equal(await execute("recovered"), "recovered");
});

test("Class preview requests coalesce and queue independently of refreshes and cancellation", async () => {
  const url = new URL(
    "data:text/javascript," +
      encodeURIComponent(`
      import {workerData, parentPort} from "node:worker_threads";
      if (!workerData.hold) parentPort.postMessage({type:"result",value:workerData.item});
      else setInterval(()=>{},1000);
    `),
  );
  const runner = createTaskRunner(url);
  const data = { action: "detail", item: { key: "one" } };
  const a = runner.execute(data);
  const b = runner.execute({ ...data, item: { key: "two" } });
  assert.equal(a, runner.execute(data));
  const refresh = runner.execute({ action: "compare", hold: true });
  await Promise.all([assert.rejects(refresh, /已取消/), runner.cancel()]);
  assert.deepEqual(await Promise.all([a, b]), [{ key: "one" }, { key: "two" }]);
  const active = runner.execute({
    ...data,
    hold: true,
    item: { key: "three" },
  });
  const queued = runner.execute({ ...data, item: { key: "four" } });
  const cancelled = Promise.all([
    assert.rejects(active, /取消/),
    assert.rejects(queued, /取消/),
  ]);
  await runner.close();
  await cancelled;
});
