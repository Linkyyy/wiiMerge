import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { chromium, expect } from "@playwright/test";
import ExcelJS from "exceljs";
import { priceClass } from "../tests/fixtures/price-class.mjs";
import { zip } from "../tests/helpers.mjs";
if (process.platform === "win32") {
  await import("./smoke-webview2.mjs");
  process.exit(0);
}
const root = path.resolve(import.meta.dirname, ".."),
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "wiimerge-native-v2-")),
  token = randomBytes(32).toString("hex");
const left = path.join(tmp, "before"),
  right = path.join(tmp, "after");
await fs.mkdir(left);
await fs.mkdir(right);
await fs.writeFile(
  path.join(left, "app.war"),
  await zip([
    ["lib/app.jar", await zip({ "app.txt": "stable" })],
    ["lib/app.jar", await zip({ "app.txt": "before" })],
  ]),
);
await fs.writeFile(
  path.join(right, "app.war"),
  await zip([
    ["lib/app.jar", await zip({ "app.txt": "stable" })],
    ["lib/app.jar", await zip({ "app.txt": "after" })],
  ]),
);
const sql = "B1A7022Action.sql";
for (const [i, dir] of [left, right].entries())
  await fs.writeFile(
    path.join(dir, sql),
    `select ${i + 1} as amount;\n` +
      "-- 一致行\n".repeat(60) +
      `select ${i + 1} as price;`,
  );
let child,
  browser,
  ready,
  context,
  selected = [],
  exportPath = path.join(tmp, "report.html");
