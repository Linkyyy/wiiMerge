import { openSync, closeSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const progress = (value) => parentPort.postMessage({ type: "progress", value });

// Lazy loading keeps Excel parsing and the decompiler out of ordinary
// exports. Source is always generated from the comparison snapshot.
async function withDecompiler(rules, action) {
  const { ClassDecompiler } = await import("./decompile.mjs");
  const { expandEqualClass } = await import("./content.mjs");
  const { textComparator } = await import("./text.mjs");
  const context = {
    rules,
    decompiler: new ClassDecompiler(),
    compareTexts: textComparator(rules),
  };
  try {
    return await action((item) => expandEqualClass(item, context));
  } finally {
    context.decompiler.close();
  }
}

// A bounded sliding window keeps the class workers busy without waiting for
// every group of four. Emit in file-list order and never retain the whole archive.
async function* expandedItems(items, expand) {
  let next = 0;
  const pending = new Map();
  function fill() {
    while (next < items.length && pending.size < 4) {
      const index = next++,
        item = items[index];
      if (item.details?.classBytes)
        pending.set(
          index,
          expand(item).then(
            (value) => ({ value }),
            (error) => ({ error }),
          ),
        );
    }
  }
  fill();
  for (const [i, item] of items.entries()) {
    if (!pending.has(i)) {
      yield [i, item];
      continue;
    }
    const result = await pending.get(i);
    if (result.error) throw result.error;
    pending.delete(i);
    fill();
    yield [i, result.value];
  }
}

async function exportReport({ report, format, pages, output }) {
  const { items } = report;
  const total = items.length;
  let last = 0;
  const notify = (completed, message) => {
    const now = Date.now();
    if (completed && completed < total && now - last < 90) return;
    last = now;
    progress({
      phase: "export",
      reportId: report.id,
      total,
      completed,
      message,
    });
  };
  notify(0, "正在准备报告");
  const needsSource =
    report.scope !== "overview" &&
    !report.changesOnly &&
    (format === "html" || report.layout === "per-file") &&
    items.some((item) => item.details?.classBytes);
  async function render(expand) {
    async function* entries() {
      const input = expand ? expandedItems(items, expand) : items.entries();
      for await (const pair of input) {
        yield pair;
        if (pair[0] + 1 < total) notify(pair[0] + 1, "正在生成文件明细");
      }
      notify(total, format === "xlsx" ? "正在打包工作簿" : "正在写入报告");
    }
    if (format === "xlsx") {
      const { excelReport } = await import("./export.mjs");
      return excelReport(report, entries());
    }
    const { createHtmlReport } = await import("./html-report.mjs");
    if (output && !pages && !expand && report.scope !== "overview") {
      // Keep only a batch of rendered details in memory. The staging file
      // remains invisible at the chosen destination until the final rename.
      const fd = openSync(output, "wx");
      let batch = "";
      try {
        const document = createHtmlReport(report, null, (part) => {
          batch += part;
          if (batch.length >= 262144) {
            writeFileSync(fd, batch);
            batch = "";
          }
        });
        for await (const [index, item] of entries()) document.add(item, index);
        document.finish();
        if (batch) writeFileSync(fd, batch);
      } finally {
        closeSync(fd);
      }
      return;
    }
    const document = createHtmlReport(
      report,
      pages && {
        folder: path.basename(pages.directory),
        index: pages.index,
      },
    );
    for await (const [index, item] of entries()) {
      const page = document.add(item, index);
      // This is a dedicated worker. One local write avoids multiple async
      // open/write/close round trips per tiny page.
      if (page)
        writeFileSync(path.join(pages.directory, page.filename), page.content, {
          flag: "wx",
        });
    }
    return document.finish();
  }
  const content = await (needsSource
    ? withDecompiler(report.rules, render)
    : render());
  if (!output) return content;
  if (content !== undefined) writeFileSync(output, content, { flag: "wx" });
  return true;
}

async function run(data) {
  if (data.action === "detail")
    return withDecompiler(data.rules, (expand) => expand(data.item));
  if (data.action === "export") return exportReport(data);
  const { compare } = await import("./compare.mjs");
  return compare(data.request, progress);
}

try {
  parentPort.postMessage({ type: "result", value: await run(workerData) });
} catch (error) {
  parentPort.postMessage({ type: "error", message: error.message });
}
