import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Workbook from "exceljs/lib/doc/workbook.js";
import { compare } from "../core/compare.mjs";
import { excelReport, htmlReport } from "../core/export.mjs";
import { Workspace } from "../core/workspace.mjs";
import { temporary, zip } from "./helpers.mjs";
import { priceClass } from "./fixtures/price-class.mjs";

test("Class comparisons use Java source, keep original bytes for adoption, and export source lines", async (t) => {
  const root = await temporary(t);
  const left = path.join(root, "before.CLASS");
  const right = path.join(root, "after.class");
  await fs.writeFile(left, priceClass());
  await fs.writeFile(right, priceClass(2));
  const request = {
    mode: "files",
    left,
    right,
    rules: { encoding: "gb18030" },
  };
  const report = await compare(request);
  const [item] = report.items;
  assert.equal(item.type, "class");
  assert.equal(item.status, "changed");
  assert.match(item.details.note, /Vineflower/);
  const [line] = item.details.rows.filter((r) => r.status === "changed");
  assert.match(line.left, /return var1 \* 1;/);
  assert.match(line.right, /return var1 \* 2;/);
  assert.equal(line.leftLine, 5);
  const html = htmlReport(report);
  assert.match(html, /Java 反编译/);
  assert.ok(html.includes(line.right));
  const wb = new Workbook();
  await wb.xlsx.load(await excelReport(report));
  assert.match(
    wb.getWorksheet("文本差异").getCell("B2").text,
    /Vineflower.*逆コンパイル/,
  );
  assert.equal(wb.getWorksheet("文本差异").getCell("F3").value, line.right);
  assert.equal(wb.getWorksheet("文件清单").getCell("D2").value, "Java 反编译");
  const ws = new Workspace((job) => compare(job.request), root);
  ws.add(report, request);
  await assert.rejects(ws.open(report.id, item.key), /不支持文本合并/);
  const saved = await ws.adoptFile(report.id, item.key, "left");
  assert.deepEqual(await fs.readFile(right), priceClass());
  assert.deepEqual(await fs.readFile(saved.backup), priceClass(2));
});

test("nested JARs decompile across four folders, even when a version is missing", async (t) => {
  const root = await temporary(t);
  const paths = [];
  for (const [index, n] of [null, 1, 2, 1].entries()) {
    const dir = path.join(root, String(index));
    paths.push(dir);
    await fs.mkdir(dir);
    if (n)
      await fs.writeFile(
        path.join(dir, "app.war"),
        await zip({
          "lib/common.jar": await zip({ "example/Price.class": priceClass(n) }),
        }),
      );
  }
  const result = await compare({ mode: "folders", paths });
  const [item] = result.items;
  assert.equal(item.path, "app.war!/lib/common.jar!/example/Price.class");
  assert.equal(item.status, "missing");
  assert.equal(item.type, "class");
  assert.deepEqual(
    item.details.rows[4].values.map((v) => v?.text.trim() ?? null),
    [null, "return var1 * 1;", "return var1 * 2;", "return var1 * 1;"],
  );
  assert.equal(item.details.differences, item.details.totalRows);
  assert.match(htmlReport(result), /return var1 \* 2;/);
});

test("Class comparison respects text normalization, supports Java source, and can opt into byte comparison", async (t) => {
  const root = await temporary(t);
  const left = path.join(root, "Price.class");
  const right = path.join(root, "New.class");
  await fs.writeFile(left, priceClass());
  await fs.writeFile(right, priceClass(2));
  const input = { mode: "files", left, right };
  const [equal] = (
    await compare({ ...input, rules: { ignoreLines: ["return"] } })
  ).items;
  assert.equal(equal.status, "equal");
  assert.match(equal.details.note, /原始字节不同/);
  const [raw] = (await compare({ ...input, rules: { decompileClass: false } }))
    .items;
  assert.equal(raw.type, "binary");
  assert.equal(raw.status, "changed");
  assert.equal(raw.details.leftHash, equal.leftFingerprint);
  const source = path.join(root, "Price.java");
  await fs.writeFile(source, "public class Price {}");
  const request = { ...input, right: source };
  const report = await compare(request);
  assert.equal(report.items[0].type, "class");
  const ws = new Workspace(null, root);
  ws.add(report, request);
  await assert.rejects(ws.adoptFile(report.id, "file", "right"), /Class/);
});

test("malformed or oversized classes fall back to hashes without affecting other items", async (t) => {
  const root = await temporary(t);
  const paths = [];
  for (const n of [1, 2]) {
    const file = path.join(root, n + ".jar");
    paths.push(file);
    await fs.writeFile(
      file,
      await zip({
        "a.class": "invalid" + n,
        "b.class": priceClass(n).subarray(0, 48),
        "c.class": Buffer.alloc(4 * 1024 * 1024 + 1, n),
        "d.class": priceClass(n),
        ...(n === 1 ? { "only.class": priceClass() } : {}),
      }),
    );
  }
  const { items } = await compare({ mode: "files", paths });
  for (const item of items.slice(0, 3)) {
    assert.equal(item.details.kind, "binary");
    assert.match(item.details.note, /反编译.*SHA-256/);
    assert.match(item.details.leftHash, /^[a-f0-9]{64}$/);
  }
  assert.equal(items[3].type, "class");
  assert.equal(items[3].status, "changed");
  assert.equal(items[4].status, "removed");
  assert.ok(items[4].details.rows.every((r) => r.status === "removed"));
});
