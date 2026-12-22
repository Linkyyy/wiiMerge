// Only the document workbook is used; the package root also loads streaming
// writers/readers and their archive dependencies. Keep the locked module path.
import Workbook from "exceljs/lib/doc/workbook.js";
import { readArchive } from "./archive.mjs";
import { makeNormalizer, columnNumber, columnName } from "./rules.mjs";
import { readLegacyWorkbook } from "./legacy-excel.mjs";

const MAX_CHANGES = 12000;

function displayValue(value, formulas) {
  if (value === undefined || value === null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return String(value);
  if ("formula" in value || "sharedFormula" in value)
    return formulas
      ? `=${value.formula ?? value.sharedFormula}`
      : displayValue(value.result, false);
  if ("richText" in value) return value.richText.map((t) => t.text).join("");
  if ("hyperlink" in value) return String(value.text ?? value.hyperlink);
  if ("error" in value) return value.error;
  return String(value.text ?? "");
}

async function readWorkbook(buffer, rules) {
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b)
    return readLegacyWorkbook(buffer, rules);
  // Validate package paths, encryption and declared sizes before parsing XML.
  await readArchive(buffer, { collect: false, rejectDuplicates: true });
  const workbook = new Workbook();
  await workbook.xlsx.load(buffer);
  const sheets = new Map();
  for (const sheet of workbook.worksheets) {
    const rows = new Map();
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells = new Map();
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        const value = displayValue(cell.value, rules.excelFormulas);
        if (value !== "") cells.set(col, value);
      });
      if (cells.size) rows.set(row.number, { number: row.number, cells });
    });
    sheets.set(sheet.name, rows);
  }
  return sheets;
}

// At most four versions. Share validated read-only maps for identical inputs
// within this comparison only, since parsing depends on the formula rules.
async function readWorkbooks(buffers, rules) {
  const books = [];
  for (const buffer of buffers) {
    if (!buffer) {
      books.push(new Map());
      continue;
    }
    const first = buffers.findIndex(
      (other) =>
        other === buffer ||
        (other?.length === buffer.length && buffer.equals(other)),
    );
    books.push(books[first] ?? (await readWorkbook(buffer, rules)));
  }
  return books;
}

function rowExtent(rows) {
  let last = 0;
  for (const row of rows?.keys() || []) last = Math.max(last, row);
  return last;
}

function workbookRowMatcher(rules, normalize) {
  const keys = rules.excelKeyColumns
    ? rules.excelKeyColumns.split(",").map(columnNumber)
    : [];
  function indexRows(rows, sheet) {
    const result = new Map();
    for (const row of rows?.values() ?? []) {
      let key = String(row.number);
      if (keys.length && row.number !== 1) {
        const values = keys.map((c) => normalize(row.cells.get(c) ?? ""));
        if (values.some((v) => !v))
          throw new Error(
            `工作表「${sheet}」第 ${row.number} 行主键为空，请补全主键或取消主键匹配`,
          );
        key = JSON.stringify(values);
      } else if (keys.length) key = "__header__";
      if (result.has(key))
        throw new Error(
          `工作表「${sheet}」第 ${row.number} 行主键重复，无法唯一匹配`,
        );
      result.set(key, row);
    }
    return result;
  }
  return (versions, sheet) => {
    // Validate keys once per distinct sheet even when all versions match.
    const indexes = new Map();
    return versions.map((rows) => {
      if (!indexes.has(rows)) indexes.set(rows, indexRows(rows, sheet));
      return indexes.get(rows);
    });
  };
}

// All shared rows were already validated by the matcher. Only build the
// union when there is more than one distinct index to compare.
function keysToCompare(indexes) {
  const distinct = new Set(indexes);
  const keys = new Set();
  if (distinct.size > 1)
    for (const index of distinct) for (const key of index.keys()) keys.add(key);
  return keys;
}

