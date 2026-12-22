import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

export const CLASS_LIMIT = 4 * 1024 * 1024;
const CACHE_CHARS = 4_000_000;
const MAX_WORKERS = Math.max(1, Math.min(4, availableParallelism() - 1));

// Each worker owns one Vineflower runtime and runs one class at a time.
// Duplicate entries share a promise, including while a job waits in the queue.
export class ClassDecompiler {
  #workers = new Set();
  #queue = [];
  #pending = new Map();
  #cache = new Map();
  #chars = 0;
  #closed = false;

  read(buffer, hash) {
    if (this.#closed) return Promise.reject(new Error("反编译已结束"));
    if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0xcafebabe)
      return Promise.reject(new Error("Class 文件头无效"));
    if (this.#cache.has(hash)) return Promise.resolve(this.#cache.get(hash));
    if (this.#pending.has(hash)) return this.#pending.get(hash);

    const { promise, resolve, reject } = Promise.withResolvers();
    this.#pending.set(hash, promise);
    this.#queue.push({ buffer, hash, resolve, reject });
    this.#dispatch();
    return promise;
  }

  #create() {
    const worker = new Worker(
      new URL("./decompile-worker.mjs", import.meta.url),
      {
        resourceLimits: { maxOldGenerationSizeMb: 192 },
        execArgv: [],
      },
    );
    const slot = { worker, job: null };
    this.#workers.add(slot);
    worker.on("message", (result) => this.#finish(slot, result));
    const unavailable = () => this.#finish(slot, { error: "反编译进程不可用" });
    worker.on("error", unavailable);
    worker.on("exit", () => {
      unavailable();
      this.#workers.delete(slot);
      this.#dispatch();
    });
    return slot;
  }

  #dispatch() {
    while (this.#queue.length) {
      let slot = [...this.#workers].find((s) => !s.job && !s.retiring);
      if (!slot && this.#workers.size >= MAX_WORKERS) return;
      const job = this.#queue.shift();
      try {
        slot ??= this.#create();
        slot.job = job;
        job.timer = setTimeout(
          () => this.#finish(slot, { error: "反编译超时（10 秒）" }),
          10_000,
        );
        // ZIP entries may share the underlying buffer, so never transfer it.
        slot.worker.postMessage(job.buffer);
      } catch (error) {
        if (slot) this.#finish(slot, { error: error.message });
        else {
          this.#pending.delete(job.hash);
          job.reject(error);
        }
      }
    }
  }

  #finish(slot, { source, error }) {
    const job = slot.job;
    if (!job) return;
    slot.job = null;
    clearTimeout(job.timer);
    this.#pending.delete(job.hash);
    if (error) {
      // A failed runtime is isolated. Keep it counted until its exit event.
      slot.retiring = true;
      slot.worker.terminate();
      job.reject(new Error(error));
      return;
    }
    while (
      this.#chars + source.length > CACHE_CHARS ||
      this.#cache.size >= 256
    ) {
      const oldest = this.#cache.keys().next().value;
      this.#chars -= this.#cache.get(oldest).length;
      this.#cache.delete(oldest);
    }
    this.#cache.set(job.hash, source);
    this.#chars += source.length;
    job.resolve(source);
    this.#dispatch();
  }

  close() {
    this.#closed = true;
    const error = new Error("反编译已结束");
    for (const job of this.#queue) job.reject(error);
    this.#queue.length = 0;
    for (const slot of this.#workers) {
      if (slot.job) {
        clearTimeout(slot.job.timer);
        slot.job.reject(error);
        slot.job = null;
      }
      slot.worker.terminate();
    }
    this.#workers.clear();
    this.#cache.clear();
    this.#pending.clear();
    this.#chars = 0;
  }
}
