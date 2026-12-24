import { _electron as electron, expect } from "@playwright/test";
import { priceClass } from "../tests/fixtures/price-class.mjs";
import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { zip, legacyWorkbook, workbook } from "../tests/helpers.mjs";
async function saveDialog(app, target) {
  await app.evaluate(({ dialog }, filename) => {
    dialog.showSaveDialog = async (_owner, options) => {
      dialog.showSaveDialog.calls++;
      const match = /^wiiMerge-\d{8}-\d{6}\.(html|xlsx)$/.exec(
        options.defaultPath,
      );
      if (!match || !filename.endsWith("." + match[1]))
        throw new Error(
          "Expected a timestamped report name with the selected format",
        );
      return { canceled: false, filePath: filename };
    };
    dialog.showSaveDialog.calls = 0;
  }, target);
}
async function exportReport(
  page,
  format,
  {
    source = "settings",
    scope = "full",
    split = false,
    excludeEqual = false,
    includeEqualSheets = false,
    context = false,
    reviewColumns = false,
    summaryRow = false,
  } = {},
) {
  const name = format === "html" ? "HTML" : "Excel";
  if (source === "menu") {
    await page.getByRole("button", { name: "工作区菜单", exact: true }).click();
    await page
      .getByRole("menuitem", { name: name + " 报告", exact: true })
      .click();
  } else {
    const button =
      source === "settings" ? "导出报告" : "导出 " + name + " 报告";
    await page.getByRole("button", { name: button, exact: true }).click();
  }
  const dialog = page.getByRole("dialog", { name: "导出设置" });
  const choice = (label) =>
    dialog.getByRole("radio", { name: label, exact: true });
  await expect(dialog).toBeVisible();
  if (source === "settings") await choice(name).check();
  await expect(choice(name)).toBeChecked();
  await expect(choice("一览和明细")).toBeChecked();
  await expect(choice("合并报告")).toBeChecked();
  await expect(choice("仅差异行")).toBeChecked();
  const filter = dialog.getByRole("checkbox", { name: "仅差异文件" });
  await expect(filter).not.toBeChecked();
  if (scope !== "full") {
    await choice(scope === "file" ? "当前文件" : "仅差分一览").check();
    await expect(choice("合并报告")).toHaveCount(0);
    if (scope === "file") await expect(filter).toHaveCount(0);
    else await expect(choice("仅差异行")).toHaveCount(0);
  }
  const equalSheets = dialog.getByRole("checkbox", {
    name: "一致文件也单独建表",
  });
  await expect(equalSheets).toHaveCount(0);
  if (split) {
    await choice(
      format === "html" ? "每个文件一个网页" : "每个文件一个工作表",
    ).check();
    if (format === "html")
      await expect(dialog).toContainText("同级目录创建明细文件夹");
    else {
      await expect(equalSheets).not.toBeChecked();
      await expect(dialog).toContainText("一致文件不单独建表");
      if (includeEqualSheets) {
        await equalSheets.check();
        await filter.check();
        await expect(equalSheets).toBeDisabled();
        await expect(equalSheets).not.toBeChecked();
        await filter.uncheck();
        await expect(equalSheets).toBeChecked();
      }
    }
  }
  if (excludeEqual) await filter.check();
  if (context) await choice("包含一致行").check();
  if (reviewColumns)
    await dialog.getByRole("checkbox", { name: "添加确认列" }).check();
  if (summaryRow)
    await dialog.getByRole("checkbox", { name: "首行显示统计" }).check();
  await dialog.getByRole("button", { name: "确认导出" }).click();
}
async function scopeFolder(page, row) {
  await row.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "仅查看此目录", exact: true })
    .click();
}
const root = path.resolve(import.meta.dirname, ".."),
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "wiimerge-merge-ui-"));
const a = path.join(tmp, "a.txt"),
  b = path.join(tmp, "b.txt");
const before = Array.from({ length: 2000 }, (_, i) => `line-${i}`),
  after = [...before];
