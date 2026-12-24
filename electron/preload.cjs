const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("wiiMerge", {
  platform: process.platform,
  windowAction: (action) => ipcRenderer.invoke("window-action", action),
  setDirty: (value) => ipcRenderer.invoke("set-dirty", value),
  openDiff: (value) => ipcRenderer.invoke("open-diff", value),
  getReport: (id) => ipcRenderer.invoke("get-report", id),
  getItem: (reportId, itemKey) =>
    ipcRenderer.invoke("get-item", { reportId, itemKey }),
  adoptFile: (reportId, itemKey, from) =>
    ipcRenderer.invoke("adopt-file", { reportId, itemKey, from }),
  openDocument: (reportId, itemKey) =>
    ipcRenderer.invoke("open-document", { reportId, itemKey }),
  previewDocument: (id, left, right) =>
    ipcRenderer.invoke("preview-document", { id, left, right }),
  saveDocument: (id, side, saveAs) =>
    ipcRenderer.invoke("save-document", { id, side, saveAs }),
  droppedPaths: (files) =>
    ipcRenderer.invoke(
      "dropped-paths",
      [...files].map((file) => webUtils.getPathForFile(file)),
    ),
  choosePath: (kind) => ipcRenderer.invoke("choose-path", kind),
  droppedPath: (file) =>
    ipcRenderer.invoke("dropped-path", webUtils.getPathForFile(file)),
  compare: (request) => ipcRenderer.invoke("compare", request),
  cancel: (reportId) => ipcRenderer.invoke("cancel", reportId),
  exportReport: (
    id,
    format,
    scope = "full",
    itemKey,
    layout = "combined",
    {
      excludeEqual = false,
      includeEqualSheets = false,
      changesOnly = false,
      reviewColumns = false,
      summaryRow = false,
      language = "ja",
    } = {},
  ) =>
    ipcRenderer.invoke("export-report", {
      id,
      format,
      scope,
      itemKey,
      layout,
      excludeEqual,
      includeEqualSheets,
      changesOnly,
      reviewColumns,
      summaryRow,
      language,
    }),
  loadLanguage: () => ipcRenderer.invoke("load-language"),
  saveLanguage: (language) => ipcRenderer.invoke("save-language", language),
  loadRules: () => ipcRenderer.invoke("load-rules"),
  saveRules: (rules) => ipcRenderer.invoke("save-rules", rules),
  importRules: () => ipcRenderer.invoke("import-rules"),
  exportRules: (rules) => ipcRenderer.invoke("export-rules", rules),
  onProgress: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on("progress", listener);
    return () => ipcRenderer.removeListener("progress", listener);
  },
});
