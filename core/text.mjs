import { diffArrays } from "diff";
import { compilePattern, makeNormalizer } from "./rules.mjs";

export const MAX_DIFF_ROWS = 12000;
function textLines(rules) {
  const normalize = makeNormalizer(rules);
  const ignored = rules.ignoreLines.map((p) => compilePattern(p));
  return (text) => {
    if (!text) return [];
    // Keep the final empty line so adding/removing the final newline is visible.
    return text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((text, i) => ({ text, number: i + 1, key: normalize(text) }))
      .filter(
        (l) =>
          !ignored.some((p) => p.test(l.text)) &&
          !(rules.ignoreBlankLines && !l.key.trim()),
      );
  };
}

function* alignLines(a, b) {
  const chunks = diffArrays(
    a.map((l) => l.key),
    b.map((l) => l.key),
    { timeout: 2500 },
  );
  if (!chunks)
    throw new Error("文本差异过于复杂，比较超时；请拆分文件或增加忽略规则");
  let ai = 0,
    bi = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (!c.added && !c.removed) {
      for (let j = 0; j < c.count; j++) yield [a[ai++], b[bi++], "equal"];
    } else if (c.removed && chunks[i + 1]?.added) {
      const next = chunks[++i];
      for (let j = 0; j < Math.max(c.count, next.count); j++)
        yield [
          j < c.count ? a[ai++] : null,
          j < next.count ? b[bi++] : null,
          j < c.count && j < next.count
            ? "changed"
            : j < c.count
              ? "removed"
              : "added",
        ];
    } else if (c.removed) {
      for (let j = 0; j < c.count; j++) yield [a[ai++], null, "removed"];
    } else {
      for (let j = 0; j < c.count; j++) yield [null, b[bi++], "added"];
    }
  }
}

// Compile regular expressions once per comparison, not once per file.
export function textComparator(rules) {
  const lines = textLines(rules);
  return (texts) =>
    texts.length > 2
      ? compareTextVersions(texts, rules, lines)
      : compareText(texts[0] ?? "", texts[1] ?? "", rules, lines);
}

export function expandEqualText(item, compare) {
  if (item.details?.sameText === undefined) return item;
  const details = compare(
    Array(item.versions?.length ?? 2).fill(item.details.sameText),
  );
  return { ...item, details };
}

export function compareText(left, right, rules, lines = textLines(rules)) {
  const a = lines(left),
    b = left === right ? a : lines(right);
  const rows = [],
    changedRows = [],
    counts = { added: 0, removed: 0, changed: 0, equal: 0 };
  let totalRows = 0;
  for (const [l, r, status] of alignLines(a, b)) {
    counts[status]++;
    totalRows++;
    if (
      rows.length < MAX_DIFF_ROWS ||
      (status !== "equal" && changedRows.length < MAX_DIFF_ROWS)
    ) {
      const row = {
        status,
        left: l?.text ?? null,
        right: r?.text ?? null,
        leftLine: l?.number ?? null,
        rightLine: r?.number ?? null,
      };
      if (rows.length < MAX_DIFF_ROWS) rows.push(row);
      if (status !== "equal" && changedRows.length < MAX_DIFF_ROWS)
        changedRows.push(row);
    }
  }
  const contextOmitted = totalRows > MAX_DIFF_ROWS && changedRows.length > 0;
  const retained = contextOmitted ? changedRows : rows;
  return {
    kind: "text",
    equal: !counts.added && !counts.removed && !counts.changed,
    rows: retained,
    counts,
    totalRows,
    truncated: totalRows > retained.length,
    contextOmitted,
    leftLines: a.length,
    rightLines: b.length,
  };
}

function alignInsertions(rows, lines, version, width) {
  if (!lines.length) return rows;
  const existing = rows.map((values) => ({
    key: values.find(Boolean).key,
    values,
  }));
  return Array.from(alignLines(existing, lines), ([row, line]) => {
    const values = row?.values ?? Array(width).fill(null);
    values[version] = line;
    return values;
  });
}

export function compareTextVersions(texts, rules, split = textLines(rules)) {
  const lines = texts.map(split),
    width = lines.length,
    anchor = texts.findIndex((text) => text !== null),
    base = lines[anchor];
  // Anchor each version to the first available file. Align insertions to one
  // another within the same gap so a line added by several versions shares a row.
  const pairs = lines.map((side, i) =>
    i === anchor || texts[i] === null ? null : alignLines(base, side),
  );
  const next = pairs.map((pair) => pair?.next().value);
  const rows = [],
    changedRows = [];
  let totalRows = 0,
    differences = 0;
  const record = (values) => {
    const key = values[0]?.key;
    const status = values.every((value) => value?.key === key)
      ? "equal"
      : values.some((value) => !value)
        ? "missing"
        : "changed";
    if (status !== "equal") differences++;
    totalRows++;
    if (
      rows.length >= MAX_DIFF_ROWS &&
      (status === "equal" || changedRows.length >= MAX_DIFF_ROWS)
    )
      return;
    const row = {
      status,
      values: values.map((value) =>
        value ? { line: value.number, text: value.text } : null,
      ),
    };
    if (rows.length < MAX_DIFF_ROWS) rows.push(row);
    if (status !== "equal" && changedRows.length < MAX_DIFF_ROWS)
      changedRows.push(row);
  };
  for (let i = 0; i <= base.length; i++) {
    let insertions = [];
    const row = Array(width).fill(null);
    row[anchor] = base[i];
    for (let side = 0; side < width; side++) {
      const added = [];
      while (next[side] && !next[side][0]) {
        added.push(next[side][1]);
        next[side] = pairs[side].next().value;
      }
      insertions = alignInsertions(insertions, added, side, width);
      if (next[side]) {
        row[side] = next[side][1];
        next[side] = pairs[side].next().value;
      }
    }
    for (const insertion of insertions) record(insertion);
    if (i < base.length) record(row);
  }
  const contextOmitted = totalRows > MAX_DIFF_ROWS && changedRows.length > 0;
  const retained = contextOmitted ? changedRows : rows;
  return {
    kind: "text",
    equal: differences === 0,
    differences,
    rows: retained,
    lineCounts: lines.map((side) => side.length),
    totalRows,
    truncated: totalRows > retained.length,
    contextOmitted,
  };
}
