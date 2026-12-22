import fs from "node:fs/promises";
import { lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathMatcher } from "./rules.mjs";
import {
  readArchive,
  LIMITS,
  isArchive,
  archiveDisplayPath,
} from "./archive.mjs";
import { safeRead, inspectFile } from "./io.mjs";

async function scanSource(filename, matcher, progress) {
  const entries = new Map(),
    containers = new Map(),
    archives = new Map(),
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
  // Index packages by the same normalized path and occurrence as files.
  // Hold a path for disk inputs; nested archives already have their raw bytes.
  const queue = (entry) => {
    const key = entry.root ? "file" : keyFor(entry);
    if (archives.has(key))
      throw new Error(
        `归档路径匹配冲突：「${archives.get(key).path}」与「${entry.path}」`,
      );
    archives.set(key, { ...entry, kind: "archive" });
  };
  const expand = async (entry) => {
    const {
      root,
      depth,
      archiveSteps,
      duplicates = [],
      warnings: notices = [],
    } = entry;
    const prefix = root ? "" : entry.path + "!/";
    const displayPrefix = root ? "" : entry.displayPath + "!/";
    const parentKey = root
      ? null
      : container({
          path: entry.path,
          displayPath: entry.displayPath,
          kind: "archive",
          duplicates,
          parentKey: entry.parentKey,
        });
    if (depth > LIMITS.depth) throw new Error("嵌套归档超过 3 层上限");
    const archive = await readArchive(
      entry.buffer ?? (await safeRead(entry.file)),
    );
    const directoryKeys = new Map();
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
        if (directoryKeys.has(directoryPath)) {
          itemParent = directoryKeys.get(directoryPath);
          continue;
        }
        itemParent = container({
          path: prefix + directoryPath,
          displayPath: displayPrefix + archiveDisplayPath(directoryPath),
          kind: "directory",
          duplicates,
          parentKey: itemParent,
        });
        directoryKeys.set(directoryPath, itemParent);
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
      const child = {
        parentKey: itemParent,
        path: rel,
        displayPath,
        archiveSteps: steps,
        duplicates: variants,
        warnings: itemNotices,
        size: item.size,
      };
      if (isArchive(item.name)) {
        queue({
          ...child,
          depth: depth + 1,
          buffer: item.buffer,
          inWar: entry.inWar || isWar(item.name),
        });
      } else add({ ...child, buffer: item.buffer });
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
        const stat = lstatSync(absolute);
        if (!stat.isFile()) throw new Error("不读取设备或符号链接");
        if (isArchive(rel)) {
          queue({
            path: rel,
            displayPath: archiveDisplayPath(rel),
            parentKey,
            size: stat.size,
            file: absolute,
            depth: 0,
            inWar: isWar(rel),
            archiveSteps: [{ name: rel, occurrence: 1 }],
          });
        } else
          add({
            path: rel,
            parentKey,
            size: stat.size,
            file: absolute,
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
  const directory = stat.isDirectory();
  if (directory) await walk(filename);
  else if (stat.isFile()) {
    const entry = {
      path: path.basename(filename),
      size: stat.size,
      file: filename,
    };
    if (isArchive(filename)) {
      queue({
        ...entry,
        root: true,
        archiveSteps: [],
        depth: 0,
        inWar: isWar(filename),
      });
    } else entries.set("file", entry);
  } else throw new Error("请选择普通文件或文件夹");
  return {
    tree: directory || isArchive(filename),
    containers,
    entries,
    archives,
    warnings,
    directory,
    get excluded() {
      return excluded;
    },
    async resolve(key, md5) {
      const entry = archives.get(key);
      if (!entry) return;
      archives.delete(key);
      const { buffer, file, ...metadata } = entry;
      if (md5) {
        const leaf = { ...metadata, md5 };
        if (entry.root) entries.set(key, leaf);
        else add(leaf);
        return;
      }
      try {
        await expand(entry);
      } catch (error) {
        if (entry.root) throw error;
        const failed = containers.get(key);
        if (failed) failed.error = error.message;
        add({ ...metadata, error: error.message });
      }
    },
  };
}

const isWar = (name) => /\.war$/i.test(name);

async function matchingDigest(group) {
  if (!group.every((entry) => entry?.inWar && entry.size === group[0].size))
    return null;
  let matched;
  for (const entry of group) {
    // MD5 is a shortcut for read-only comparisons only. Workspace edits
    // still use SHA-256 and never adopt these unopened entries.
    const digest = entry.buffer
      ? createHash("md5").update(entry.buffer).digest("hex")
      : (await inspectFile(entry.file, { archiveMD5: true })).hash;
    if (matched && matched !== digest) return null;
    matched = digest;
  }
  return matched;
}

export async function collectSources(paths, rules, progress) {
  const matcher = pathMatcher(rules);
  const sources = await Promise.all(
    paths.map((filename) => {
      progress?.({ phase: "scan", message: `正在扫描 ${filename}` });
      return scanSource(filename, matcher, progress);
    }),
  );
  if (sources.some((source) => source.tree !== sources[0].tree))
    throw new Error("请选择同类输入：普通文件，或文件夹 / ZIP、WAR、JAR 归档");

  // Open input roots first, so a WAR inside a ZIP can match a WAR on disk.
  // Each subsequent pass adds only the next layer of unmatched packages.
  async function resolve(key) {
    const group = sources.map((source) => source.archives.get(key));
    progress?.({
      phase: "scan",
      message: `正在检查归档 ${group.find(Boolean).path}`,
    });
    let digest;
    try {
      digest = await matchingDigest(group);
    } catch {
      // MD5 may be unavailable. Opening normally also reports per-side I/O errors.
    }
    for (const source of sources) await source.resolve(key, digest);
  }
  if (sources.some((source) => source.archives.has("file")))
    await resolve("file");
  while (sources.some((source) => source.archives.size)) {
    const keys = new Set(
      sources.flatMap((source) => [...source.archives.keys()]),
    );
    for (const key of keys) await resolve(key);
  }
  return sources;
}
