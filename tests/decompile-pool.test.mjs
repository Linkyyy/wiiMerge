import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ClassDecompiler } from "../core/decompile.mjs";
import { priceClass } from "./fixtures/price-class.mjs";

function read(pool, bytes) {
  return pool.read(bytes, createHash("sha256").update(bytes).digest("hex"));
}

test("parallel decompilation shares duplicate jobs and isolates invalid classes", async (t) => {
  const pool = new ClassDecompiler();
  t.after(() => pool.close());
  const invalid = read(pool, priceClass().subarray(0, 48));
  const prices = [2, 4, 3, 1, 5, 2, 5];
  const jobs = prices.map((n) => read(pool, priceClass(n)));
  assert.equal(jobs[0], jobs[5]);
  assert.equal(jobs[4], jobs[6]);
  const [sources] = await Promise.all([
    Promise.all(jobs),
    assert.rejects(invalid, /无法完整解析/),
  ]);
  for (const [i, source] of sources.entries())
    assert.ok(source.includes(`return var1 * ${prices[i]};`));
  assert.equal(await read(pool, priceClass(2)), sources[0]);
  assert.match(await read(pool, priceClass(0)), /return var1 \* 0;/);
});

test("closing a decompiler settles active, queued and duplicate reads", async () => {
  const pool = new ClassDecompiler();
  const jobs = [1, 2, 3, 4, 5, 5].map((n) => read(pool, priceClass(n)));
  pool.close();
  pool.close();
  jobs.push(read(pool, priceClass()));
  for (const job of jobs) await assert.rejects(job, /反编译已结束/);
});

test("a timed-out class can be retried after its worker retires", async (t) => {
  const pool = new ClassDecompiler();
  t.after(() => pool.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = read(pool, priceClass());
  t.mock.timers.tick(10_001);
  await assert.rejects(pending, /反编译超时/);
  t.mock.timers.reset();
  assert.match(await read(pool, priceClass()), /return var1 \* 1;/);
});
