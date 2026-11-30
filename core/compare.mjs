import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import iconv from "iconv-lite";
import { validateRules, pathMatcher } from "./rules.mjs";
import { VERSION_LABELS, comparisonPaths } from "./inputs.mjs";
import { compareText, compareTextVersions } from "./text.mjs";
import { compareExcel, compareExcelVersions } from "./excel.mjs";
import {
  readArchive,
  LIMITS,
  isArchive,
  isWorkbook,
  archiveDisplayPath,
} from "./archive.mjs";
import {
  describeVersion,
  mergeFolders,
  mergeVersionFolders,
  updateFolderStatuses,
} from "./folders.mjs";
import { safeRead, inspectFile } from "./io.mjs";
export { safeRead } from "./io.mjs";

const hash = (buffer) => createHash("sha256").update(buffer).digest("hex");
export function decode(buffer, encoding) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe)
    return iconv.decode(buffer.subarray(2), "utf16le");
  if (buffer[0] === 0xfe && buffer[1] === 0xff)
    return iconv.decode(buffer.subarray(2), "utf16be");
  if (encoding !== "auto") return iconv.decode(buffer, encoding);
  const sample = buffer.subarray(0, 8192);
  if (sample.includes(0)) return null;
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    const controls = [...value.slice(0, 8192)].filter(
      (c) => c.charCodeAt(0) < 32 && !"\r\n\t\f".includes(c),
    ).length;
    return controls > 3 ? null : value.replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

