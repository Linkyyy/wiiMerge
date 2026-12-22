import { randomUUID } from "node:crypto";
import { validateRules } from "./rules.mjs";
import { VERSION_LABELS, comparisonPaths, BULK_ITEMS } from "./inputs.mjs";
import { compareText, textComparator } from "./text.mjs";
import { collectSources } from "./sources.mjs";
import { isWorkbook, archiveDisplayPath } from "./archive.mjs";
import { SMALL_FILE } from "./io.mjs";
import { setImmediate } from "node:timers/promises";
import { compareContent } from "./content.mjs";
import { ClassDecompiler } from "./decompile.mjs";
import {
  describeVersion,
  summarize,
  mergeFolders,
  mergeVersionFolders,
  updateFolderStatuses,
} from "./folders.mjs";
export { safeRead, decode } from "./io.mjs";

async function compareEntry(key, [left, right], context) {
  const item = {
    key,
    path:
      right?.displayPath ??
      left?.displayPath ??
      archiveDisplayPath(right?.path ?? left.path),
    leftParent: left?.parentKey ? "folder:" + left.parentKey : null,
    rightParent: right?.parentKey ? "folder:" + right.parentKey : null,
    parentKey: (right ?? left)?.parentKey
      ? "folder:" + (right ?? left).parentKey
      : null,
    leftPath: left?.path ?? null,
    rightPath: right?.path ?? null,
    leftSize: left?.size ?? null,
    rightSize: right?.size ?? null,
    leftArchiveSteps: left?.archiveSteps,
    rightArchiveSteps: right?.archiveSteps,
    duplicateVariant: !!(left?.duplicates?.length || right?.duplicates?.length),
    warnings: [
      ...new Set([
        ...(left?.warnings || []).map((message) => `左侧：${message}`),
        ...(right?.warnings || []).map((message) => `右侧：${message}`),
      ]),
    ],
    status: !left ? "added" : !right ? "removed" : "equal",
    type: "binary",
  };
  try {
    if (left?.error || right?.error)
      throw new Error(
        [...new Set([left?.error, right?.error].filter(Boolean))].join("；"),
      );
    if (left?.kind === "directory" || right?.kind === "directory") {
      item.type = "directory";
      item.details = {
        kind: "directory",
        equal: left?.kind === "directory" && right?.kind === "directory",
        note:
          left && right && left.kind !== right.kind
            ? "同名路径类型不同：一侧是文件，另一侧是空文件夹。"
            : "空文件夹。文件夹状态同时汇总下属对象的差分。",
      };
      if (left && right) item.status = item.details.equal ? "equal" : "changed";
      return item;
    }
    const { type, sizes, hashes, details } = await compareContent(
      [left, right],
      context,
    );
    item.type = type;
    item.details = details;
    [item.leftSize, item.rightSize] = sizes;
    [item.leftFingerprint, item.rightFingerprint] = hashes;
    if (left && right) item.status = item.details.equal ? "equal" : "changed";
  } catch (error) {
    item.status = "error";
    item.error = error.message;
  }
  return item;
}

async function compareVersions(key, entries, context) {
  const source = entries.find(Boolean);
  const versions = entries.map(describeVersion);
  const label = (i) => `版本 ${VERSION_LABELS[i]}：`;
  const item = {
    key,
    path: source.displayPath ?? archiveDisplayPath(source.path),
    parentKey: versions.find(Boolean).parentKey,
    versions,
    type: "binary",
    warnings: entries.flatMap((entry, i) =>
      (entry?.warnings ?? []).map((warning) => label(i) + warning),
    ),
  };
  try {
    const errors = entries.flatMap((entry, i) =>
      entry?.error ? [label(i) + entry.error] : [],
    );
    if (errors.length) throw new Error(errors.join("；"));
    const { type, sizes, details } = await compareContent(entries, context);
    item.type = type;
    item.details = details;
    versions.forEach((version, i) => {
      if (version) version.size = sizes[i];
    });
    item.status = entries.every(Boolean)
      ? item.details.equal
        ? "equal"
        : "changed"
      : "missing";
  } catch (error) {
    item.status = "error";
    item.error = error.message;
  }
  return item;
}

