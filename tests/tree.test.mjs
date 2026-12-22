import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildTreeIndex,
  filterTree,
  overviewTree,
  treeRows,
} from "../core/tree.mjs";

function sample() {
  const folder = (key, parentKey, status, type = "directory") => ({
    key,
    matchKey: key,
    parentKey,
    path: key,
    status,
    type,
    container: true,
  });
  const file = (key, parentKey, status) => ({
    key,
    parentKey,
    path: key,
    status,
    type: "text",
  });
  return {
    folders: [
      folder("src", null, "changed"),
      folder("nested", "src", "changed"),
      folder("stable", null, "equal"),
      folder("app.war", null, "changed", "archive"),
      folder("app.jar", "app.war", "changed", "archive"),
    ],
    items: [
      file("changed.txt", "nested", "changed"),
      file("equal.txt", "src", "equal"),
      file("new.txt", "app.jar", "added"),
      file("root.txt", null, "equal"),
    ],
  };
}
test("tree expansion preserves parent rows, indentation and archive hierarchy; collapsing never removes objects", () => {
  const tree = overviewTree(sample());
  assert.deepEqual(
    treeRows(tree).map((r) => r.item.key),
    ["app.war", "src", "stable", "root.txt"],
  );
  const rows = treeRows(tree, new Set(["src", "nested", "app.war", "app.jar"]));
  assert.equal(rows.length, 9);
  assert.equal(rows.find((r) => r.item.key === "changed.txt").level, 2);
  assert.equal(rows.find((r) => r.item.key === "new.txt").level, 2);
  assert.equal(
    treeRows(tree, new Set(["nested"])).some(
      (r) => r.item.key === "changed.txt",
    ),
    false,
  );
});
test("hide equal and hide differences retain only required ancestors; search opens the whole matching path", () => {
  const differences = overviewTree(sample(), { filter: "differences" });
  const expanded = new Set([...differences.autoExpanded]);
  assert.deepEqual(
    new Set(treeRows(differences, expanded).map((r) => r.item.key)),
    new Set(["src", "nested", "changed.txt", "app.war", "app.jar", "new.txt"]),
  );
  const equal = overviewTree(sample(), { filter: "equal" });
  const rows = treeRows(equal, equal.autoExpanded);
  assert.deepEqual(
    new Set(rows.map((r) => r.item.key)),
    new Set(["src", "stable", "root.txt", "equal.txt"]),
  );
  assert.equal(equal.matches.has("src"), false);
  const search = overviewTree(sample(), {
    search: "new.txt",
    folderKey: "src",
  });
  assert.deepEqual(
    treeRows(search, search.autoExpanded).map((r) => r.item.key),
    ["app.war", "app.jar", "new.txt"],
  );
  assert.equal(treeRows(search, new Set()).length, 1);
});
test("expanded trees retain all entries beyond UI pages and keep scoped subtree roots", () => {
  const report = sample();
  report.items.push(
    ...Array.from({ length: 5001 }, (_, i) => ({
      key: `entry-${i}`,
      parentKey: "nested",
      path: `src/nested/entry-${i}`,
      type: "text",
      status: "changed",
    })),
  );
  const tree = overviewTree(report, { folderKey: "src" });
  assert.equal(treeRows(tree).length, 2);
  const rows = treeRows(tree, new Set(["nested"]));
  assert.equal(rows.length, 5004);
  assert.ok(rows.some((r) => r.item.key === "entry-5000"));
  assert.equal(rows.find((r) => r.item.key === "changed.txt").level, 1);
});

test("queries reuse sorted siblings and preserve independent matches and expansion", () => {
  const report = sample();
  for (const n of [10, 2, 1]) {
    const key = "File" + n;
    report.items.push({
      key,
      parentKey: "src",
      path: "src/" + key,
      status: "changed",
    });
  }
  const index = buildTreeIndex(report);
  const view = filterTree(index, { folderKey: "src" });
  const search = filterTree(index, { search: "  FILE ", folderKey: "app.jar" });
  const equal = filterTree(index, { filter: "equal" });
  assert.equal(view.children, search.children);
  assert.equal(view.children.get("src"), equal.children.get("src"));
  assert.deepEqual(
    treeRows(view).map((r) => r.item.key),
    ["nested", "equal.txt", "File1", "File2", "File10"],
  );
  assert.deepEqual(
    treeRows(search, search.autoExpanded).map((r) => r.item.key),
    ["src", "File1", "File2", "File10"],
  );
  assert.deepEqual([...search.autoExpanded], ["src"]);
  assert.equal(view.autoExpanded.size, 0);
  assert.equal(search.matches.has("src"), false);
  assert.equal(view.matches.has("src"), true);
  assert.equal(equal.accepted.has("File1"), false);
  assert.deepEqual(
    report.items.slice(-3).map((item) => item.key),
    ["File10", "File2", "File1"],
  );
});

test("a 20,000-file index remains searchable through the final page and can be refreshed", () => {
  const items = Array.from({ length: 20_000 }, (_, i) => ({
    key: "key" + i,
    parentKey: "missing-folder",
    path: "file" + i,
    status: i % 5 === 0 ? "changed" : "equal",
  })).reverse();
  const index = buildTreeIndex({ items });
  const all = treeRows(filterTree(index));
  assert.equal(all.length, items.length);
  assert.equal(all[0].item.key, "key0");
  assert.equal(all.at(-1).item.key, "key19999");
  assert.equal(
    treeRows(filterTree(index, { filter: "differences" })).length,
    4000,
  );
  const result = treeRows(filterTree(index, { search: "FILE19999" }));
  assert.deepEqual(result, [{ item: items[0], level: 0 }]);
  const refreshed = buildTreeIndex({ items: items.slice(1) });
  assert.equal(
    treeRows(filterTree(refreshed, { search: "FILE19999" })).length,
    0,
  );
});
