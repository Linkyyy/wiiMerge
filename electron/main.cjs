const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");

let window, tasks, workspace;
let language = "ja";
const localize = (zh, ja) => (language === "zh" ? zh : ja);
const windowDirty = new Map();
const allowedPaths = new Set();
const root = path.resolve(__dirname, "..");
const development = !app.isPackaged && process.env.WIIMERGE_DEV === "1";
const workerURL = new URL("../core/worker.mjs", pathToFileURL(__filename));

function reportFilename(format) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(pad)
    .join("");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(pad)
    .join("");
  return `wiiMerge-${date}-${time}.${format}`;
}

function handle(name, handler) {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      !window ||
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("不允许的调用来源");
    return handler(...args, event);
  });
}

async function setupIPC() {
  const { validateRules, DEFAULT_RULES } = await import("../core/rules.mjs");
  const languagePath = path.join(app.getPath("userData"), "language.txt");
  try {
    if ((await fs.readFile(languagePath, "utf8")).trim() === "zh")
      language = "zh";
  } catch {
    /* New profile. */
  }
  setupMenu();
  handle("load-language", () => language);
  handle("save-language", async (value) => {
    if (!["zh", "ja"].includes(value)) throw new Error("Invalid language");
    language = value;
    setupMenu();
    await fs.writeFile(languagePath, value, { mode: 0o600 });
    return true;
  });
  const rulesPath = path.join(app.getPath("userData"), "rules.json");
  const { Workspace } = await import("../core/workspace.mjs");
  const { authorizedComparison } = await import("../core/io.mjs");
  const { VERSION_LABELS } = await import("../core/inputs.mjs");
  const { createTaskRunner } = await import("../core/task-runner.mjs");
  tasks = createTaskRunner(workerURL, (progress) => {
    if (progress.phase === "export") {
      for (const target of BrowserWindow.getAllWindows())
        if (target === window || target.wiimergeReportId === progress.reportId)
          target.webContents.send("progress", progress);
    } else if (window && !window.isDestroyed())
      window.webContents.send("progress", progress);
  });
  const { execute } = tasks;
  workspace = new Workspace(execute, app.getPath("userData"), (report) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send("progress", { reportUpdated: report });
  });
  handle("choose-path", async (kind) => {
    if (!["file", "folder"].includes(kind)) throw new Error("无效的选择类型");
    const selected = await dialog.showOpenDialog(window, {
      title:
        kind === "folder"
          ? localize("选择比较文件夹", "比較するフォルダーを選択")
          : localize("选择比较文件", "比較するファイルを選択"),
      properties: [kind === "folder" ? "openDirectory" : "openFile"],
    });
    if (selected.canceled) return null;
    const filename = path.resolve(selected.filePaths[0]);
    allowedPaths.add(filename);
    return filename;
  });
  const inspectDrop = async (filename) => {
    if (typeof filename !== "string" || !path.isAbsolute(filename))
      throw new Error("无效的拖放路径");
    const absolute = path.resolve(filename),
      stat = await fs.lstat(absolute);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
      throw new Error("请选择普通文件或文件夹");
    return { path: absolute, kind: stat.isDirectory() ? "folder" : "file" };
  };
  handle("dropped-path", async (filename) => {
    const result = await inspectDrop(filename);
    allowedPaths.add(result.path);
    return result;
  });
  handle("compare", async (request) => {
    if (!request || typeof request !== "object")
      throw new Error("无效的比较请求");
    const input = authorizedComparison(request, allowedPaths);
    input.rules = validateRules(input.rules);
    const result = await execute({ action: "compare", request: input });
    return workspace.add(result, input);
  });
  handle("adopt-file", async ({ reportId, itemKey, from }, event) => {
    const { report } = workspace.session(reportId);
    if (report.paths) throw new Error("多路比较仅支持查看和导出差分");
    const item = report.items.find((i) => i.key === itemKey);
    if (!item) throw new Error("条目不存在");
    const to = from === "left" ? "右侧" : "左侧";
    if (
      dialog.showMessageBoxSync(BrowserWindow.fromWebContents(event.sender), {
        type: "warning",
        message: localize(
          `整体替换${to}文件：${item.path}？将保留备份。`,
          (from === "left" ? "右側" : "左側") +
            "のファイル「" +
            item.path +
            "」を丸ごと置き換えますか？バックアップを保存します。",
        ),
        buttons: [
          localize("取消", "キャンセル"),
          localize("替换", "置き換える"),
        ],
        defaultId: 0,
      }) === 0
    )
      return null;
    return workspace.adoptFile(reportId, itemKey, from);
  });
  handle("get-report", (id) => workspace.getReport(id));
  handle("get-item", ({ reportId, itemKey }) =>
    workspace.getItem(reportId, itemKey),
  );
  handle("open-document", ({ reportId, itemKey }) =>
    workspace.open(reportId, itemKey),
  );
  handle("preview-document", ({ id, left, right }) =>
    workspace.preview(id, left, right),
  );
  handle("save-document", async ({ id, side, saveAs }, event) => {
    const info = workspace.describe(workspace.document(id));
    let target;
    if (saveAs || !info.sides[side]?.writable) {
      const chosen = await dialog.showSaveDialog(
        BrowserWindow.fromWebContents(event.sender),
        { defaultPath: "merged.txt" },
      );
      if (chosen.canceled) return null;
      target = chosen.filePath;
    }
    return workspace.save(id, side, target);
  });
  handle("dropped-paths", async (paths) => {
    if (
      !Array.isArray(paths) ||
      paths.length < 1 ||
      paths.length > VERSION_LABELS.length
    )
      throw new Error("一次最多拖入四个文件或文件夹");
    const results = await Promise.all(paths.map(inspectDrop));
    for (const result of results) allowedPaths.add(result.path);
    return results;
  });
  handle("window-action", (action, event) => {
    const target = BrowserWindow.fromWebContents(event.sender);
    if (action === "minimize") target.minimize();
    else if (action === "maximize")
      target.isMaximized() ? target.unmaximize() : target.maximize();
    else if (action === "close") target.close();
    return true;
  });
  handle("set-dirty", (value, event) => {
    windowDirty.set(event.sender.id, !!value);
    return true;
  });
  handle("open-diff", async ({ reportId, itemKey, folderKey }) => {
    workspace.session(reportId);
    await createWindow({
      view: "diff",
      report: reportId,
      ...(itemKey ? { item: itemKey } : {}),
      ...(folderKey ? { folder: folderKey } : {}),
    });
    return true;
  });
  handle("cancel", async (reportId) => {
    const stopped = tasks.cancel(reportId);
    await stopped;
    return !!stopped;
  });
  handle("export-report", async (options, event) => {
    const { format, layout = "combined" } = options;
    if (!["html", "xlsx"].includes(format)) throw new Error("不支持的导出格式");
    if (!["combined", "per-file"].includes(layout))
      throw new Error("不支持的报告布局");
    const selected = await dialog.showSaveDialog(
      BrowserWindow.fromWebContents(event.sender),
      {
        title:
          layout === "per-file" && format === "html"
            ? localize(
                "保存一览页并在同级目录创建明细文件夹",
                "一覧と詳細フォルダーを同じ場所に保存",
              )
            : localize("导出比较报告", "比較レポートをエクスポート"),
        defaultPath: reportFilename(format),
        filters: [
          {
            name:
              format === "html"
                ? localize("HTML 报告", "HTML レポート")
                : localize("Excel 工作簿", "Excel ブック"),
            extensions: [format],
          },
        ],
      },
    );
    if (selected.canceled) return null;
    return workspace.exportReport(options, selected.filePath);
  });
  handle("load-rules", async () => {
    try {
      return validateRules(JSON.parse(await fs.readFile(rulesPath, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return structuredClone(DEFAULT_RULES);
      throw new Error(`已保存规则读取失败：${error.message}`);
    }
  });
  handle("save-rules", async (input) => {
    const rules = validateRules(input);
    await fs.mkdir(path.dirname(rulesPath), { recursive: true });
    const tmp = rulesPath + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(rules, null, 2), { mode: 0o600 });
    await fs.rename(tmp, rulesPath);
    return rules;
  });
  handle("import-rules", async () => {
    const selected = await dialog.showOpenDialog(window, {
      title: localize("导入比较规则", "比較ルールをインポート"),
      properties: ["openFile"],
      filters: [
        { name: localize("JSON 规则", "JSON ルール"), extensions: ["json"] },
      ],
    });
    if (selected.canceled) return null;
    const stat = await fs.stat(selected.filePaths[0]);
    if (stat.size > 65536) throw new Error("规则文件不能超过 64 KiB");
    return validateRules(
      JSON.parse(await fs.readFile(selected.filePaths[0], "utf8")),
    );
  });
  handle("export-rules", async (input) => {
    const rules = validateRules(input);
    const selected = await dialog.showSaveDialog(window, {
      title: localize("导出比较规则", "比較ルールをエクスポート"),
      defaultPath: "wiiMerge-rules.json",
      filters: [
        { name: localize("JSON 规则", "JSON ルール"), extensions: ["json"] },
      ],
    });
    if (selected.canceled) return null;
    await fs.writeFile(selected.filePath, JSON.stringify(rules, null, 2), {
      mode: 0o600,
    });
    return selected.filePath;
  });
}

async function createWindow(query = {}) {
  const created = new BrowserWindow({
    frame: false,
    hasShadow: true,
    thickFrame: true,
    accentColor: false,
    width: 1440,
    height: 940,
    minWidth: 1050,
    minHeight: 720,
    backgroundColor: "#f6f8fc",
    icon: path.join(root, "build/icon.png"),
    title: "wiiMerge",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  created.webContents.on("will-navigate", (event) => event.preventDefault());
  const contentsId = created.webContents.id;
  created.wiimergeReportId = query.report;
  created.on("closed", () => {
    windowDirty.delete(contentsId);
    if (
      query.report &&
      !BrowserWindow.getAllWindows().some(
        (w) => w.wiimergeReportId === query.report,
      )
    )
      workspace.release(query.report);
    if (created === window) {
      for (const child of BrowserWindow.getAllWindows())
        if (child !== created) child.close();
      tasks.close();
      window = null;
    }
  });
  if (!query.view) window = created;
  created.on("close", (event) => {
    const affected =
      created === window ? BrowserWindow.getAllWindows() : [created];
    if (
      !created.wiimergeDiscardClosing &&
      affected.some((w) => windowDirty.get(w.webContents.id)) &&
      dialog.showMessageBoxSync(created, {
        type: "warning",
        message: localize(
          "存在未保存的合并内容，仍要关闭吗？",
          "未保存のマージ内容があります。閉じてもよろしいですか？",
        ),
        buttons: [localize("取消", "キャンセル"), localize("关闭", "閉じる")],
        defaultId: 0,
      }) === 0
    ) {
      event.preventDefault();
      return;
    }
    if (created === window)
      for (const child of affected) child.wiimergeDiscardClosing = true;
  });
  if (development)
    await created.loadURL(
      "http://127.0.0.1:5173/?" + new URLSearchParams(query),
    );
  else await created.loadFile(path.join(root, "dist/index.html"), { query });
}

function setupMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: localize("编辑", "編集"),
        submenu: [
          { role: "undo", label: localize("撤销", "元に戻す") },
          { role: "redo", label: localize("重做", "やり直す") },
          { type: "separator" },
          { role: "cut", label: localize("剪切", "切り取り") },
          { role: "copy", label: localize("复制", "コピー") },
          { role: "paste", label: localize("粘贴", "貼り付け") },
          { role: "selectAll", label: localize("全选", "すべて選択") },
        ],
      },
      {
        label: localize("视图", "表示"),
        submenu: [
          { role: "resetZoom", label: localize("实际大小", "実際のサイズ") },
          { role: "zoomIn", label: localize("放大", "拡大") },
          { role: "zoomOut", label: localize("缩小", "縮小") },
          {
            role: "togglefullscreen",
            label: localize("全屏", "フルスクリーン"),
          },
        ],
      },
    ]),
  );
}

app
  .whenReady()
  .then(async () => {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) =>
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [
            development
              ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:5173"
              : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'",
          ],
        },
      }),
    );
    await setupIPC();
    await createWindow();
    app.on("activate", () => {
      if (!BrowserWindow.getAllWindows().length) createWindow();
    });
  })
  .catch((error) => {
    console.error(error);
    app.quit();
  });
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