const windows = [];
async function exportHtml(
  page,
  { split = false, single = false, context = false, excludeEqual = false } = {},
) {
  await page.getByRole("button", { name: "导出报告", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "导出设置" });
  const choice = (name) => dialog.getByRole("radio", { name, exact: true });
  await choice("HTML").check();
  if (single) await choice("当前文件").check();
  if (split) await choice("每个文件一个网页").check();
  if (context) await choice("包含一致行").check();
  if (excludeEqual)
    await dialog.getByRole("checkbox", { name: "仅差异文件" }).check();
  if (split)
    await dialog.screenshot({
      path: path.join(root, "artifacts/export-settings.png"),
    });
  await dialog.getByRole("button", { name: "确认导出" }).click();
  await expect(dialog).toHaveCount(0);
}
async function dropPaths(page, paths) {
  selected = paths;
  await page.evaluate(
    (names) => {
      const transfer = new DataTransfer();
      for (const name of names) transfer.items.add(new File([""], name));
      document.querySelector(".app-shell").dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      );
    },
    paths.map((filename) => path.basename(filename)),
  );
}
async function post(route, value) {
  const r = await fetch(ready.origin + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-WiiMerge-Native": token },
    body: JSON.stringify(value),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
try {
  child = spawn(
    process.execPath,
    [path.join(root, ".native-build/app/server.cjs")],
    {
      env: {
        ...process.env,
        WIIMERGE_NATIVE_TOKEN: token,
        WIIMERGE_DATA_DIR: path.join(tmp, "profile"),
      },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const lines = createInterface({ input: child.stdout });
  ready = await new Promise((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error("Service startup timeout")),
      10000,
    );
    lines.once("line", (line) => {
      clearTimeout(t);
      resolve(JSON.parse(line));
    });
  });
  browser = await chromium.launch({
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  context = await browser.newContext();
  let language = "ja";
  await context.exposeFunction("nativeTestRPC", async (req) => {
    const a = req.args;
    if (req.method === "loadLanguage") return language;
    if (req.method === "saveLanguage") {
      language = a.language;
      return true;
    }
    if (req.method === "windowAction" || req.method === "setDirty") return true;
    if (req.method === "choosePath")
      return (await post("/native/authorize", { path: selected.shift() })).path;
    if (req.method === "droppedPaths") {
      const paths = selected.splice(0);
      return Promise.all(
        paths.map((p) => post("/native/authorize", { path: p })),
      );
    }
    if (req.method === "openDiff") {
      const page = await context.newPage();
      windows.push(page);
      await page.goto(
        ready.launchURL +
          "?" +
          new URLSearchParams({
            view: "diff",
            report: a.reportId,
            ...(a.itemKey ? { item: a.itemKey } : {}),
            ...(a.folderKey ? { folder: a.folderKey } : {}),
          }),
      );
      return true;
    }
    if (req.method === "readDetail") return post("/native/read-detail", a);
    if (req.method === "exportReport")
      return post("/native/export-report", {
        id: a.id,
        format: a.format,
        scope: a.scope,
        layout: a.layout,
        excludeEqual: a.excludeEqual,
        includeEqualSheets: a.includeEqualSheets,
        changesOnly: a.changesOnly,
        language: a.language,
        reviewColumns: a.reviewColumns,
        summaryRow: a.summaryRow,
        itemKey: a.itemKey,
        path: exportPath,
      });
    if (req.method === "saveDocument")
      return post("/native/save-document", {
        id: a.id,
        side: a.side,
        ...(a.saveAs ? { path: exportPath } : {}),
      });
    if (req.method === "adoptFile") return post("/native/adopt-file", a);
    throw new Error("Unsupported test method " + req.method);
  });
  await context.addInitScript(() => {
    const listeners = new Set();
    const send = (req) =>
      window
        .nativeTestRPC(req)
        .then((result) => {
          for (const fn of listeners) fn({ data: { id: req.id, result } });
        })
        .catch((error) => {
          for (const fn of listeners)
            fn({ data: { id: req.id, error: error.message } });
        });
    window.chrome.webview = {
      postMessage: send,
      postMessageWithAdditionalObjects: send,
      addEventListener: (_, fn) => listeners.add(fn),
      removeEventListener: (_, fn) => listeners.delete(fn),
    };
  });
  const page = await context.newPage();
  await page.goto(ready.launchURL);
  await page.locator(".mode-tabs").waitFor();
  await expect(
    page.getByRole("button", { name: "比較を開始", exact: true }),
  ).toBeVisible();
  await page
    .locator('select[aria-label="Language / 言語 / 语言"]')
    .selectOption("zh");
  await expect.poll(() => language).toBe("zh");
  await dropPaths(page, [left, right]);
  await expect(page.getByRole("tab", { name: "文件夹比较" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("textbox", { name: "左侧路径" })).toHaveValue(
    left,
  );
  await expect(page.getByRole("textbox", { name: "右侧路径" })).toHaveValue(
    right,
  );
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await page.locator(".comparison-overview").waitFor();
  await page.getByRole("button", { name: "打开独立差分窗口" }).click();
  await expect.poll(() => windows.length).toBe(1);
  const diff = windows[0];
  await diff
    .locator(".overview-table tbody tr")
    .filter({ hasText: "app.war" })
    .dblclick();
  await expect(diff.locator(".document-tabs>div")).toHaveCount(2);
  await diff
    .getByRole("textbox", { name: "搜索文件", exact: true })
    .fill("app.txt");
  await diff
    .locator('.overview-table tbody tr[data-object-type="text"]')
    .filter({ hasText: "同名#2" })
    .dblclick();
  await diff.locator(".merge-table").waitFor();
  await expect(diff.locator(".merge-table")).toContainText("before");
  await expect(diff.locator(".merge-table")).toContainText("after");
  await diff.getByRole("button", { name: "使用左边", exact: true }).click();
  await expect(diff.locator(".editor-equal")).toBeVisible();
  await exportHtml(diff, { context: true });
  await expect(diff.getByRole("status")).toContainText("已导出");
  const html = await fs.readFile(exportPath, "utf8");
  if (
    !html.includes("差分一览") ||
    !html.includes("未保存") ||
    !html.includes("app.txt")
  )
    throw new Error("Draft export incomplete");
  await fs.mkdir(path.join(root, "artifacts"), { recursive: true });
  await diff.screenshot({
    path: path.join(root, "artifacts/native-tabs-merge.png"),
  });
  // Simulate the browser losing the loopback response after the service has
  // already opened the SQL. The fallback must reuse the existing document.
  await diff.getByRole("tab", { name: "差分一览", exact: true }).click();
  let interruptedDocument;
  await diff.route("**/api/open-document", async (route) => {
    const response = await route.fetch();
    interruptedDocument ??= (await response.json()).id;
    await route.abort("connectionreset");
  });
  await diff.locator(`[data-object-path="${sql}"]`).dblclick();
  await expect(diff.locator(".merge-table")).toContainText(
    "select 2 as amount;",
  );
  expect(interruptedDocument).toBeTruthy();
  const recovered = await diff.evaluate(async (sql) => {
    const api = window.wiiMerge;
    const id = new URLSearchParams(location.search).get("report");
    const report = await api.getReport(id);
    return (
      await api.openDocument(id, report.items.find((i) => i.path === sql).key)
    ).id;
  }, sql);
  expect(recovered).toBe(interruptedDocument);
  await diff.unroute("**/api/open-document");
  exportPath = path.join(tmp, "结果 #1 & 20% + SQL.html");
  await exportHtml(diff, { split: true, excludeEqual: true, context: true });
  await expect(diff.getByRole("status")).toContainText(
    path.basename(exportPath),
  );
  // Serve only the generated HTML through an isolated test route. No app
  // bridge or network server is needed, including on hosts blocking file: URLs.
  const reportPage = await browser.newPage();
  const pages = new Map([[path.basename(exportPath), exportPath]]);
  for (const [, link] of (await fs.readFile(exportPath, "utf8")).matchAll(
    /href="([^"]+\/file-\d+\.html)"/g,
  )) {
    const name = decodeURIComponent(link);
    if (!/^[^/\\]+\/file-\d+\.html$/.test(name))
      throw new Error("Unexpected HTML detail path");
    pages.set(name, path.join(tmp, name));
  }
  // Both the skipped JAR and the edited, now-equal draft were excluded.
  expect(pages.size).toBe(2);
  await reportPage.route("http://127.0.0.1/**", (route) => {
    const name = decodeURIComponent(
      new URL(route.request().url()).pathname.slice(1),
    );
    const filename = pages.get(name);
    return filename
      ? route.fulfill({
          path: filename,
          contentType: "text/html; charset=utf-8",
        })
      : route.abort();
  });
  await reportPage.goto(
    "http://127.0.0.1/" + encodeURIComponent(path.basename(exportPath)),
  );
  await reportPage.getByRole("link", { name: sql, exact: true }).click();
  await expect(reportPage.locator(".detail")).toContainText(
    "select 2 as amount;",
  );
  // Exercise the exported document itself with its CSP and without the
  // application. Both unchanged positions and individual changes are reachable.
  const nav = reportPage.locator(".map");
  await expect(nav).toHaveAttribute("aria-valuemax", "62");
  await nav.click();
  await expect(reportPage.locator("tr.selected")).toContainText("一致行");
  await nav.press("F7");
  await expect(nav).toHaveAttribute("aria-valuenow", "62");
  await nav.press("Shift+F7");
  await expect(nav).toHaveAttribute("aria-valuenow", "1");
  await reportPage.getByRole("link", { name: "返回一览" }).click();
  await expect(reportPage.locator("#files tr:target")).toContainText(sql);
  await reportPage.close();
  exportPath = path.join(tmp, "draft-with-equal.xlsx");
  await diff
    .getByRole("button", { name: "导出 Excel 报告", exact: true })
    .click();
  const sheetsDialog = diff.getByRole("dialog", { name: "导出设置" });
  await sheetsDialog.getByRole("radio", { name: "每个文件一个工作表" }).check();
  await sheetsDialog
    .getByRole("checkbox", { name: "一致文件也单独建表" })
    .check();
  await sheetsDialog.getByRole("radio", { name: "包含一致行" }).check();
  await sheetsDialog.getByRole("checkbox", { name: "添加确认列" }).check();
  await sheetsDialog.screenshot({
    path: path.join(root, "artifacts/excel-sheet-options.png"),
  });
  await sheetsDialog.getByRole("button", { name: "确认导出" }).click();
  await expect(diff.getByRole("status")).toContainText("draft-with-equal.xlsx");
  const draftBook = new ExcelJS.Workbook();
  await draftBook.xlsx.readFile(exportPath);
  expect(draftBook.worksheets.filter((s) => /^\d+ /.test(s.name))).toHaveLength(
    3,
  );
  const draft = draftBook.worksheets.find((s) => s.name.endsWith("app.txt"));
  expect(draft.getCell("C2").text).toBe(draft.getCell("E2").text);
  expect(draft.getCell("C2").text).toMatch(/^(before|after)$/);
  const third = path.join(tmp, "third");
  const fourth = path.join(tmp, "fourth");
  await fs.mkdir(third);
  await fs.mkdir(fourth);
  await fs.writeFile(path.join(third, "extra.txt"), "third-only-value");
  await fs.writeFile(path.join(fourth, "extra.txt"), "fourth-only-value");
  for (const [i, dir] of [left, right, third, fourth].entries())
    await fs.writeFile(path.join(dir, "Price.class"), priceClass(i + 1));
  await dropPaths(page, [left, right, third, fourth]);
  await expect(page.getByRole("combobox", { name: "比较数量" })).toHaveValue(
    "4",
  );
  await expect(page.getByRole("textbox", { name: "版本 D 路径" })).toHaveValue(
    fourth,
  );
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  const extra = page.locator('[data-object-path="extra.txt"]');
  await expect(extra).toContainText("部分版本缺失");
  await expect(extra.locator(".version-presence")).toHaveText([
    "—",
    "—",
    "✓",
    "✓",
  ]);
  await extra.dblclick();
  await expect.poll(() => windows.length).toBe(2);
  const multi = windows[1].getByRole("table", { name: "多路差分明细" });
  await expect(multi.getByRole("columnheader")).toHaveCount(4);
  await expect(multi).toContainText("third-only-value");
  await expect(multi).toContainText("fourth-only-value");
  await page.locator('[data-object-path="Price.class"]').dblclick();
  await expect.poll(() => windows.length).toBe(3);
  const classes = windows[2];
  await expect(classes.locator(".decompile-note")).toContainText("反编译生成");
  await page
    .locator('select[aria-label="Language / 言語 / 语言"]')
    .selectOption("ja");
  await expect(classes.locator(".decompile-note")).toContainText(
    "逆コンパイル",
  );
  await classes
    .locator('select[aria-label="Language / 言語 / 语言"]')
    .selectOption("zh");
  await expect(classes.locator(".decompile-note")).toContainText("反编译生成");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(classes.locator("tr.is-difference")).toContainText(
    "return var1 * 4;",
  );
  exportPath = path.join(tmp, "class-only.html");
  await exportHtml(classes, { single: true });
  await expect(classes.getByRole("status")).toContainText("class-only.html");
  const java = await fs.readFile(exportPath, "utf8");
  expect(java).toContain("return var1 * 4;");
  expect(java).toContain("反编译生成");
  expect(java).not.toContain("extra.txt");
  exportPath = path.join(tmp, "class-stats.xlsx");
  await classes.setViewportSize({ width: 760, height: 440 });
  await classes
    .getByRole("button", { name: "导出 Excel 报告", exact: true })
    .click();
  const excelSettings = classes.getByRole("dialog", { name: "导出设置" });
  const stats = excelSettings.getByRole("checkbox", { name: "首行显示统计" });
  await excelSettings
    .getByRole("radio", { name: "每个文件一个工作表" })
    .check();
  await stats.check();
  await expect(stats).toBeInViewport();
  await excelSettings.getByRole("radio", { name: "当前文件" }).check();
  await expect(stats).toBeChecked();
  await expect(
    excelSettings.getByRole("checkbox", { name: "添加确认列" }),
  ).not.toBeChecked();
  await excelSettings.getByRole("button", { name: "确认导出" }).click();
  await expect(classes.getByRole("status")).toContainText("class-stats.xlsx", {
    timeout: 15000,
  });
  const statsBook = new ExcelJS.Workbook();
  await statsBook.xlsx.readFile(exportPath);
  const statsSheet = statsBook.getWorksheet("文件清单");
  const sourceSheet = statsBook.getWorksheet("文本差异");
  expect(sourceSheet.getCell("B3").text).toContain("反编译生成");
  expect(sourceSheet.getCell("D4").text).toContain("return var1");
  expect(statsSheet.getCell("A1").text).toMatch(/^统计/);
  expect(statsSheet.getRow(2).values).not.toContain("確認者");
  // Opening more than six windows must not exhaust browser connections.
  for (let i = 4; i <= 7; i++) {
    await extra.dblclick();
    await expect.poll(() => windows.length).toBe(i);
    await expect(
      windows[i - 1].getByRole("table", { name: "多路差分明细" }),
    ).toContainText("third-only-value");
  }
  console.log(
    "PASS: seven diff windows, linked HTML files, recovered interrupted SQL open, four Java versions and scoped export, two- and four-folder drop, multi-version presence, archive Tabs, staged hunk merge and complete draft report",
  );
} finally {
  await browser?.close();
  child?.stdin?.end();
  if (child && child.exitCode === null)
    await new Promise((resolve) => {
      child.once("exit", resolve);
      setTimeout(() => {
        child.kill();
        resolve();
      }, 5000).unref();
    });
  await fs.rm(tmp, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
}