async function collectSource(filename, rules, progress) {
  const matcher = pathMatcher(rules),
    entries = new Map(),
    containers = new Map(),
    warnings = [];
  let excluded = 0;
  const keyFor = (entry) => {
    const matchedPath = matcher.key(entry.path);
    if (!matchedPath) throw new Error(`路径匹配规则产生空路径：${entry.path}`);
    const key = JSON.stringify([
      matchedPath,
      (entry.duplicates || []).map(([p, n]) => [matcher.key(p), n]),
    ]);
    return key;
  };
  const add = (entry) => {
    const key = keyFor(entry);
    if (entries.has(key))
      throw new Error(
        `路径匹配冲突：「${entries.get(key).path}」与「${entry.path}」；请调整大小写或路径替换规则`,
      );
    entries.set(key, entry);
    return key;
  };
  const container = (entry) => {
    const key = keyFor(entry),
      old = containers.get(key);
    if (old && old.path !== entry.path)
      throw new Error(
        `路径匹配冲突：「${old.path}」与「${entry.path}」；请调整匹配规则`,
      );
    containers.set(key, { ...old, ...entry });
    return key;
  };
  const expand = async (
    buffer,
    prefix = "",
    depth = 0,
    displayPrefix = "",
    archiveSteps = [],
    duplicates = [],
    notices = [],
    parentKey = null,
  ) => {
    if (depth > LIMITS.depth) throw new Error("嵌套归档超过 3 层上限");
    const archive = await readArchive(buffer);
    const populated = new Set();
    for (const { name } of archive)
      for (
        let i = name.indexOf("/");
        i >= 0 && i < name.length - 1;
        i = name.indexOf("/", i + 1)
      )
        populated.add(name.slice(0, i + 1));
    for (const item of archive) {
      const rel = prefix + item.name;
      if (matcher.excluded(rel)) {
        excluded++;
        continue;
      }
      const displayPath = displayPrefix + item.displayName;
      const steps = [
        ...archiveSteps,
        { name: item.name, occurrence: item.occurrence },
      ];
      const variants =
        item.occurrence > 1
          ? [...duplicates, [rel, item.occurrence]]
          : duplicates;
      const notice =
        item.duplicateCount > 1
          ? `同名路径「${rel}」共 ${item.duplicateCount} 项，当前为第 ${item.occurrence} 项；${item.directory ? "重复目录已合并" : "每份文件均按出现顺序分别比较"}`
          : null;
      const itemNotices = notice ? [...notices, notice] : notices;
      if (notice && item.occurrence === 1)
        warnings.push({
          archive: displayPrefix.replace(/!\/$/, "") || path.basename(filename),
          path: rel,
          count: item.duplicateCount,
          directory: !!item.directory,
        });
      // ZIP directory records are optional. Materialize implied parents too.
      let itemParent = parentKey;
      const parts = item.name.replace(/\/$/, "").split("/");
      for (let n = 1; n < parts.length; n++) {
        const directoryPath = parts.slice(0, n).join("/");
        itemParent = container({
          path: prefix + directoryPath,
          displayPath: displayPrefix + archiveDisplayPath(directoryPath),
          kind: "directory",
          duplicates,
          parentKey: itemParent,
        });
      }
      if (item.directory) {
        container({
          path: rel.replace(/\/$/, ""),
          displayPath: displayPath.replace(/\/$/, ""),
          kind: "directory",
          duplicates: variants,
          parentKey: itemParent,
        });
        if (!populated.has(item.name))
          add({
            path: rel.replace(/\/$/, ""),
            displayPath: displayPath.replace(/\/$/, ""),
            kind: "directory",
            parentKey: itemParent,
            size: 0,
            archiveSteps: steps,
            duplicates: variants,
            warnings: itemNotices,
          });
        continue;
      }
      if (isArchive(item.name)) {
        const archiveKey = container({
          path: rel,
          displayPath,
          kind: "archive",
          duplicates: variants,
          parentKey: itemParent,
        });
        try {
          await expand(
            item.buffer,
            `${rel}!/`,
            depth + 1,
            `${displayPath}!/`,
            steps,
            variants,
            itemNotices,
            archiveKey,
          );
        } catch (error) {
          containers.get(archiveKey).error = error.message;
          add({
            parentKey: itemParent,
            path: rel,
            displayPath,
            archiveSteps: steps,
            duplicates: variants,
            warnings: itemNotices,
            error: error.message,
          });
        }
      } else {
        add({
          parentKey: itemParent,
          path: rel,
          displayPath,
          archiveSteps: steps,
          duplicates: variants,
          warnings: itemNotices,
          size: item.size,
          read: async () => item.buffer,
        });
      }
    }
  };
  const walk = async (dir, prefix = "", depth = 0, parentKey = null) => {
    if (depth > 64) throw new Error("文件夹嵌套超过 64 层");
    const children = await fs.readdir(dir, { withFileTypes: true });
    if (!children.length && prefix)
      add({
        path: prefix.replace(/\/$/, ""),
        kind: "directory",
        parentKey: containers.get(parentKey)?.parentKey ?? null,
        size: 0,
      });
    children.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const child of children) {
      const rel = prefix + child.name,
        absolute = path.join(dir, child.name);
      if (matcher.excluded(rel)) {
        excluded++;
        continue;
      }
      if (child.isSymbolicLink()) {
        add({
          path: rel,
          parentKey,
          error: "符号链接已跳过，避免读取比较范围外的数据",
        });
        continue;
      }
      if (child.isDirectory()) {
        const directoryKey = container({
          path: rel,
          displayPath: archiveDisplayPath(rel),
          kind: "directory",
          parentKey,
        });
        await walk(absolute, `${rel}/`, depth + 1, directoryKey);
        continue;
      }
      if (!child.isFile()) {
        add({ path: rel, parentKey, error: "不支持设备、管道或特殊文件" });
        continue;
      }
      progress?.({ phase: "scan", message: `正在扫描 ${rel}` });
      try {
        const stat = await fs.lstat(absolute);
        if (isArchive(rel)) {
          const archiveKey = container({
            path: rel,
            displayPath: archiveDisplayPath(rel),
            kind: "archive",
            parentKey,
          });
          await expand(
            await safeRead(absolute),
            `${rel}!/`,
            0,
            `${archiveDisplayPath(rel)}!/`,
            [{ name: rel, occurrence: 1 }],
            [],
            [],
            archiveKey,
          );
        } else
          add({
            path: rel,
            parentKey,
            size: stat.size,
            file: absolute,
            read: () => safeRead(absolute),
          });
      } catch (error) {
        const failed = containers.get(keyFor({ path: rel }));
        if (failed) failed.error = error.message;
        add({ path: rel, parentKey, error: error.message });
      }
    }
  };
  const stat = await fs.lstat(filename);
  if (stat.isSymbolicLink())
    throw new Error("请选择真实文件或文件夹，不支持符号链接");
  if (stat.isDirectory()) await walk(filename);
  else if (stat.isFile() && isArchive(filename))
    await expand(await safeRead(filename));
  else if (stat.isFile())
    return {
      tree: false,
      containers,
      entries: new Map([
        [
          "file",
          {
            path: path.basename(filename),
            size: stat.size,
            file: filename,
            read: () => safeRead(filename),
          },
        ],
      ]),
      excluded,
      warnings,
    };
  else throw new Error("请选择普通文件或文件夹");
  return {
    tree: true,
    containers,
    entries,
    excluded,
    warnings,
    directory: stat.isDirectory(),
  };
}

