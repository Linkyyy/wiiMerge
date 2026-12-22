const counts = (multiple) => ({
  added: 0,
  removed: 0,
  changed: 0,
  equal: 0,
  error: 0,
  ...(multiple ? { missing: 0 } : {}),
  total: 0,
});

export function summarize(items, multiple, excluded = 0) {
  const result = { ...counts(multiple), total: items.length, excluded };
  for (const item of items) result[item.status]++;
  return result;
}

export function describeVersion(entry) {
  return entry
    ? {
        path: entry.path,
        type: entry.kind ?? "file",
        size: entry.size ?? null,
        parentKey: entry.parentKey ? "folder:" + entry.parentKey : null,
      }
    : null;
}

export function mergeFolders(left, right) {
  return [
    ...new Set([...left.containers.keys(), ...right.containers.keys()]),
  ].map((matchKey) => {
    const a = left.containers.get(matchKey),
      b = right.containers.get(matchKey),
      source = b || a;
    const conflict =
      (!a && left.entries.has(matchKey)) ||
      (!b && right.entries.has(matchKey)) ||
      (a && b && a.kind !== b.kind);
    const error = [...new Set([a?.error, b?.error].filter(Boolean))].join("；");
    return {
      key: "folder:" + matchKey,
      matchKey,
      path: source.displayPath || source.path,
      type: source.kind,
      container: true,
      leftPath: a?.path ?? null,
      rightPath: b?.path ?? null,
      leftParent: a?.parentKey ? "folder:" + a.parentKey : null,
      rightParent: b?.parentKey ? "folder:" + b.parentKey : null,
      parentKey: source.parentKey ? "folder:" + source.parentKey : null,
      baseStatus: error
        ? "error"
        : conflict
          ? "changed"
          : !a
            ? "added"
            : !b
              ? "removed"
              : "equal",
      error:
        error ||
        (conflict ? "同名路径类型不同：文件夹、归档或普通文件。" : undefined),
    };
  });
}

export function mergeVersionFolders(sources) {
  const keys = new Set(
    sources.flatMap((source) => [...source.containers.keys()]),
  );
  return [...keys].map((matchKey) => {
    const container = sources
      .map((source) => source.containers.get(matchKey))
      .find(Boolean);
    const entries = sources.map(
      (source) =>
        source.containers.get(matchKey) ?? source.entries.get(matchKey),
    );
    const versions = entries.map(describeVersion);
    const kinds = new Set(
      versions.filter(Boolean).map((version) => version.type),
    );
    const conflict = kinds.size > 1;
    const error = [
      ...new Set(entries.map((entry) => entry?.error).filter(Boolean)),
    ].join("；");
    return {
      key: "folder:" + matchKey,
      matchKey,
      path: container.displayPath ?? container.path,
      type: container.kind,
      container: true,
      versions,
      parentKey: describeVersion(container).parentKey,
      baseStatus: error
        ? "error"
        : conflict
          ? "changed"
          : versions.every(Boolean)
            ? "equal"
            : "missing",
      error:
        error ||
        (conflict ? "同名路径类型不同：文件夹、归档或普通文件。" : undefined),
    };
  });
}

const parents = (object) =>
  object.versions
    ? object.versions.map((version) => version?.parentKey)
    : [object.leftParent, object.rightParent];

// Recomputed for exports after draft edits too; each file contributes once per ancestor.
export function updateFolderStatuses(report) {
  const folders = report.folders || [],
    byKey = new Map(folders.map((f) => [f.key, f]));
  for (const folder of folders) {
    folder.status = folder.baseStatus;
    folder.counts = counts(report.paths);
  }
  for (const item of report.items) {
    if (item.type === "directory") continue;
    const seen = new Set(),
      pending = parents(item);
    while (pending.length) {
      const key = pending.pop(),
        folder = byKey.get(key);
      if (!folder || seen.has(key)) continue;
      seen.add(key);
      folder.counts[item.status]++;
      folder.counts.total++;
      pending.push(...parents(folder));
    }
  }
  const pending = [...folders];
  for (const folder of folders) {
    if (folder.counts.error) folder.status = "error";
    else if (
      folder.status === "equal" &&
      folder.counts.total !== folder.counts.equal
    )
      folder.status = "changed";
  }
  while (pending.length) {
    const child = pending.pop();
    if (child.status === "equal") continue;
    for (const key of new Set(parents(child))) {
      const parent = byKey.get(key);
      if (!parent) continue;
      const status =
        child.status === "error"
          ? "error"
          : parent.status === "equal"
            ? "changed"
            : parent.status;
      if (status !== parent.status) {
        parent.status = status;
        pending.push(parent);
      }
    }
  }
  report.folderSummary = counts(report.paths);
  for (const folder of folders) {
    report.folderSummary[folder.status]++;
    report.folderSummary.total++;
  }
  report.objectSummary = counts(report.paths);
  for (const object of overviewObjects(report)) {
    report.objectSummary[object.status]++;
    report.objectSummary.total++;
  }
  return report;
}

export function overviewObjects(report) {
  const folders = report.folders || [],
    matches = new Set(folders.map((f) => f.matchKey));
  if (report.paths) return [...folders, ...report.items];
  return [
    ...folders,
    ...report.items.filter(
      (i) => i.type !== "directory" && !matches.has(i.key),
    ),
  ];
}