before[5] = "left-first";
after[5] = "right-first";
before[1850] = "left-last";
after[1850] = "right-last";
await fs.writeFile(a, before.join("\n") + "\n");
await fs.writeFile(b, after.join("\r\n") + "\r\n");
let app;
try {
  app = await electron.launch({
    ...(process.env.WIIMERGE_TEST_EXECUTABLE
      ? { executablePath: process.env.WIIMERGE_TEST_EXECUTABLE }
      : {}),
    args: [
      ...(process.env.WIIMERGE_TEST_EXECUTABLE
        ? []
        : [process.env.WIIMERGE_TEST_APP_PATH || root]),
      ...(process.env.WIIMERGE_SMOKE_HEADLESS === "1"
        ? ["--no-sandbox", "--ozone-platform=headless", "--disable-gpu"]
        : []),
      `--user-data-dir=${path.join(tmp, "profile")}`,
    ],
    env: { ...process.env, WIIMERGE_DEV: "0" },
  });
  const page = await app.firstWindow();
  async function selectInput(index, filename, name = "选择文件") {
    await app.evaluate(({ dialog }, filename) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [filename],
      });
    }, filename);
    await page.getByRole("button", { name, exact: true }).nth(index).click();
  }
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.locator(".mode-tabs").waitFor();
  const language = page.locator('select[aria-label="Language / 言語 / 语言"]');
  await expect(language).toHaveValue("ja");
  await expect(
    page.getByRole("button", { name: "比較を開始", exact: true }),
  ).toBeVisible();
  await fs.mkdir(path.join(root, "artifacts"), { recursive: true });
  await page.screenshot({ path: path.join(root, "artifacts/main-ja.png") });
  await language.selectOption("zh");
  await expect
    .poll(() => page.evaluate(() => window.wiiMerge.loadLanguage()))
    .toBe("zh");
  await page.reload();
  await expect(language).toHaveValue("zh");
  const inputCount = page.getByRole("combobox", { name: "比较数量" });
  await expect(inputCount).toHaveValue("2");
  await expect(
    page.getByRole("button", { name: "关闭窗口", exact: true }),
  ).toBeVisible();
  for (const [index, filename] of [a, b].entries()) {
    await selectInput(index, filename);
  }
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await page.locator(".comparison-overview").waitFor();
  await expect(page.locator(".comparison-overview h2")).toHaveText("差分一览");
  await fs.mkdir(path.join(root, "artifacts"), { recursive: true });
  await page.screenshot({
    path: path.join(root, "artifacts/comparison-overview.png"),
  });
  const xlsx = path.join(tmp, "report.xlsx");
  await saveDialog(app, xlsx);
  const openSettings = page.getByRole("button", {
    name: "导出报告",
    exact: true,
  });
  const settings = page.getByRole("dialog", { name: "导出设置" });
  await openSettings.click();
  await expect(settings.getByRole("radio", { name: "Excel" })).toBeFocused();
  await expect(
    settings.getByRole("radio", { name: "包含一致行" }),
  ).toBeDisabled();
  await expect(settings.getByRole("radio", { name: "当前文件" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(openSettings).toBeFocused();
  await openSettings.click();
  await settings.getByRole("button", { name: "取消", exact: true }).click();
  await expect(settings).toHaveCount(0);
  expect(await app.evaluate(({ dialog }) => dialog.showSaveDialog.calls)).toBe(
    0,
  );
  await exportReport(page, "xlsx", { source: "shortcut" });
  await expect(page.getByRole("status")).toContainText("report.xlsx", {
    timeout: 15000,
  });
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.readFile(xlsx);
  expect(exported.getWorksheet("文件清单").rowCount).toBe(2);
  expect(exported.getWorksheet("文本差异").getCell("D2").value).toBe(
    "left-first",
  );
  expect(exported.getWorksheet("文本差异").getCell("F3").value).toBe(
    "right-last",
  );
  const reviewPath = path.join(tmp, "review.xlsx");
  await saveDialog(app, reviewPath);
  await openSettings.click();
  const review = settings.getByRole("checkbox", {
    name: "添加确认列",
    exact: true,
  });
  const totals = settings.getByRole("checkbox", {
    name: "首行显示统计",
    exact: true,
  });
  await expect(review).not.toBeChecked();
  await expect(totals).not.toBeChecked();
  await expect(review).toHaveAccessibleDescription(
    "確認者、確認結果、確認コメント",
  );
  await review.check();
  await expect(totals).not.toBeChecked();
  await totals.check();
  await settings.getByRole("radio", { name: "HTML" }).check();
  await expect(review).toBeChecked();
  await expect(totals).toBeChecked();
  await expect(review).toHaveAccessibleDescription(
    /浏览器中编辑，修改不会自动保存/,
  );
  await expect(totals).toHaveAccessibleDescription(
    "文件清单和文件明细分别统计",
  );
  await expect(settings).toContainText("完整导航和上下文，请选「包含一致行」");
  await settings.screenshot({
    path: path.join(root, "artifacts/html-settings.png"),
  });
  await settings.getByRole("radio", { name: "Excel" }).check();
  await settings.getByRole("radio", { name: "仅差分一览" }).check();
  await expect(review).toBeChecked();
  await expect(totals).toBeChecked();
  await settings.getByRole("radio", { name: "一览和明细" }).check();
  await expect(totals).toBeInViewport();
  await settings.screenshot({
    path: path.join(root, "artifacts/excel-settings.png"),
  });
  await settings.getByRole("button", { name: "确认导出" }).click();
  await expect(page.getByRole("status")).toContainText("review.xlsx", {
    timeout: 15000,
  });
  const reviewed = new ExcelJS.Workbook();
  await reviewed.xlsx.readFile(reviewPath);
  const reviewedFiles = reviewed.getWorksheet("文件清单");
  expect(reviewedFiles.getCell("A1").text).toMatch(/^统计/);
  expect(reviewedFiles.getRow(2).values.slice(-3)).toEqual([
    "確認者",
    "確認結果",
    "確認コメント",
  ]);

  const overview = path.join(tmp, "overview.html");
  await saveDialog(app, overview);
  await exportReport(page, "html", {
    scope: "overview",
    reviewColumns: true,
    summaryRow: true,
  });
  await expect(page.getByRole("status")).toContainText("overview.html");
  const overviewHtml = await fs.readFile(overview, "utf8");
  expect(overviewHtml).toContain("a.txt");
  expect(overviewHtml).toContain("確認コメント");
  expect(overviewHtml).not.toContain("left-first");

  const changes = path.join(tmp, "changes.html");
  await saveDialog(app, changes);
  await exportReport(page, "html");
  await expect(page.getByRole("status")).toContainText("changes.html");
  const compactHtml = await fs.readFile(changes, "utf8");
  expect(compactHtml).toContain("left-first");
  expect(compactHtml).not.toContain("line-1000");
  const created = app.waitForEvent("window");
  await page.getByRole("button", { name: "打开独立差分窗口" }).click();
  const diff = await created;
  await diff.setViewportSize({ width: 1440, height: 940 });
  await expect(diff.locator(".archive-overview")).toBeVisible();
  await expect(diff.locator(".merge-table")).toHaveCount(0);
  await diff
    .locator('.overview-table tbody tr[data-object-type="text"]')
    .dblclick();
  await diff.locator(".merge-table").waitFor();
  await expect(diff.locator(".titlebar .document-tabs")).toBeVisible();
  await expect(diff.getByRole("toolbar", { name: "差分操作" })).toHaveCount(1);
  await expect(
    diff.locator(".diff-topbar,.editor-sides,.merge-toolbar,.editor-status"),
  ).toHaveCount(0);
  await expect(
    diff.locator(".overview-table th").filter({ hasText: "操作" }),
  ).toHaveCount(0);
  const contextReport = path.join(tmp, "context.html");
  await saveDialog(app, contextReport);
  await exportReport(diff, "html", {
    source: "menu",
    context: true,
    scope: "file",
  });
  await expect(diff.getByRole("status")).toContainText("context.html");
  expect(await fs.readFile(contextReport, "utf8")).toContain("line-1000");
  await diff.getByRole("button", { name: "关闭通知" }).click();
  const contentTop = await diff
    .locator(".diff-body")
    .evaluate((el) => el.getBoundingClientRect().top);
  if (contentTop > 80)
    throw new Error("Workspace must have exactly two compact header rows");
  await diff.getByRole("button", { name: "工作区菜单", exact: true }).click();
  await diff
    .getByRole("menuitemcheckbox", { name: "显示文字导航", exact: true })
    .click();
  await expect(diff.locator(".text-navigation")).toBeVisible();
  await diff.getByRole("button", { name: "工作区菜单", exact: true }).click();
  await diff
    .getByRole("menuitemcheckbox", { name: "显示文字导航", exact: true })
    .click();
  await diff.keyboard.press("Control+b");
  await expect(diff.getByRole("slider")).toHaveCount(0);
  await diff.keyboard.press("Control+b");

  await expect(diff.locator(".diff-map")).toHaveAttribute(
    "data-difference-count",
    "2",
  );
  const visual = diff.getByRole("slider", { name: "差异位置" });
  await expect(diff.getByRole("slider")).toHaveCount(1);
  await expect(diff.locator(".text-navigation")).not.toHaveAttribute(
    "open",
    "",
  );
  await expect(diff.locator(".diff-explorer")).toHaveCount(0);
  await visual.click();
  const line = Number(await visual.getAttribute("aria-valuenow"));
  expect(Math.abs(line - 1000)).toBeLessThan(8);
  const selectedLine = diff.locator(".merge-table tr.focused-row");
  await expect(selectedLine).toHaveAttribute(
    "data-merge-row",
    String(line - 1),
  );
  await expect(selectedLine).toBeInViewport();
  await expect(
    diff.getByRole("button", { name: "使用左边", exact: true }),
  ).toBeDisabled();
  await visual.press("Shift+ArrowDown");
  await expect(visual).toHaveAttribute("aria-valuenow", String(line + 1));
  await visual.press("Shift+F7");
  await expect(visual).toHaveAttribute("aria-valuenow", "6");
  await diff.getByRole("button", { name: "编辑文本" }).click();
  const mapSize = await visual.boundingBox();
  await visual.click({ position: { x: 10, y: mapSize.height * 0.25 } });
  await expect
    .poll(() =>
      diff
        .locator(".raw-editors textarea")
        .evaluateAll(
          (nodes) =>
            nodes.length === 2 && nodes.every((node) => node.scrollTop > 0),
        ),
    )
    .toBe(true);
  await diff.getByRole("button", { name: "查看差分", exact: true }).click();
  await visual.press("F7");
  await expect(visual).toHaveAttribute("aria-valuenow", "1851");
  await expect(diff.locator('[data-merge-row="1850"]')).toBeInViewport();
  await expect
    .poll(() => diff.locator(".merge-scroll").evaluate((e) => e.scrollTop))
    .toBeGreaterThan(0);
  await fs.mkdir(path.join(root, "artifacts"), { recursive: true });
  await diff.screenshot({
    path: path.join(root, "artifacts/diff-minimap-text.png"),
  });
  await visual.dblclick();
  await expect(
    diff.getByRole("dialog", { name: "全屏差分导航" }),
  ).toBeVisible();
  const expanded = diff.getByRole("dialog").getByRole("slider");
  const box = await expanded.boundingBox();
  await diff.mouse.move(box.x + 20, box.y + box.height * 0.25);
  await diff.mouse.down();
  await diff.mouse.move(box.x + 20, box.y + box.height * 0.75, { steps: 3 });
  await diff.mouse.up();
  await expect
    .poll(async () =>
      Math.abs(Number(await expanded.getAttribute("aria-valuenow")) - 1500),
    )
    .toBeLessThan(8);
  await expanded.press("End");
  await expect(
    diff.getByRole("dialog").getByRole("slider", { name: "差异位置" }),
  ).toHaveAttribute("aria-valuenow", "1851");
  await diff.screenshot({
    path: path.join(root, "artifacts/diff-navigation-fullscreen.png"),
  });
  await diff.keyboard.press("Escape");
  await expect(diff.getByRole("dialog")).toHaveCount(0);
  await expect(visual).toHaveAttribute("aria-valuenow", "1851");
  await diff
    .locator('[data-merge-row="1850"] .right-cell')
    .click({ button: "right" });
  await diff.getByRole("menuitem", { name: "使用左边", exact: true }).click();
  await expect(diff.locator(".diff-map")).toHaveAttribute(
    "data-difference-count",
    "1",
  );
  await diff.getByRole("button", { name: "撤销合并", exact: true }).click();
  await expect(diff.locator(".diff-map")).toHaveAttribute(
    "data-difference-count",
    "2",
  );
  await diff.getByRole("button", { name: "使用左边", exact: true }).click();
  await expect(diff.locator(".diff-map")).toHaveAttribute(
    "data-difference-count",
    "1",
  );
  await diff.getByRole("button", { name: "使用左边", exact: true }).click();
  await expect(diff.locator(".diff-map")).toHaveAttribute(
    "data-difference-count",
    "0",
  );
  await visual.click();
  await expect(selectedLine).toBeInViewport();
  await expect(selectedLine).toHaveClass(/equal/);
  await diff.getByRole("button", { name: "保存右侧", exact: true }).click();
  await expect(diff.getByRole("status")).toContainText("已保存");
  if ((await fs.readFile(b, "utf8")) !== before.join("\r\n") + "\r\n")
    throw new Error("Merged file or CRLF is incorrect");
  await diff.keyboard.press("Control+Shift+Tab");
  await expect(
    diff.locator('.document-tabs [role="tab"][aria-selected="true"]'),
  ).toHaveText("差分一览");
  await diff.keyboard.press("Control+Tab");
  await expect(diff.locator(".merge-table")).toBeVisible();
  await diff.locator(".document-tabs>div.active").click({ button: "right" });
  await diff.getByRole("menuitem", { name: "关闭标签", exact: true }).click();
  await expect(diff.locator(".document-tabs>div")).toHaveCount(1);
  await expect(diff.locator(".archive-overview")).toBeVisible();
  await diff.locator('tr[data-object-type="text"]').dblclick();
  await expect(diff.locator(".merge-table")).toBeVisible();
  await diff.keyboard.press("Control+w");
  await expect(diff.locator(".document-tabs>div")).toHaveCount(1);
  await diff.locator('tr[data-object-type="text"]').dblclick();
  const archiveA = path.join(tmp, "before"),
    archiveB = path.join(tmp, "after");
  await fs.mkdir(archiveA);
  await fs.mkdir(archiveB);
  await fs.writeFile(
    path.join(archiveA, "app.war"),
    await zip({ "lib/app.jar": await zip({ "app.txt": "before" }) }),
  );
  await fs.writeFile(
    path.join(archiveB, "app.war"),
    await zip({ "lib/app.jar": await zip({ "app.txt": "after" }) }),
  );
  await page.getByRole("tab", { name: "文件夹比较" }).click();
  for (const [index, filename] of [archiveA, archiveB].entries()) {
    await selectInput(index, filename, "选择文件夹");
  }
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await expect(
    page.locator(".comparison-overview .overview-table"),
  ).toContainText("app.war");
  const next = app.waitForEvent("window");
  await page.getByRole("button", { name: "打开独立差分窗口" }).click();
  const archives = await next;
  await archives
    .locator(".overview-table tbody tr")
    .filter({ hasText: "app.war" })
    .dblclick();
  await expect(archives.locator(".document-tabs>div")).toHaveCount(2);
  await scopeFolder(
    archives,
    archives.locator('tr[data-object-type="directory"]'),
  );
  await archives.locator('tr[data-object-type="archive"]').dblclick();
  await expect(archives.locator(".document-tabs>div")).toHaveCount(3);
  await archives.locator('tr[data-object-type="text"]').dblclick();
  await archives.locator(".merge-table").waitFor();
  await expect(archives.locator(".merge-table")).toContainText("before");
  await expect(archives.locator(".merge-table")).toContainText("after");
  const html = path.join(tmp, "report.html");
  await saveDialog(app, html);
  await exportReport(archives, "html", { source: "shortcut" });
  await expect(archives.getByRole("status")).toContainText("已导出");
  const content = await fs.readFile(html, "utf8");
  if (
    !content.includes("差分一览") ||
    !content.includes("app.txt") ||
    !content.includes("before")
  )
    throw new Error("Export missing overview/details");
  await fs.mkdir(path.join(root, "artifacts"), { recursive: true });
  await archives.screenshot({
    path: path.join(root, "artifacts/diff-tabs.png"),
  });
  await diff.screenshot({ path: path.join(root, "artifacts/diff-merge.png") });
  const many = Object.fromEntries(
    Array.from({ length: 401 }, (_, i) =>
      i === 1
        ? ["entry-00001.class", priceClass(1)]
        : [`entry-${String(i).padStart(5, "0")}.txt`, `value-${i}`],
    ),
  );
  await fs.writeFile(path.join(archiveA, "app.war"), await zip(many));
  await fs.writeFile(
    path.join(archiveB, "app.war"),
    await zip({ ...many, "entry-00001.class": priceClass(2) }),
  );
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await expect(
    page.locator(".comparison-overview .overview-table tbody tr"),
  ).toContainText("401 个", { timeout: 15000 });
  await scopeFolder(page, page.locator('tr[data-object-type="archive"]'));
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(200);
  await page
    .getByRole("navigation", { name: "差分一览分页" })
    .getByRole("button", { name: "最后一页" })
    .click();
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(1);
  await expect(page.locator(".overview-table")).toContainText(
    "entry-00400.txt",
  );
  await page
    .getByRole("textbox", { name: "搜索文件", exact: true })
    .fill("entry-00400");
  await expect(
    page.locator('.overview-table tbody tr[data-object-type="text"]'),
  ).toHaveCount(1);
  await page.getByRole("textbox", { name: "搜索文件", exact: true }).fill("");
  const another = app.waitForEvent("window");
  await page.getByRole("button", { name: "打开独立差分窗口" }).click();
  const large = await another;
  await expect(large.locator(".overview-table tbody tr")).toHaveCount(200);
  await large
    .getByRole("navigation", { name: "差分一览分页" })
    .getByRole("button", { name: "最后一页" })
    .click();
  await expect(large.locator(".overview-table tbody tr")).toHaveCount(1);
  await expect(large.locator(".overview-table")).toContainText(
    "entry-00400.txt",
  );
  await large
    .getByRole("textbox", { name: "搜索文件", exact: true })
    .fill("entry-00400");
  await expect(
    large.locator('.overview-table tbody tr[data-object-type="text"]'),
  ).toHaveCount(1);
  await large.locator('tr[data-object-type="text"]').dblclick();
  await expect(large.locator(".merge-table")).toContainText("value-400");
  await exportReport(large, "html", { context: true });
  await expect(large.getByRole("status")).toContainText("已导出");
  const full = await fs.readFile(html, "utf8");
  if (
    !full.includes("entry-00000.txt") ||
    !full.includes("entry-00400.txt") ||
    (full.match(/<section id="file-/g) || []).length !== 401
  )
    throw new Error("Pagination or search truncated the exported report");
  await large.screenshot({ path: path.join(root, "artifacts/many-files.png") });
  const summaryOnly = await large.evaluate(async () => {
    const id = new URLSearchParams(location.search).get("report");
    const report = await window.wiiMerge.getReport(id);
    const entry = report.items.find((item) =>
      item.path.endsWith("entry-00001.class"),
    );
    return entry?.needsDetails && !entry.details?.rows;
  });
  expect(summaryOnly).toBe(true);
  await large.getByRole("tab", { name: "差分一览" }).click();
  await large
    .getByRole("textbox", { name: "搜索文件", exact: true })
    .fill("entry-00001.class");
  await large.locator('tr[data-object-type="class"]').dblclick();
  await expect(large.locator(".text-diff")).toContainText("return var1 * 2;", {
    timeout: 15000,
  });
  await large.keyboard.press("Control+Shift+Tab");
  await expect(large.locator(".merge-table")).toContainText("value-400");
  const xlA = path.join(tmp, "legacy.xls"),
    xlB = path.join(tmp, "modern.xlsx");
  const xlLeft = Array.from({ length: 2000 }, (_, i) => [i, `项目-${i}`]),
    xlRight = xlLeft.map((row) => [...row]);
  xlRight[5][1] = "新版早期值";
  xlRight[1850][1] = "新版末尾值";
  await fs.writeFile(xlA, legacyWorkbook({ 数据: xlLeft }));
  await fs.writeFile(xlB, await workbook({ 数据: xlRight }));
  await page.getByRole("tab", { name: "文件比较", exact: true }).click();
  for (const [index, filename] of [xlA, xlB].entries()) {
    await selectInput(index, filename);
  }
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await expect(
    page.locator(".comparison-overview .overview-table"),
  ).toContainText("modern.xlsx");
  const xlWindow = app.waitForEvent("window");
  await page.locator('tr[data-object-type="excel"]').dblclick();
  const excel = await xlWindow;
  await expect(excel.locator(".excel-diff tbody tr")).toHaveCount(2);
  const excelTrack = excel.getByRole("slider", { name: "差异位置" });
  await excelTrack.click();
  const row = Number(await excelTrack.getAttribute("aria-valuenow"));
  expect(Math.abs(row - 1000)).toBeLessThan(8);
  await expect(excel.locator(".excel-diff tr.focused-row")).toContainText(
    `第 ${row} 行`,
  );
  await excelTrack.press("End");
  await expect(excel.getByRole("slider", { name: "差异位置" })).toHaveAttribute(
    "aria-valuenow",
    "1851",
  );
  await expect(excel.locator(".excel-diff tr.focused-row")).toContainText(
    "新版末尾值",
  );
  await excel.screenshot({
    path: path.join(root, "artifacts/diff-minimap-xls.png"),
  });
  for (const i of [0, 1]) {
    const filename = path.join(tmp, `Price-${i}.class`);
    await fs.writeFile(filename, priceClass(i + 1));
    await selectInput(i, filename);
  }
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  const classRow = page.locator('tr[data-object-type="class"]');
  await expect(classRow).toContainText("Java 反编译", { timeout: 15000 });
  const classWindow = app.waitForEvent("window");
  await classRow.dblclick();
  const java = await classWindow;
  await expect(java.locator(".decompile-note")).toContainText("反编译生成");
  await language.selectOption("ja");
  await expect(java.locator(".decompile-note")).toContainText("逆コンパイル");
  await java.screenshot({
    path: path.join(root, "artifacts/diff-java-ja.png"),
  });
  await language.selectOption("zh");
  await expect(java.locator(".decompile-note")).toContainText("反编译生成");
  await expect(java.locator(".text-diff")).toContainText("public class Price");
  await expect(java.getByRole("button", { name: "编辑文本" })).toHaveCount(0);
  await java.getByRole("slider").click({ position: { x: 5, y: 1 } });
  await expect(java.locator(".text-diff tr.focused-row")).toHaveAttribute(
    "data-row",
    "0",
  );
  await java.keyboard.press("F7");
  await expect(java.locator(".text-diff tr.focused-row")).toContainText(
    "return var1 * 2;",
  );
  await java.getByRole("checkbox", { name: "只看差异" }).check();
  await expect(java.locator(".text-diff tbody tr")).toHaveCount(1);
  await java.getByRole("checkbox", { name: "只看差异" }).uncheck();
  await java.screenshot({ path: path.join(root, "artifacts/diff-java.png") });
  await saveDialog(app, path.join(tmp, "java.html"));
  await exportReport(java, "html", { source: "shortcut" });
  await expect(java.getByRole("status")).toContainText("java.html");
  expect(await fs.readFile(path.join(tmp, "java.html"), "utf8")).toContain(
    "return var1 * 2;",
  );
  await java.close();
  await saveDialog(app, html);
  const duplicateMember = "WEB-INF/lib/nablarch-core-jdbc-1.4.0.jar";
  const stableJar = await zip({ "config.txt": "stable-first" });
  const stableMd5 = createHash("md5").update(stableJar).digest("hex");
  for (const [dir, value] of [
    [archiveA, "old-second"],
    [archiveB, "new-second"],
  ])
    await fs.writeFile(
      path.join(dir, "app.war"),
      await zip([
        [duplicateMember, stableJar],
        [duplicateMember, await zip({ "config.txt": value })],
        ["README.txt", "normal"],
      ]),
    );
  await page.getByRole("tab", { name: "文件夹比较", exact: true }).click();
  for (const [index, filename] of [archiveA, archiveB].entries()) {
    await selectInput(index, filename, "选择文件夹");
  }
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await expect(
    page.locator(".comparison-overview .overview-table tbody tr"),
  ).toHaveCount(1);
  const search = page.getByRole("textbox", { name: "搜索文件", exact: true });
  await search.fill("nablarch-core");
  const skipped = page
    .locator('tr[data-object-type="archive"]')
    .filter({ hasText: "MD5 一致，未展开" });
  await expect(skipped).toContainText("nablarch-core");
  await expect(skipped.locator(".tree-toggle")).toHaveCount(0);
  const archiveWindow = app.waitForEvent("window");
  await skipped.dblclick();
  const readOnly = await archiveWindow;
  await expect(readOnly.locator(".hash-cards code")).toHaveText([
    stableMd5,
    stableMd5,
  ]);
  await expect(
    readOnly.getByRole("button", { name: /整文件使用/ }),
  ).toHaveCount(0);
  await readOnly.close();
  await search.fill("config.txt");
  await expect(
    page.locator(
      '.comparison-overview .overview-table tbody tr[data-object-type="text"]',
    ),
  ).toHaveCount(1);
  await expect(page.locator(".archive-warnings")).toBeVisible();
  const duplicateWindow = app.waitForEvent("window");
  await page
    .locator(
      '.comparison-overview .overview-table tbody tr[data-object-type="text"]',
    )
    .filter({ hasText: "同名#2" })
    .dblclick();
  const duplicate = await duplicateWindow;
  await expect(duplicate.locator(".merge-table")).toContainText("old-second");
  await expect(duplicate.locator(".merge-table")).toContainText("new-second");
  await duplicate
    .getByRole("button", { name: "归档提示", exact: true })
    .click();
  await duplicate
    .locator(".archive-warnings")
    .first()
    .locator("summary")
    .click();
  await exportReport(duplicate, "html");
  await expect(duplicate.getByRole("status")).toContainText("已导出");
  const duplicateHtml = await fs.readFile(html, "utf8");
  if (
    !duplicateHtml.includes("归档同名路径") ||
    duplicateHtml.includes("stable-first") ||
    !duplicateHtml.includes(stableMd5) ||
    !duplicateHtml.includes("new-second")
  )
    throw new Error("Duplicate versions omitted from export");
  await duplicate.screenshot({
    path: path.join(root, "artifacts/duplicate-war.png"),
  });
  const single = path.join(tmp, "single.html");
  await saveDialog(app, single);
  await exportReport(duplicate, "html", { scope: "file" });
  await expect(duplicate.getByRole("status")).toContainText("single.html");
  const fileHtml = await fs.readFile(single, "utf8");
  expect(fileHtml).toContain("new-second");
  expect(fileHtml).not.toContain(stableMd5);
  expect(fileHtml).not.toContain("README.txt");

  const filtered = path.join(tmp, "filtered.html");
  await saveDialog(app, filtered);
  await exportReport(duplicate, "html", { excludeEqual: true });
  await expect(duplicate.getByRole("status")).toContainText("filtered.html");
  const filteredHtml = await fs.readFile(filtered, "utf8");
  expect(filteredHtml).toContain("new-second");
  expect(filteredHtml).not.toContain(stableMd5);
  expect(filteredHtml).not.toContain("README.txt");

  // Both layouts cover the complete report even with a search or file tab active.
  const sheetsPath = path.join(tmp, "custom.xlsx");
  await saveDialog(app, sheetsPath);
  await exportReport(page, "xlsx", { split: true, context: true });
  await expect(page.getByRole("status")).toContainText("custom.xlsx", {
    timeout: 15000,
  });
  const sheets = new ExcelJS.Workbook();
  await sheets.xlsx.readFile(sheetsPath);
  const files = sheets.getWorksheet("文件清单");
  expect(files.rowCount).toBe(4);
  expect(files.getRow(1).values.slice(1, 3)).toEqual(["文件名", "文件夹路径"]);
  const targets = new Set();
  for (let row = 2; row <= files.rowCount; row++) {
    const link = files.getCell("A" + row).hyperlink;
    if (files.getCell("C" + row).text === "一致") {
      expect(link).toBeUndefined();
      expect(files.getRow(row).getCell(files.columnCount).text).toBe("");
      continue;
    }
    const sheet = sheets.worksheets.find(
      (s) => link === "#'" + s.name + "'!A1",
    );
    expect(sheet).toBeDefined();
    targets.add(sheet.name);
    expect(sheet.getCell("A1").hyperlink).toBe("#'文件清单'!A" + row);
    if (files.getCell("A" + row).text.endsWith("config.txt"))
      expect(sheet.getSheetValues().flat()).toContain("new-second");
  }
  expect(targets.size).toBe(1);
  expect(sheets.worksheets.filter((s) => /^\d+ /.test(s.name))).toHaveLength(1);

  const allSheetsPath = path.join(tmp, "all-sheets.xlsx");
  await saveDialog(app, allSheetsPath);
  await exportReport(page, "xlsx", {
    split: true,
    includeEqualSheets: true,
    context: true,
    reviewColumns: true,
  });
  await expect(page.getByRole("status")).toContainText("all-sheets.xlsx");
  const allSheets = new ExcelJS.Workbook();
  await allSheets.xlsx.readFile(allSheetsPath);
  const details = allSheets.worksheets.filter((s) => /^\d+ /.test(s.name));
  expect(details).toHaveLength(3);
  const readme = details.find((s) => s.name.endsWith("README.txt"));
  expect(readme.getSheetValues().flat()).toContain("normal");
  expect(readme.getColumn("C").width).toBe(80);
  // Runner temp directories vary in length. Each 80-unit column fits
  // 72 ASCII characters per line with the report's wrapping margin.
  const pathLines = ["C1", "E1"].map((address) => {
    const title = readme.getCell(address).text;
    expect(title).toContain("README.txt");
    return Math.ceil(title.replace(/[^\x00-\x7f]/gu, "xx").length / 72);
  });
  expect(readme.getRow(1).height).toBe(
    Math.min(396, 18 * Math.max(...pathLines)),
  );

  const indexPath = path.join(tmp, "pages.html");
  await saveDialog(app, indexPath);
  await exportReport(duplicate, "html", { split: true });
  await expect(duplicate.getByRole("status")).toContainText("pages.html", {
    timeout: 15000,
  });
  const indexHtml = await fs.readFile(indexPath, "utf8");
  expect(indexHtml).not.toContain("new-second");
  const links = [...indexHtml.matchAll(/href="([^"]+\/file-\d+\.html)"/g)];
  expect(links).toHaveLength(3);
  const pages = await Promise.all(
    links.map(async ([, href], i) => {
      const detail = await fs.readFile(
        path.join(tmp, decodeURIComponent(href)),
        "utf8",
      );
      expect(detail).toContain("../pages.html#entry-" + i);
      return detail;
    }),
  );
  expect(pages.join("")).toContain(stableMd5);
  expect(pages.join("")).toContain("new-second");
  await saveDialog(app, html);
  const folderA = path.join(tmp, "folder-left"),
    folderB = path.join(tmp, "folder-right");
  for (const dir of [folderA, folderB]) {
    await fs.mkdir(path.join(dir, "src", "nested"), { recursive: true });
    await fs.mkdir(path.join(dir, "stable"));
    await fs.writeFile(path.join(dir, "root.txt"), "same");
  }
  await fs.mkdir(path.join(folderB, "src", "new-empty"));
  await fs.writeFile(
    path.join(folderA, "src", "nested", "change.txt"),
    "old-folder-file",
  );
  await fs.writeFile(
    path.join(folderB, "src", "nested", "change.txt"),
    "new-folder-file",
  );
  for (const [index, filename] of [folderA, folderB].entries()) {
    await selectInput(index, filename, "选择文件夹");
  }
  await page.getByRole("button", { name: "开始比较", exact: true }).click();
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(3);
  await expect(page.locator(".file-sidebar")).toHaveCount(0);
  await expect(
    page.locator(".overview-table tbody tr").first(),
  ).toHaveAttribute("data-object-type", "directory");
  const sourceFolder = page
    .locator(".overview-table tbody tr")
    .filter({ hasText: "src" });
  await expect(sourceFolder).toContainText("有差异");
  await page.screenshot({
    path: path.join(root, "artifacts/folder-overview.png"),
  });
  await page.getByRole("button", { name: "展开 src", exact: true }).click();
  await expect(page.locator('[data-object-path="src/nested"]')).toHaveAttribute(
    "aria-level",
    "2",
  );
  await page.getByRole("button", { name: "展开 nested", exact: true }).click();
  await expect(
    page.locator('[data-object-path="src/nested/change.txt"]'),
  ).toHaveAttribute("aria-level", "3");
  await page.getByRole("button", { name: "收起 src", exact: true }).click();
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(3);
  await page.getByRole("button", { name: "展开所有差异", exact: true }).click();
  await expect(
    page.locator('[data-object-path="src/nested/change.txt"]'),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: "隐藏一致项", exact: true }).check();
  await expect(page.locator('[data-object-path="stable"]')).toHaveCount(0);
  await expect(page.locator('[data-object-path="root.txt"]')).toHaveCount(0);
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(4);
  await page.screenshot({
    path: path.join(root, "artifacts/tree-differences.png"),
  });
  await page.getByRole("button", { name: "收起全部", exact: true }).click();
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "展开所有差异", exact: true }).click();
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(4);
  await page.locator('[data-object-path="src"]').press("ArrowLeft");
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(1);
  await page.locator('[data-object-path="src"]').press("ArrowRight");
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(4);
  await page.getByRole("checkbox", { name: "隐藏差异项", exact: true }).check();
  await expect(
    page.getByRole("checkbox", { name: "隐藏一致项", exact: true }),
  ).not.toBeChecked();
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(2);
  await expect(
    page.locator('[data-object-path="src/nested/change.txt"]'),
  ).toHaveCount(0);
  await page
    .getByRole("checkbox", { name: "隐藏差异项", exact: true })
    .uncheck();
  await page
    .getByRole("combobox", { name: "筛选比较条目" })
    .selectOption("added");
  await expect(
    page.locator('[data-object-path="src/new-empty"]'),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "筛选比较条目" })
    .selectOption("all");
  const folderFileWindow = app.waitForEvent("window");
  await page.locator('[data-object-path="src/nested/change.txt"]').dblclick();
  const folderFile = await folderFileWindow;
  await expect(folderFile.locator(".merge-table")).toContainText(
    "old-folder-file",
  );
  await expect(folderFile.locator(".merge-table")).toContainText(
    "new-folder-file",
  );
  await scopeFolder(page, page.locator('[data-object-path="src/nested"]'));
  await expect(page.locator(".overview-table tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "上一级", exact: true }).click();
  await expect(
    page.locator('.folder-breadcrumbs [aria-current="page"]'),
  ).toHaveText("src");
  await page.getByRole("tab", { name: "文件比较", exact: true }).click();
  await inputCount.selectOption("3");
  const compareButton = page.getByRole("button", {
    name: "开始比较",
    exact: true,
  });
  await expect(compareButton).toBeDisabled();
  const sameWar = await zip({ "lib/app.jar": stableJar });
  for (const i of [0, 1, 2]) {
    const filename = path.join(tmp, "copy-" + i + ".war");
    await fs.writeFile(filename, sameWar);
    await selectInput(i, filename);
  }
  await compareButton.click();
  await expect(skipped).toHaveCount(1);
  const matchesWindow = app.waitForEvent("window");
  await skipped.dblclick();
  const matches = await matchesWindow;
  const digest = createHash("md5").update(sameWar).digest("hex");
  await expect(matches.locator(".version-diff code")).toHaveText([
    digest,
    digest,
    digest,
  ]);
  await matches.close();
  for (const [index, label] of ["A", "B", "C"].entries()) {
    const filename = path.join(tmp, `three-${label}.txt`);
    await fs.writeFile(filename, `header\nvalue-${label}\n`);
    await selectInput(index, filename);
  }
  await compareButton.click();
  const multiWindow = app.waitForEvent("window");
  await page.locator('[data-object-path="three-A.txt"]').dblclick();
  const multi = await multiWindow;
  const table = multi.getByRole("table", { name: "多路差分明细" });
  await expect(table.getByRole("columnheader")).toHaveCount(3);
  await multi.getByRole("button", { name: "下一处差异" }).click();
  await expect(
    table.locator("tr.focused-row .version-content > span:last-child"),
  ).toHaveText(["value-A", "value-B", "value-C"]);
  await expect(multi.locator(".merge-table")).toHaveCount(0);
  await exportReport(multi, "html");
  await expect(multi.getByRole("status")).toContainText("已导出");
  if (!(await fs.readFile(html, "utf8")).includes("value-C"))
    throw new Error("The third version was omitted from the report");
  await inputCount.selectOption("2");
  await expect(page.getByRole("textbox", { name: "版本 C 路径" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("textbox", { name: "左侧路径" })).toHaveValue(
    path.join(tmp, "three-A.txt"),
  );
  console.log(
    "PASS: on-demand read-only details, skipped identical JARs, Java decompilation, Excel/HTML review columns, statistics, settings and cancellation, overview, filtered and file exports, three-way file comparison and export, duplicate WAR/JAR versions, overview, visual navigation, XLS and two-way merge/save",
  );
} finally {
  await app?.close();
  await fs.rm(tmp, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
}