// Keep at most eight independent small jobs in flight so that a pending
// decompile does not suspend the entire walk. Large files and workbooks
// share a single lane to bound the number of simultaneous parsers/buffers.
async function compareIndex(keys, sources, rules, progress) {
  const items = new Array(keys.length);
  const compareOne = sources.length > 2 ? compareVersions : compareEntry;
  const context = {
    rules,
    bulk: keys.length >= BULK_ITEMS,
    compareTexts: textComparator(rules),
    decompiler: new ClassDecompiler(),
  };
  let next = 0,
    completed = 0;
  let large = Promise.resolve();
  async function run(index, key, entries) {
    const item = await compareOne(key, entries, context);
    items[index] = item;
    completed++;
    progress({
      phase: "compare",
      completed,
      total: keys.length,
      message: `已比较 ${item.path}`,
    });
    // Give decompiler replies and cancellation a turn during long runs of
    // synchronous small-file reads.
    if (completed % 128 === 0) await setImmediate();
  }
  async function lane() {
    while (next < keys.length) {
      const index = next++,
        key = keys[index];
      const entries = sources.map((source) => {
        const entry = source.entries.get(key);
        source.entries.delete(key);
        return entry;
      });
      if (
        entries.some((e) => e && (e.size > SMALL_FILE || isWorkbook(e.path)))
      ) {
        large = large.then(() => run(index, key, entries));
        await large;
      } else await run(index, key, entries);
    }
  }
  progress({
    phase: "compare",
    completed: 0,
    total: keys.length,
    message: "正在核对文件内容",
  });
  try {
    await Promise.all(Array.from({ length: Math.min(8, keys.length) }, lane));
    return items;
  } finally {
    context.decompiler.close();
  }
}

export async function compare(request, onProgress) {
  const paths = comparisonPaths(request);
  const started = Date.now(),
    rules = validateRules(request.rules);
  let lastProgress = 0,
    phase;
  const progress = (value) => {
    if (phase !== value.phase || Date.now() - lastProgress > 80) {
      onProgress?.(value);
      lastProgress = Date.now();
      phase = value.phase;
    }
  };
  const mode = request.mode;
  const multiple = paths.length > 2;
  let items,
    folders = [],
    warnings = [],
    excluded = 0;
  if (mode === "text") {
    if (typeof request.left !== "string" || typeof request.right !== "string")
      throw new Error("请输入左右两侧文本");
    const details = compareText(request.left, request.right, rules);
    items = [
      {
        key: "text",
        path: "文本比较",
        leftPath: "左侧文本",
        rightPath: "右侧文本",
        type: "text",
        status: details.equal ? "equal" : "changed",
        details,
      },
    ];
  } else {
    const labels = multiple
      ? VERSION_LABELS.slice(0, paths.length).map((label) => `版本 ${label}`)
      : ["左侧", "右侧"];
    const sources = await collectSources(paths, rules, progress);
    for (const [i, source] of sources.entries()) {
      const side = labels[i];
      if (multiple) {
        // Empty directories and failed archives already have a container row.
        for (const [key, entry] of source.entries) {
          const container = source.containers.get(key);
          if (
            entry.kind === "directory" ||
            (entry.error && container?.error && container.path === entry.path)
          )
            source.entries.delete(key);
        }
      }
      excluded += source.excluded;
      for (const w of source.warnings)
        warnings.push({
          ...w,
          side,
          message: `${side}归档「${w.archive}」：路径「${w.path}」出现 ${w.count} 次；${w.directory ? "重复目录已合并" : "全部文件按出现顺序分别比较，带 ⟦同名#N⟧ 的是后续条目"}`,
        });
    }
    if (mode === "folders" && sources.some((source) => !source.directory))
      throw new Error(`文件夹模式需要选择 ${paths.length} 个文件夹`);
    const unique = new Set();
    for (const source of sources)
      for (const key of source.entries.keys()) unique.add(key);
    const keys = [...unique].sort(new Intl.Collator("en").compare);
    folders = multiple
      ? mergeVersionFolders(sources)
      : mergeFolders(...sources);
    items = await compareIndex(keys, sources, rules, progress);
  }
  const summary = summarize(items, multiple, excluded);
  const report = updateFolderStatuses({
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    mode,
    ...(multiple
      ? { paths }
      : {
          leftLabel: mode === "text" ? "左侧文本" : paths[0],
          rightLabel: mode === "text" ? "右侧文本" : paths[1],
        }),
    rules,
    summary,
    warnings,
    folders,
    items,
  });
  report.durationMs = Date.now() - started;
  progress({
    phase: "complete",
    message: "比较完成",
    completed: items.length,
    total: items.length,
  });
  return report;
}
