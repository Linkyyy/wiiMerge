import { Worker } from "node:worker_threads";

// Keep read-only Class previews independent of comparisons, refreshes and
// exports. Multiple windows can ask for the same immutable report item.
export function createTaskRunner(workerURL, onProgress) {
  const main = createSlot(workerURL, onProgress);
  const detail = createSlot(workerURL);
  const pending = new Map();
  function next() {
    const job = pending.values().next().value;
    if (!job) return;
    detail
      .execute(job.data)
      .then(job.resolve, job.reject)
      .finally(() => {
        if (pending.get(job.data.item) !== job) return;
        pending.delete(job.data.item);
        next();
      });
  }
  function execute(data) {
    if (data?.action !== "detail") return main.execute(data);
    if (pending.has(data.item)) return pending.get(data.item).promise;
    if (pending.size >= 32)
      return Promise.reject(new Error("等待打开的 Class 过多，请稍后重试"));
    const job = { data, ...Promise.withResolvers() };
    pending.set(data.item, job);
    if (pending.size === 1) next();
    return job.promise;
  }
  function close() {
    for (const job of pending.values()) job.reject(new Error("任务已取消"));
    pending.clear();
    return Promise.all([main.stop(), detail.stop()]);
  }
  return { execute, cancel: main.cancel, close };
}

function createSlot(workerURL, onProgress) {
  let active;
  function execute(data) {
    if (active) return Promise.reject(new Error("已有任务正在运行"));
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerURL, { workerData: data });
      const finish = (error, value) => {
        // Ignore queued events from workers that were cancelled or completed.
        if (active?.worker !== worker) return;
        active = null;
        const stopped = worker.terminate();
        // A cancelled exporter may still have temporary files open. Let the
        // worker release its handles before the host cleans up its staging area.
        if (error && data?.action === "export")
          stopped.then(() => reject(error), reject);
        else if (error) reject(error);
        else resolve(value);
        return stopped;
      };
      active = {
        worker,
        exportId: data?.action === "export" ? data.report.id : undefined,
        cancel: () => finish(new Error("任务已取消")),
      };
      worker.on("message", (message) => {
        if (active?.worker !== worker) return;
        if (message.type === "progress") onProgress?.(message.value);
        else if (message.type === "result") finish(null, message.value);
        else if (message.type === "error") finish(new Error(message.message));
      });
      worker.once("error", finish);
      worker.once("exit", () => finish(new Error("后台比较进程意外退出")));
    });
  }
  return {
    execute,
    cancel: (reportId) =>
      active?.exportId === reportId ? active?.cancel() : undefined,
    stop: () => active?.cancel(),
  };
}
