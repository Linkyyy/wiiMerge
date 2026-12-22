import { overviewObjects } from "./folders.mjs";

const comparePaths = new Intl.Collator("zh-CN", { numeric: true }).compare;
const order = (a, b) =>
  Number(!!b.container) - Number(!!a.container) || comparePaths(a.path, b.path);

// The structure and sibling order only change when a new report arrives.
export function buildTreeIndex(report) {
  const objects = overviewObjects(report);
  const byKey = new Map();
  const children = new Map();
  for (const item of objects) byKey.set(item.key, item);
  for (const item of objects) {
    const parent = byKey.has(item.parentKey) ? item.parentKey : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(item);
  }
  for (const siblings of children.values())
    if (siblings.length > 1) siblings.sort(order);
  return { byKey, children, all: new Set(byKey.keys()) };
}

export function filterTree(
  { byKey, children, all },
  { filter = "all", search = "", folderKey = null } = {},
) {
  const query = search.trim().toLowerCase();
  const autoExpanded = new Set();
  if (!query && filter === "all")
    return {
      byKey,
      children,
      matches: all,
      accepted: all,
      autoExpanded,
      rootKey: folderKey,
    };

  const matches = new Set();
  const accepted = new Set();
  for (const item of byKey.values()) {
    const statusMatches =
      filter === "all" ||
      (filter === "differences"
        ? item.status !== "equal"
        : item.status === filter);
    if (!statusMatches || (query && !item.path.toLowerCase().includes(query)))
      continue;
    matches.add(item.key);
    let object = item;
    while (object && !accepted.has(object.key)) {
      accepted.add(object.key);
      const parent = byKey.get(object.parentKey);
      if (parent) autoExpanded.add(parent.key);
      object = parent;
    }
  }
  return {
    byKey,
    children,
    matches,
    accepted,
    autoExpanded,
    rootKey: query ? null : folderKey,
  };
}

export function overviewTree(report, options) {
  return filterTree(buildTreeIndex(report), options);
}

export function treeRows(tree, expanded = new Set()) {
  // Walk one sibling group per level. Filtering out 20,000 entries should
  // not require allocating 20,000 temporary rows or reversing the group.
  const stack = [{ siblings: tree.children.get(tree.rootKey) || [], next: 0 }];
  const rows = [];
  const seen = new Set();
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.next === frame.siblings.length) {
      stack.pop();
      continue;
    }
    const item = frame.siblings[frame.next++];
    if (!tree.accepted.has(item.key) || seen.has(item.key)) continue;
    seen.add(item.key);
    rows.push({ item, level: stack.length - 1 });
    if (item.container && expanded.has(item.key)) {
      const siblings = tree.children.get(item.key);
      if (siblings) stack.push({ siblings, next: 0 });
    }
  }
  return rows;
}
