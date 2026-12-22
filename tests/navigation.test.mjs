import { test } from "node:test";
import assert from "node:assert/strict";
import { textModel } from "../core/hunks.mjs";
import {
  textNavigation,
  excelNavigation,
  mapPosition,
  selectionAt,
  adjacentChange,
  sheetPosition,
  readOnlyNavigation,
} from "../core/navigation.mjs";

test("missing Excel sides use insertion points while the existing side retains its row position", () => {
  const details = {
    sheets: [{ name: "New", leftMaxRow: 0, rightMaxRow: 2000 }],
  };
  const nav = excelNavigation(details, [
    {
      sheet: "New",
      column: "A",
      leftRow: null,
      rightRow: 1900,
      status: "added",
    },
  ]);
  assert.equal(nav.ranges[0].leftStart, nav.ranges[0].leftEnd);
  assert.equal(nav.ranges[0].rightStart, 1899);
  assert.equal(nav.ranges[0].rightEnd, 1900);
});

test("visual text navigation can land between changes and resume in either direction", () => {
  const a = Array.from({ length: 2000 }, (_, i) => `line ${i}`),
    b = [...a];
  b[5] = "early";
  b[1850] = "late";
  const nav = textNavigation(textModel(a.join("\n"), b.join("\n")));
  assert.equal(nav.leftTotal, 2000);
  assert.equal(nav.ranges.length, 2);
  assert.ok(nav.ranges[0].leftStart / nav.leftTotal < 0.01);
  assert.ok(nav.ranges[1].rightStart / nav.rightTotal > 0.9);
  const middle = selectionAt(nav.ranges, mapPosition(0.5, nav.mapTotal));
  assert.deepEqual(middle, { position: 1000, index: -1, next: 1 });
  assert.equal(adjacentChange(nav.ranges.length, middle, 1), 1);
  assert.equal(adjacentChange(nav.ranges.length, middle, -1), 0);
  assert.equal(mapPosition(-0.2, nav.mapTotal), 0);
  assert.equal(mapPosition(1.2, nav.mapTotal), 1999);
  assert.equal(adjacentChange(2, selectionAt(nav.ranges, 1999), 1), 0);
  assert.equal(adjacentChange(2, selectionAt(nav.ranges, 0), -1), 1);
});
test("Excel navigation uses original row numbers and per-sheet offsets after key matching", () => {
  const d = {
    sheets: [
      { name: "A", leftMaxRow: 2000, rightMaxRow: 3000 },
      { name: "B", leftMaxRow: 100, rightMaxRow: 100 },
    ],
  };
  const rows = [
    {
      sheet: "A",
      column: "B",
      leftRow: 1800,
      rightRow: 2900,
      status: "changed",
    },
    { sheet: "B", column: "C", leftRow: 50, rightRow: 70, status: "changed" },
  ];
  const all = excelNavigation(d, rows);
  assert.equal(all.leftTotal, 2100);
  assert.equal(all.ranges[1].rightStart, 3069);
  const one = excelNavigation(d, [rows[0]], "A");
  assert.equal(one.ranges[0].leftStart, 1799);
  assert.equal(one.rightTotal, 3000);
});

test("one text navigation axis uses aligned rows after insertions and distinguishes left-only/right-only blocks", () => {
  const nav = textNavigation(
    textModel(
      "start\nleft-only\nanchor\nold\nend",
      "start\nanchor\nnew\nextra\nend",
    ),
  );
  assert.equal(nav.mapTotal, 6);
  assert.ok(nav.ranges.some((r) => r.status === "removed"));
  assert.ok(nav.ranges.some((r) => r.status === "changed"));
  for (const range of nav.ranges) {
    assert.equal(range.mapStart, range.row);
    assert.equal(range.mapEnd, range.endRow);
  }
  const insertion = textNavigation(
    textModel("first\nlast", "first\nright-only\nlast"),
  );
  assert.equal(insertion.ranges[0].status, "added");
  assert.equal(insertion.ranges[0].mapStart, 1);
  assert.equal(insertion.ranges[0].mapEnd, 2);
  assert.equal(selectionAt(insertion.ranges, 1).index, 0);
  assert.equal(selectionAt(insertion.ranges, 2).index, -1);
  const block = textNavigation(textModel("a\nb\nc", "A\nB\nC"));
  assert.deepEqual(selectionAt(block.ranges, 1), {
    position: 1,
    index: 0,
    next: 0,
  });
});
test("one Excel axis preserves late one-sided cells and worksheet offsets with different side lengths", () => {
  const d = {
    sheets: [
      { name: "A", leftMaxRow: 2000, rightMaxRow: 3000 },
      { name: "B", leftMaxRow: 100, rightMaxRow: 50 },
    ],
  };
  const rows = [
    {
      sheet: "A",
      column: "A",
      leftRow: 1900,
      rightRow: null,
      status: "removed",
    },
    { sheet: "A", column: "B", leftRow: null, rightRow: 2900, status: "added" },
    { sheet: "B", column: "A", leftRow: 90, rightRow: 40, status: "changed" },
  ];
  const nav = excelNavigation(d, rows);
  assert.equal(nav.mapTotal, 3100);
  assert.deepEqual(
    nav.ranges.map((r) => r.mapStart),
    [1899, 2899, 3089],
  );
  assert.deepEqual(sheetPosition(nav, 2999), { name: "A", row: 3000 });
  assert.deepEqual(sheetPosition(nav, 3000), { name: "B", row: 1 });
  assert.deepEqual(selectionAt(nav.ranges, 3000), {
    position: 3000,
    index: -1,
    next: 2,
  });
  assert.equal(selectionAt(nav.ranges, 3089).index, 2);
});

test("read-only navigation positions equal lines and handles empty content", () => {
  const rows = Array.from({ length: 100 }, () => ({ status: "equal" }));
  const nav = readOnlyNavigation(rows, []);
  assert.equal(nav.empty, false);
  const target = selectionAt(nav.ranges, mapPosition(0.75, nav.mapTotal));
  assert.deepEqual(target, { position: 75, index: -1, next: 0 });
  assert.equal(adjacentChange(0, target, 1), -1);
  assert.equal(textNavigation(textModel("", "")).empty, true);
  assert.equal(readOnlyNavigation([], []).empty, true);
  assert.equal(excelNavigation({ sheets: [] }, []).empty, true);
});

test("Excel markers respect reordered keys and preserve same-row cell order", () => {
  const details = { sheets: [{ name: "S", leftMaxRow: 20, rightMaxRow: 20 }] };
  const cells = [
    [1, 17],
    [3, 3],
    [3, 3],
  ].map(([leftRow, rightRow], index) => ({
    sheet: "S",
    column: "ABC"[index],
    status: "changed",
    leftRow,
    rightRow,
  }));
  const { ranges } = excelNavigation(details, cells);
  assert.deepEqual(
    ranges.map((r) => r.index),
    [1, 2, 0],
  );
  const first = selectionAt(ranges, 2);
  assert.equal(first.index, 0);
  assert.equal(adjacentChange(3, first, 1), 1);
  assert.equal(adjacentChange(3, selectionAt(ranges, 10), -1), 1);
});
