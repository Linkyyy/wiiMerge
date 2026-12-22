import { test } from "node:test";
import assert from "node:assert/strict";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compareExcel, compareExcelVersions } from "../core/excel.mjs";
import { validateRules } from "../core/rules.mjs";
import { workbook, zip } from "./helpers.mjs";

test("each distinct workbook is parsed once per comparison with the selected formula rules", async (t) => {
  const a = await workbook({ Data: [[{ formula: "1+1", result: 2 }]] });
  const b = await workbook({ Data: [[{ formula: "2+0", result: 2 }]] });
  const load = t.mock.method(
    Object.getPrototypeOf(new Workbook().xlsx),
    "load",
  );
  const pair = await compareExcel(a, Buffer.from(a), validateRules());
  assert.equal(load.mock.callCount(), 1);
  assert.equal(pair.counts.equal, 1);
  const versions = [a, b, Buffer.from(a), b];
  const formulas = await compareExcelVersions(
    versions,
    validateRules({ excelFormulas: true }),
  );
  assert.equal(load.mock.callCount(), 3);
  assert.deepEqual(
    formulas.changes[0].values.map((cell) => cell.value),
    ["=1+1", "=2+0", "=1+1", "=2+0"],
  );
  const values = await compareExcelVersions(
    versions,
    validateRules({ excelFormulas: false }),
  );
  assert.equal(load.mock.callCount(), 5);
  assert.equal(values.equal, true);
});

test("identical inputs still reject invalid workbooks, duplicate XML paths and duplicate row keys", async () => {
  const bad = Buffer.from("not a workbook");
  const duplicate = await zip([
    ["xl/workbook.xml", "one"],
    ["xl/workbook.xml", "two"],
  ]);
  const rows = await workbook({ Data: [["ID"], ["a"], ["A"]] });
  const rules = validateRules({ excelKeyColumns: "A", ignoreCase: true });
  for (const [buffer, error] of [
    [bad, /XLS/],
    [duplicate, /重复/],
    [rows, /主键重复/],
  ]) {
    await assert.rejects(compareExcel(buffer, buffer, rules), error);
    await assert.rejects(
      compareExcelVersions([buffer, Buffer.from(buffer), null], rules),
      error,
    );
  }
});