export async function compareExcel(leftBuffer, rightBuffer, rules) {
  const [left, right] = await readWorkbooks([leftBuffer, rightBuffer], rules);
  const normalize = makeNormalizer(rules),
    align = workbookRowMatcher(rules, normalize),
    keyed = !!rules.excelKeyColumns,
    changes = [],
    sheets = [];
  const counts = { added: 0, removed: 0, changed: 0, equal: 0 };
  let totalChanges = 0;
  for (const name of new Set([...left.keys(), ...right.keys()])) {
    const [a, b] = align([left.get(name), right.get(name)], name);
    const sheetCounts = { added: 0, removed: 0, changed: 0, equal: 0 };
    if (a === b) {
      for (const row of a.values()) sheetCounts.equal += row.cells.size;
      counts.equal += sheetCounts.equal;
    }
    for (const key of keysToCompare([a, b])) {
      const l = a.get(key),
        r = b.get(key);
      for (const col of new Set([
        ...(l?.cells.keys() ?? []),
        ...(r?.cells.keys() ?? []),
      ])) {
        const lv = l?.cells.get(col) ?? "",
          rv = r?.cells.get(col) ?? "";
        const status =
          normalize(lv) === normalize(rv)
            ? "equal"
            : !l || (!lv && rv)
              ? "added"
              : !r || (lv && !rv)
                ? "removed"
                : "changed";
        counts[status]++;
        sheetCounts[status]++;
        if (status !== "equal") {
          totalChanges++;
          if (changes.length < MAX_CHANGES)
            changes.push({
              sheet: name,
              key: keyed && key !== "__header__" ? key : "",
              column: columnName(col),
              leftRow: l?.number ?? null,
              rightRow: r?.number ?? null,
              left: lv,
              right: rv,
              status,
            });
        }
      }
    }
    const status = !left.has(name)
      ? "added"
      : !right.has(name)
        ? "removed"
        : Object.entries(sheetCounts).some(([s, n]) => s !== "equal" && n)
          ? "changed"
          : "equal";
    sheets.push({
      name,
      status,
      leftRows: left.get(name)?.size ?? 0,
      rightRows: right.get(name)?.size ?? 0,
      leftMaxRow: rowExtent(left.get(name)),
      rightMaxRow: rowExtent(right.get(name)),
      counts: sheetCounts,
    });
  }
  return {
    kind: "excel",
    equal: totalChanges === 0 && sheets.every((s) => s.status === "equal"),
    sheets,
    changes,
    counts,
    totalChanges,
    truncated: totalChanges > changes.length,
    keyed,
  };
}

export async function compareExcelVersions(buffers, rules) {
  const workbooks = await readWorkbooks(buffers, rules);
  const normalize = makeNormalizer(rules),
    align = workbookRowMatcher(rules, normalize),
    keyed = !!rules.excelKeyColumns,
    changes = [],
    sheets = [];
  let totalChanges = 0;
  for (const name of new Set(workbooks.flatMap((book) => [...book.keys()]))) {
    const rows = workbooks.map((book) => book.get(name));
    const aligned = align(rows, name);
    const start = totalChanges;
    for (const key of keysToCompare(aligned)) {
      const matched = aligned.map((version) => version.get(key));
      const columns = new Set(
        matched.flatMap((row) => [...(row?.cells.keys() ?? [])]),
      );
      for (const col of columns) {
        const values = matched.map((row) => row?.cells.get(col) ?? "");
        const first = normalize(values[0]);
        if (values.slice(1).every((value) => normalize(value) === first))
          continue;
        totalChanges++;
        if (changes.length < MAX_CHANGES)
          changes.push({
            sheet: name,
            key: keyed && key !== "__header__" ? key : "",
            column: columnName(col),
            values: matched.map((row, i) =>
              row ? { row: row.number, value: values[i] } : null,
            ),
            status: "changed",
          });
      }
    }
    sheets.push({
      name,
      status: rows.some((version) => !version)
        ? "missing"
        : totalChanges > start
          ? "changed"
          : "equal",
      rowCounts: rows.map((version) => version?.size ?? null),
    });
  }
  return {
    kind: "excel",
    equal: sheets.every((sheet) => sheet.status === "equal"),
    sheets,
    changes,
    totalChanges,
    truncated: totalChanges > changes.length,
    keyed,
  };
}