async function readEntries(entries, rules) {
  const workbooks = entries.map((entry) => entry && isWorkbook(entry.path));
  const excel = workbooks.some(Boolean);
  if (excel && entries.some((entry, i) => entry && !workbooks[i]))
    throw new Error("Excel 必须与 Excel 文件比较");

  const inspected = [];
  for (const entry of entries)
    inspected.push(
      !excel && rules.encoding === "auto" && entry?.file
        ? await inspectFile(entry.file)
        : null,
    );
  const sizes = entries.map(
    (entry, i) => inspected[i]?.size ?? entry?.size ?? null,
  );
  const hashes = [];
  if (inspected.some((info) => info?.binary)) {
    for (const [i, entry] of entries.entries())
      hashes.push(
        entry ? (inspected[i]?.hash ?? hash(await entry.read())) : null,
      );
    return {
      type: "binary",
      sizes,
      hashes,
      note: "流式读取并比较 SHA-256 指纹，无固定文件大小限制。",
    };
  }

  const buffers = [];
  for (const [i, entry] of entries.entries()) {
    const info = inspected[i];
    const buffer = entry ? await entry.read() : null;
    const checksum = buffer ? hash(buffer) : null;
    if (info && info.hash !== checksum)
      throw new Error("读取期间文件发生变化，请重新比较");
    buffers.push(buffer);
    hashes.push(checksum);
  }
  if (excel) return { type: "excel", sizes, hashes, data: buffers };
  const texts = buffers.map(
    (buffer) => buffer && decode(buffer, rules.encoding),
  );
  if (buffers.every((buffer, i) => !buffer || texts[i] !== null))
    return { type: "text", sizes, hashes, data: texts };
  return {
    type: "binary",
    sizes,
    hashes,
    note: "二进制或无法按所选编码解码的内容按原始字节比较；可在规则中指定文本编码。",
  };
}

async function compareEntry(key, left, right, rules) {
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
    const { type, sizes, hashes, data, note } = await readEntries(
      [left, right],
      rules,
    );
    item.type = type;
    [item.leftSize, item.rightSize] = sizes;
    [item.leftFingerprint, item.rightFingerprint] = hashes;
    if (type === "excel")
      item.details = await compareExcel(data[0], data[1], rules);
    else if (type === "text")
      item.details = compareText(data[0] ?? "", data[1] ?? "", rules);
    else
      item.details = {
        kind: "binary",
        equal: !!left && !!right && hashes[0] === hashes[1],
        leftHash: hashes[0],
        rightHash: hashes[1],
        note,
      };
    if (left && right) item.status = item.details.equal ? "equal" : "changed";
  } catch (error) {
    item.status = "error";
    item.error = error.message;
  }
  return item;
}

async function compareVersions(key, entries, rules) {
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
    const { type, sizes, hashes, data, note } = await readEntries(
      entries,
      rules,
    );
    item.type = type;
    versions.forEach((version, i) => {
      if (version) version.size = sizes[i];
    });
    if (type === "excel")
      item.details = await compareExcelVersions(data, rules);
    else if (type === "text") item.details = compareTextVersions(data, rules);
    else
      item.details = {
        kind: "binary",
        equal: hashes.every((value) => value === hashes[0]),
        hashes,
        note,
      };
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

export async function compare(request, onProgress) {
  const paths = comparisonPaths(request);
  const started = Date.now(),
    rules = validateRules(request.rules);
  let lastProgress = 0;
  const progress = (value) => {
    if (Date.now() - lastProgress > 80 || value.phase === "complete") {
      onProgress?.(value);
      lastProgress = Date.now();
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
    const sources = [];
    for (const [i, filename] of paths.entries()) {
      const side = labels[i];
      progress({ phase: "scan", message: `正在扫描${side}…` });
      const source = await collectSource(filename, rules, progress);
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
      sources.push(source);
      excluded += source.excluded;
      for (const w of source.warnings)
        warnings.push({
          ...w,
          side,
          message: `${side}归档「${w.archive}」：路径「${w.path}」出现 ${w.count} 次；${w.directory ? "重复目录已合并" : "全部文件按出现顺序分别比较，带 ⟦同名#N⟧ 的是后续条目"}`,
        });
    }
    if (sources.some((source) => source.tree !== sources[0].tree))
      throw new Error(
        "请选择同类输入：普通文件，或文件夹 / ZIP、WAR、JAR 归档",
      );
    if (mode === "folders" && sources.some((source) => !source.directory))
      throw new Error(`文件夹模式需要选择 ${paths.length} 个文件夹`);
    const keys = [
      ...new Set(sources.flatMap((source) => [...source.entries.keys()])),
    ].sort((a, b) => a.localeCompare(b, "en"));
    folders = multiple
      ? mergeVersionFolders(sources)
      : mergeFolders(...sources);
    items = [];
    for (const [index, key] of keys.entries()) {
      const entries = sources.map((source) => source.entries.get(key));
      const display = multiple
        ? entries.find(Boolean)
        : (entries[1] ?? entries[0]);
      progress({
        phase: "compare",
        message: `正在比较 ${display.displayPath ?? display.path}`,
        completed: index,
        total: keys.length,
      });
      items.push(
        multiple
          ? await compareVersions(key, entries, rules)
          : await compareEntry(key, entries[0], entries[1], rules),
      );
    }
  }
  const summary = {
    added: 0,
    removed: 0,
    changed: 0,
    equal: 0,
    error: 0,
    ...(multiple ? { missing: 0 } : {}),
    total: items.length,
    excluded,
  };
  for (const item of items) summary[item.status]++;
  progress({
    phase: "complete",
    message: "比较完成",
    completed: items.length,
    total: items.length,
  });
  return updateFolderStatuses({
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    durationMs: Date.now() - started,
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
}
