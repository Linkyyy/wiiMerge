export function textNavigation(model) {
  return {
    mapTotal: Math.max(1, model.rows.length),
    empty: !model.rows.length,
    mapLabel: "对齐行",
    leftTotal: Math.max(1, model.leftLines || 0),
    rightTotal: Math.max(1, model.rightLines || 0),
    ranges: model.hunks.map((h, index) => ({
      ...h,
      index,
      mapStart: h.row,
      mapEnd: h.endRow,
      status:
        h.leftEnd === h.leftStart
          ? "added"
          : h.rightEnd === h.rightStart
            ? "removed"
            : "changed",
      label: `差分 ${index + 1} · 左 ${h.leftStart + 1} / 右 ${h.rightStart + 1}`,
    })),
  };
}
export function excelNavigation(details, rows, selectedSheet = "all") {
  const offsets = new Map();
  let leftTotal = 0,
    rightTotal = 0,
    mapTotal = 0;
  for (const sheet of details.sheets) {
    if (selectedSheet !== "all" && sheet.name !== selectedSheet) continue;
    offsets.set(sheet.name, {
      left: leftTotal,
      right: rightTotal,
      map: mapTotal,
    });
    leftTotal += Math.max(1, sheet.leftMaxRow ?? sheet.leftRows);
    rightTotal += Math.max(1, sheet.rightMaxRow ?? sheet.rightRows);
    mapTotal += Math.max(
      1,
      sheet.leftMaxRow ?? sheet.leftRows,
      sheet.rightMaxRow ?? sheet.rightRows,
    );
  }
  return {
    mapTotal: Math.max(1, mapTotal),
    mapLabel: "行位置",
    empty: !mapTotal,
    sheets: Array.from(offsets, ([name, { map }]) => ({ name, start: map })),
    leftTotal: Math.max(1, leftTotal),
    rightTotal: Math.max(1, rightTotal),
    ranges: rows
      .map((c, index) => {
        const offset = offsets.get(c.sheet) || { left: 0, right: 0, map: 0 };
        const leftStart = offset.left + Math.max(0, (c.leftRow || 1) - 1),
          rightStart = offset.right + Math.max(0, (c.rightRow || 1) - 1);
        const mapStart =
          offset.map + Math.max(1, c.leftRow || 0, c.rightRow || 0) - 1;
        return {
          index,
          mapStart,
          mapEnd: mapStart + 1,
          status: c.status,
          leftStart,
          leftEnd: leftStart + (c.leftRow ? 1 : 0),
          rightStart,
          rightEnd: rightStart + (c.rightRow ? 1 : 0),
          label: `${c.sheet} · ${c.column}${c.leftRow || c.rightRow} · ${c.left} → ${c.right}`,
        };
      })
      .sort((a, b) => a.mapStart - b.mapStart),
  };
}

// A click selects a position, even in the space between change markers.
export function mapPosition(fraction, total) {
  return Math.max(0, Math.min(total - 1, Math.floor(fraction * total)));
}

// Ranges are ordered by their aligned start. Excel cells on the same row
// keep their input order so F7 can visit each of them separately.
export function selectionAt(ranges, position) {
  let low = 0,
    high = ranges.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (ranges[mid].mapEnd <= position) low = mid + 1;
    else high = mid;
  }
  return {
    position,
    index: ranges[low]?.mapStart <= position ? low : -1,
    next: low,
  };
}

export function adjacentChange(count, { index, next = 0 }, direction) {
  if (!count) return -1;
  const target =
    index >= 0 ? index + direction : next + (direction < 0 ? -1 : 0);
  return (target + count) % count;
}

export function sheetPosition(navigation, position) {
  const sheet = navigation.sheets.findLast((s) => s.start <= position);
  return sheet && { name: sheet.name, row: position - sheet.start + 1 };
}

// Retained text can be filtered or truncated. Position marks by visible row
// but label them with the original (or decompiled) source line numbers.
export function readOnlyNavigation(rows, changes) {
  const total = Math.max(1, rows.length);
  return {
    mapTotal: total,
    empty: !rows.length,
    mapLabel: "对齐行",
    leftTotal: total,
    rightTotal: total,
    ranges: changes.map((row, index) => {
      const { status, leftLine, rightLine } = rows[row];
      return {
        index,
        status,
        mapStart: row,
        mapEnd: row + 1,
        label: `差分 ${index + 1} · 左 ${leftLine ?? "—"} / 右 ${rightLine ?? "—"}`,
      };
    }),
  };
}
