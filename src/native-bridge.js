// The WebView2 host exposes only dialogs and browser File objects. Comparison
// requests go to an authenticated, per-window loopback service, never the web.
if (!window.wiiMerge && window.chrome?.webview) {
  const pending = new Map();
  let sequence = 0;
  const native = (method, args = {}, objects) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      try {
        if (objects) {
          if (!window.chrome.webview.postMessageWithAdditionalObjects)
            throw new Error("当前 WebView2 不支持拖放，请通过选择按钮打开文件");
          window.chrome.webview.postMessageWithAdditionalObjects(
            { id, method, args },
            objects,
          );
        } else window.chrome.webview.postMessage({ id, method, args });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  window.chrome.webview.addEventListener("message", ({ data }) => {
    if (data.type === "window-state") {
      document.documentElement.classList.toggle(
        "window-maximized",
        data.maximized,
      );
      return;
    }
    const operation = pending.get(data.id);
    if (!operation) return;
    pending.delete(data.id);
    if (data.error) operation.reject(new Error(data.error));
    else operation.resolve(data.result);
  });
  // A WebView can lose a loopback response even after the service has
  // opened the document. Only repeat snapshot reads and idempotent opens.
  const reads = new Set(["report", "item", "open-document"]);
  const api = async (method, value = {}) => {
    const readable = reads.has(method);
    const controller = readable ? new AbortController() : null;
    const timer = controller && setTimeout(() => controller.abort(), 20000);
    let response, data;
    const body = JSON.stringify(value);
    try {
      response = await fetch(`/api/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: controller?.signal,
      });
      data = await response.json();
    } catch {
      if (readable && (!response || response.ok))
        return native("readDetail", { method, ...value });
      throw new Error(
        "与本地比较服务的连接中断。请检查操作结果，若持续失败请重新启动 wiiMerge。",
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!response.ok) throw new Error(data.error || "本地服务请求失败");
    return data;
  };

  // HTTP/1.1 browsers share a small connection pool per origin. One
  // EventSource per open diff window can starve subsequent document reads.
  const listeners = new Set();
  const notify = (value) => {
    for (const callback of listeners) callback(value);
  };
  const channel = window.BroadcastChannel
    ? new BroadcastChannel("wiimerge-report-updates")
    : null;
  const diffWindow =
    new URLSearchParams(location.search).get("view") === "diff";
  const progress =
    channel && diffWindow ? null : new EventSource("/api/progress");
  if (progress)
    progress.onmessage = (event) => {
      const value = JSON.parse(event.data);
      if (value.reportUpdated || value.phase === "export")
        channel?.postMessage(value);
      notify(value);
    };
  else channel.onmessage = (event) => notify(event.data);
  window.addEventListener("pagehide", () => {
    progress?.close();
    channel?.close();
  });
  window.wiiMerge = {
    platform: "win32",
    runtime: "webview2",
    choosePath: (kind) => native("choosePath", { kind }),
    droppedPath: (file) => native("droppedPath", {}, [file]),
    droppedPaths: (files) => native("droppedPaths", {}, [...files]),
    windowAction: (action) => native("windowAction", { action }),
    setDirty: (value) => native("setDirty", { value }),
    openDiff: (value) => native("openDiff", value),
    adoptFile: (reportId, itemKey, from) =>
      native("adoptFile", { reportId, itemKey, from }),
    getReport: (id) => api("report", { id }),
    getItem: (reportId, itemKey) => api("item", { reportId, itemKey }),
    openDocument: (reportId, itemKey) =>
      api("open-document", { reportId, itemKey }),
    previewDocument: (id, left, right) =>
      api("preview-document", { id, left, right }),
    saveDocument: (id, side, saveAs = false) =>
      native("saveDocument", { id, side, saveAs }),
    compare: (request) => api("compare", request),
    cancel: (reportId) => api("cancel", { reportId }),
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
      native("exportReport", {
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
    loadLanguage: () => native("loadLanguage"),
    saveLanguage: (language) => native("saveLanguage", { language }),
    loadRules: () => api("load-rules"),
    saveRules: (rules) => api("save-rules", rules),
    importRules: () => native("importRules"),
    exportRules: (rules) => native("exportRules", { rules }),
    onProgress: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
}
