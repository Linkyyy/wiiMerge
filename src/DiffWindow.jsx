import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  FileText,
  LoaderCircle,
  RotateCcw,
  Save,
  X,
  Menu,
  Info,
  CircleAlert,
  Keyboard,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronUp,
  ChevronDown,
  SquarePen,
} from "lucide-react";
import {
  ActionMenu,
  PopupMenu,
  ToolButton,
  ToolbarSlot,
  useToast,
} from "./WorkspaceControls.jsx";
import ReportExport, { useReportExport } from "./ReportExport.jsx";
import Titlebar from "./Titlebar.jsx";
import FolderOverview from "./FolderOverview.jsx";
import ReadOnlyDetail, { CharacterDiff } from "./ReadOnlyDetail.jsx";
import VersionDetail from "./VersionDetail.jsx";
import { VERSION_LABELS, mixedClass } from "../core/inputs.mjs";
import { adoptHunk, textModel } from "../core/hunks.mjs";
import { textNavigation } from "../core/navigation.mjs";
import DiffMap from "./DiffMap.jsx";
import ArchiveWarnings from "./ArchiveWarnings.jsx";
import useDiffViewport from "./useDiffViewport.js";
import { useMapSelection, useRowWindow } from "./useMapSelection.js";
import { t, useLanguage } from "./i18n.js";
import "./diff-language.css";

const api = window.wiiMerge;
const base = (p) => p.split(/[\\/]/).pop();
export default function DiffWindow() {
  useLanguage();
  const query = new URLSearchParams(location.search),
    reportId = query.get("report"),
    initial = query.get("item");
  const [report, setReport] = useState(null),
    [tabs, setTabs] = useState([
      {
        id: "overview",
        type: "archive",
        folderKey: query.get("folder") || null,
      },
    ]),
    [active, setActive] = useState("overview"),
    [docs, setDocs] = useState({}),
    [error, setError] = useState(""),
    [message, setMessage] = useToast(),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState("all"),
    [toolbarHost, setToolbarHost] = useState(null),
    [showNavigation, setShowNavigation] = useState(true),
    [showTextNavigation, setShowTextNavigation] = useState(false),
    [panel, setPanel] = useState(null),
    [tabContext, setTabContext] = useState(null);
  const pendingPreviews = useRef(new Map());
  const dirty = Object.values(docs).some(
    (d) => d.left !== d.savedLeft || d.right !== d.savedRight,
  );
  useEffect(() => {
    api?.setDirty?.(dirty);
  }, [dirty]);
  useEffect(() => {
    let alive = true,
      initialized = false;
    const update = (next) => {
      if (!alive) return;
      setReport(next);
      if (!initialized && initial) {
        const first = next.items.find((i) => i.key === initial);
        if (first) openItem(first);
      }
      initialized = true;
    };
    const off = api.onProgress((v) => {
      if (v.reportUpdated?.id === reportId) update(v.reportUpdated);
    });
    api
      .getReport(reportId)
      .then((next) => {
        // A save broadcast can arrive while the initial snapshot is in flight.
        if (!initialized) update(next);
      })
      .catch((e) => {
        if (alive && !initialized) setError(e.message);
      });
    return () => {
      alive = false;
      off();
    };
  }, [reportId, initial]);
  const tab = tabs.find((t) => t.id === active) || tabs[0];
  const entry = useMemo(
    () => tab.itemKey && report?.items.find((i) => i.key === tab.itemKey),
    [report, tab.itemKey],
  );
  const multiple = !!report?.paths;
  const doc = docs[tab.itemKey];
  const { item, loading, loadError, retry } = useSelectedItem(
    reportId,
    entry,
    doc,
    setDocs,
  );
  const mixedExcel =
    item?.type === "excel" &&
    item.leftPath &&
    item.rightPath &&
    item.leftPath.split(".").pop().toLowerCase() !==
      item.rightPath.split(".").pop().toLowerCase();
  const canAdopt = (from, to) =>
    !busy &&
    !loading &&
    !loadError &&
    !mixedExcel &&
    !mixedClass(item) &&
    !item.error &&
    item.type !== "directory" &&
    !!item[from + "Path"] &&
    !item[to + "ArchiveSteps"]?.length &&
    (item[to + "Path"] || !item[from + "ArchiveSteps"]?.length);
  function openItem(i) {
    const id = "file:" + i.key;
    const versions = (i.rightArchiveSteps || i.leftArchiveSteps || [])
      .slice(0, -1)
      .filter((step) => step.occurrence > 1)
      .map((step) => step.occurrence);
    const name =
      base(i.path) + (versions.length ? ` · 同名#${versions.join("/")}` : "");
    setTabs((ts) =>
      ts.some((t) => t.id === id)
        ? ts
        : [...ts, { id, type: "file", name, path: i.path, itemKey: i.key }],
    );
    setActive(id);
    setError("");
  }
  function openArchive(folder) {
    const id = "archive:" + folder.key;
    setTabs((ts) =>
      ts.some((t) => t.id === id)
        ? ts
        : [
            ...ts,
            {
              id,
              type: "archive",
              name: base(folder.path),
              folderKey: folder.key,
            },
          ],
    );
    setActive(id);
  }
  function navigate(folderKey) {
    setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, folderKey } : t)));
  }
  function change(d) {
    // An undo back to the saved text may need to replace an earlier preview.
    pendingPreviews.current.set(d.itemKey, d);
    setDocs((ds) => ({ ...ds, [d.itemKey]: d }));
  }
  async function preview(d) {
    await api.previewDocument(d.id, d.left, d.right);
    if (pendingPreviews.current.get(d.itemKey) === d)
      pendingPreviews.current.delete(d.itemKey);
  }
  async function flush(itemKey) {
    for (const d of pendingPreviews.current.values())
      if (itemKey === undefined || d.itemKey === itemKey) await preview(d);
  }
  async function save(d, side, as = false) {
    setBusy(true);
    setError("");
    try {
      await preview(d);
      const result = await api.saveDocument(d.id, side, as);
      if (result) {
        setDocs((ds) => ({ ...ds, [d.itemKey]: result.document }));
        setMessage(
          t(
            result.backup
              ? "已保存：{path}（已保留原文件备份）"
              : "已保存：{path}",
            { path: result.path },
          ),
        );
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function adoptWhole(from) {
    setBusy(true);
    setError("");
    try {
      await flush();
      const result = await api.adoptFile(reportId, item.key, from);
      if (result)
        setMessage(t("已整体替换并保留备份：{path}", { path: result.path }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function closeTab(id = active) {
    if (id === "overview") return;
    setTabs((ts) => {
      const index = ts.findIndex((t) => t.id === id),
        next = ts.filter((t) => t.id !== id);
      if (active === id)
        setActive(next[Math.max(0, index - 1)]?.id || "overview");
      return next;
    });
  }
  useEffect(() => {
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Tab") {
        e.preventDefault();
        const index = tabs.findIndex((t) => t.id === active);
        setActive(
          tabs[(index + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id,
        );
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "w") {
        e.preventDefault();
        closeTab();
      } else if (
        !multiple &&
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "b"
      ) {
        e.preventDefault();
        setShowNavigation((v) => !v);
      } else if (e.key === "F1") {
        e.preventDefault();
        setPanel("shortcuts");
      } else if (e.key === "Escape") setPanel(null);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [tabs, active, multiple]);
  const exportActions = useReportExport({
    report,
    item,
    disabled: busy || loading,
    setBusy,
    setMessage,
    setError,
    beforeExport: flush,
    dirty,
  });
  if (!report)
    return (
      <div className="diff-window">
        <Titlebar title={t("wiiMerge · 差分")} />
        <div className="detail-empty">
          {error ? t(error) : <LoaderCircle className="spin" />}
        </div>
      </div>
    );
  const panelTitle =
    panel === "info"
      ? t("比较信息")
      : panel === "warnings"
        ? t("归档提示")
        : t("快捷键");
  const summary = report.objectSummary || report.summary;
  const pasted = report.mode === "text";
  return (
    <div className="diff-window compact-workspace">
      <Titlebar title={t("wiiMerge · 差分工作区")} compact>
        <ActionMenu
          icon={Menu}
          label={t("工作区菜单")}
          items={[
            {
              label: t("差分一览"),
              icon: Archive,
              action: () => setActive("overview"),
            },
            { separator: true },
            ...exportActions.shortcuts,
            { separator: true },
            ...(!multiple
              ? [
                  {
                    label: t("显示差分导航"),
                    checked: showNavigation,
                    shortcut: "Ctrl+B",
                    action: () => setShowNavigation((v) => !v),
                  },
                  {
                    label: t("显示文字导航"),
                    checked: showTextNavigation,
                    action: () => setShowTextNavigation((v) => !v),
                  },
                ]
              : []),
            {
              label: t("比较信息"),
              icon: Info,
              action: () => setPanel("info"),
            },
            {
              label: t("归档提示"),
              icon: CircleAlert,
              disabled: !report.warnings?.length && !item?.warnings?.length,
              action: () => setPanel("warnings"),
            },
            {
              label: t("快捷键"),
              icon: Keyboard,
              shortcut: "F1",
              action: () => setPanel("shortcuts"),
            },
            { separator: true },
            {
              label: t("关闭当前标签"),
              icon: X,
              disabled: active === "overview",
              shortcut: "Ctrl+W",
              action: () => closeTab(),
            },
            {
              label: t("关闭其他标签"),
              disabled: tabs.length < 2,
              action: () =>
                setTabs((ts) =>
                  ts.filter((t) => t.id === active || t.id === "overview"),
                ),
            },
          ]}
        />
        <div
          className="document-tabs"
          role="tablist"
          aria-label={t("差分工作区标签")}
        >
          {tabs.map((tab) => {
            const name =
              tab.id === "overview"
                ? t("差分一览")
                : pasted && tab.type === "file"
                  ? t("文本比较")
                  : tab.name;
            return (
              <div
                key={tab.id}
                className={active === tab.id ? "active" : ""}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabContext({
                    id: tab.id,
                    anchor: {
                      x: e.clientX,
                      y: e.clientY,
                      focus: e.currentTarget.querySelector("button"),
                    },
                  });
                  setPanel(null);
                }}
              >
                <button
                  role="tab"
                  aria-selected={active === tab.id}
                  tabIndex={active === tab.id ? 0 : -1}
                  title={
                    (pasted ? undefined : tab.path) ||
                    report.folders?.find((f) => f.key === tab.folderKey)
                      ?.path ||
                    name
                  }
                  onClick={() => setActive(tab.id)}
                >
                  {tab.type === "archive" ? (
                    <Archive size={14} />
                  ) : (
                    <FileText size={14} />
                  )}
                  <span>{name}</span>
                  {docs[tab.itemKey] &&
                    (docs[tab.itemKey].left !== docs[tab.itemKey].savedLeft ||
                      docs[tab.itemKey].right !==
                        docs[tab.itemKey].savedRight) && (
                      <i className="tab-dirty" aria-label={t("未保存")} />
                    )}
                </button>
                {tab.id !== "overview" && (
                  <button
                    aria-label={t("关闭 {name}", { name })}
                    title={t("关闭标签 (Ctrl+W)")}
                    onClick={() => closeTab(tab.id)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </Titlebar>
      {tabContext && (
        <PopupMenu
          anchor={tabContext.anchor}
          label={t("标签快捷菜单")}
          onClose={() => setTabContext(null)}
          items={[
            {
              label: t("关闭标签"),
              icon: X,
              shortcut: "Ctrl+W",
              disabled: tabContext.id === "overview",
              action: () => closeTab(tabContext.id),
            },
            {
              label: t("关闭其他标签"),
              disabled: tabs.length < 2,
              action: () => {
                setActive(tabContext.id);
                setTabs((ts) =>
                  ts.filter(
                    (t) => t.id === tabContext.id || t.id === "overview",
                  ),
                );
              },
            },
            { separator: true },
            {
              label: t("返回差分一览"),
              icon: Archive,
              action: () => setActive("overview"),
            },
          ]}
        />
      )}
      <div
        className="workspace-commandbar"
        role="toolbar"
        aria-label={t("差分操作")}
      >
        <div className="workspace-active-tools" ref={setToolbarHost} />
        <div className="workspace-common-tools">
          {!multiple && item && !["text", "archive"].includes(item.type) && (
            <>
              <ToolButton
                icon={ArrowRight}
                label={t("整文件使用左边")}
                disabled={!canAdopt("left", "right")}
                onClick={() => adoptWhole("left")}
              />
              <ToolButton
                icon={ArrowLeft}
                label={t("整文件使用右边")}
                disabled={!canAdopt("right", "left")}
                onClick={() => adoptWhole("right")}
              />
            </>
          )}
          {!multiple &&
            tab.type === "file" &&
            (doc || ["text", "excel"].includes(item?.details?.kind)) && (
              <ToolButton
                icon={showNavigation ? PanelLeftClose : PanelLeftOpen}
                label={showNavigation ? t("隐藏差分导航") : t("显示差分导航")}
                shortcut="Ctrl+B"
                active={showNavigation}
                onClick={() => setShowNavigation((v) => !v)}
              />
            )}
          <ReportExport actions={exportActions} />
          {!!(report.warnings?.length || item?.warnings?.length) && (
            <ToolButton
              icon={CircleAlert}
              label={t("归档提示")}
              onClick={() => setPanel("warnings")}
            />
          )}
          <ToolButton
            icon={Info}
            label={t("比较信息")}
            onClick={() => setPanel("info")}
          />
          {dirty && (
            <i
              className="workspace-dirty"
              title={t("含未保存的合并内容")}
              aria-label={t("含未保存改动")}
            />
          )}
          {busy && (
            <LoaderCircle
              size={14}
              className="spin"
              aria-label={t("正在处理")}
            />
          )}
        </div>
      </div>
      {panel && (
        <div
          className="workspace-info-panel"
          role="dialog"
          aria-label={panelTitle}
        >
          <div className="workspace-panel-heading">
            <b>{panelTitle}</b>
            <ToolButton
              icon={X}
              label={t("关闭信息面板")}
              onClick={() => setPanel(null)}
            />
          </div>
          {panel === "info" ? (
            <>
              <dl>
                {multiple ? (
                  report.paths.map((filename, i) => (
                    <React.Fragment key={VERSION_LABELS[i]}>
                      <dt>{t("版本 {label}", { label: VERSION_LABELS[i] })}</dt>
                      <dd>{filename}</dd>
                      {item && (
                        <>
                          <dt>{t("当前文件")}</dt>
                          <dd>{item.versions[i]?.path ?? t("不存在")}</dd>
                        </>
                      )}
                    </React.Fragment>
                  ))
                ) : (
                  <>
                    <dt>{t("左侧")}</dt>
                    <dd>{pasted ? t(report.leftLabel) : report.leftLabel}</dd>
                    <dt>{t("右侧")}</dt>
                    <dd>{pasted ? t(report.rightLabel) : report.rightLabel}</dd>
                    <dt>{t("当前左侧文件")}</dt>
                    <dd>
                      {pasted && item
                        ? t(item.leftPath)
                        : item?.leftPath || "—"}
                    </dd>
                    <dt>{t("当前右侧文件")}</dt>
                    <dd>
                      {pasted && item
                        ? t(item.rightPath)
                        : item?.rightPath || "—"}
                    </dd>
                  </>
                )}
                <dt>{t("比较对象")}</dt>
                <dd>
                  {t("{total} 项 · 错误 {errors} 项", {
                    total: summary.total,
                    errors: summary.error,
                  })}
                </dd>
              </dl>
              <details>
                <summary>{t("比较规则")}</summary>
                <pre>{JSON.stringify(report.rules, null, 2)}</pre>
              </details>
              {multiple ? (
                <p>{t("多路比较支持查看和导出差分。")}</p>
              ) : (
                <p>
                  {t("保存会检查外部修改并保留备份；归档内容通过另存为保存。")}
                </p>
              )}
            </>
          ) : panel === "warnings" ? (
            <>
              <ArchiveWarnings warnings={report.warnings} />
              <ArchiveWarnings warnings={item?.warnings} entry />
            </>
          ) : (
            <dl className="shortcut-list">
              <dt>F7 / Shift+F7</dt>
              <dd>{t("下一处 / 上一处差异")}</dd>
              {!multiple && (
                <>
                  <dt>Alt+→ / Alt+←</dt>
                  <dd>{t("使用左边 / 使用右边")}</dd>
                  <dt>Ctrl+S</dt>
                  <dd>{t("保存当前选中侧")}</dd>
                  <dt>Ctrl+Shift+S</dt>
                  <dd>{t("当前侧另存为")}</dd>
                  <dt>Ctrl+B</dt>
                  <dd>{t("显示 / 隐藏差分导航")}</dd>
                </>
              )}
              <dt>Ctrl+Tab</dt>
              <dd>{t("下一个标签（加 Shift 反向）")}</dd>
              <dt>Ctrl+W</dt>
              <dd>{t("关闭当前标签")}</dd>
              <dt>F1</dt>
              <dd>{t("快捷键说明")}</dd>
            </dl>
          )}
        </div>
      )}
      {(error || message) && (
        <div
          className={`notice ${error ? "error-notice" : ""}`}
          role={error ? "alert" : "status"}
        >
          {error ? t(error) : message}
          <button
            aria-label={t("关闭通知")}
            onClick={() => {
              setError("");
              setMessage("");
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="diff-body">
        {tab.type === "archive" ? (
          <div className="archive-overview">
            <FolderOverview
              key={tab.id}
              compact
              toolbarHost={toolbarHost}
              report={report}
              folderKey={tab.folderKey}
              onNavigate={navigate}
              onOpenFile={openItem}
              onOpenArchive={openArchive}
              filter={filter}
              onFilter={setFilter}
            />
          </div>
        ) : loading ? (
          <div className="detail-empty" role="status">
            <LoaderCircle size={20} className="spin" />
            {t("正在读取差分明细…")}
          </div>
        ) : loadError || !item ? (
          <div className="detail-empty error-detail" role="alert">
            <CircleAlert size={32} />
            <p>{t(loadError || "该文件已不在当前比较结果中。")}</p>
            {loadError && (
              <button className="button secondary" onClick={retry}>
                {t("重试")}
              </button>
            )}
          </div>
        ) : item.type === "text" && doc ? (
          <TextEditor
            key={doc.id}
            doc={doc}
            pasted={pasted}
            change={change}
            save={save}
            busy={busy}
            toolbarHost={toolbarHost}
            showNavigation={showNavigation}
            showTextNavigation={showTextNavigation}
          />
        ) : (
          <div className="readonly-document">
            <div className="detail-panel">
              {multiple ? (
                <VersionDetail
                  key={item.key}
                  item={item}
                  toolbarHost={toolbarHost}
                />
              ) : (
                <ReadOnlyDetail
                  key={item.key}
                  item={item}
                  toolbarHost={toolbarHost}
                  showNavigation={showNavigation}
                  showTextNavigation={showTextNavigation}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// A summary object belongs to one specific report snapshot. Keying the
// selection by its identity prevents a late response from replacing a new
// selection or reusing detail rows after a refresh with the same file key.
function useSelectedItem(reportId, entry, doc, setDocs) {
  const [result, setResult] = useState(null);
  const pending = useRef(new WeakMap());
  const current = result?.entry === entry ? result : null;
  const edit = entry?.type === "text" && !entry.versions;
  const loading =
    !current && !entry?.error && (edit ? !doc : entry?.needsDetails);

  useEffect(() => {
    if (!loading) return;
    let active = true;
    // A tab can be selected again while its first IPC request is pending.
    const requests = pending.current;
    if (!requests.has(entry)) {
      const operation = edit
        ? api.openDocument(reportId, entry.key)
        : api.getItem(reportId, entry.key);
      requests.set(
        entry,
        operation.finally(() => requests.delete(entry)),
      );
    }
    requests
      .get(entry)
      .then((data) => {
        if (!active) return;
        if (edit) setDocs((previous) => ({ ...previous, [entry.key]: data }));
        else setResult({ entry, item: data });
      })
      .catch((e) => {
        if (active)
          setResult({ entry, error: e.message || "无法读取差分明细。" });
      });
    return () => {
      active = false;
    };
  }, [reportId, entry, edit, loading, setDocs]);

  return {
    item: current?.item ?? entry,
    loading,
    loadError: current?.error,
    retry: () => setResult(null),
  };
}

function TextEditor({
  doc,
  pasted,
  change,
  save,
  busy,
  toolbarHost,
  showNavigation,
  showTextNavigation,
}) {
  const [editing, setEditing] = useState(false),
    [side, setSide] = useState("right"),
    [history, setHistory] = useState([]),
    [context, setContext] = useState(null);
  const scroll = useRef(null),
    editors = useRef(null);
  const model = useMemo(() => {
    try {
      return textModel(doc.left, doc.right);
    } catch (e) {
      return { rows: [], hunks: [], error: e.message };
    }
  }, [doc.left, doc.right]);
  const navigation = useMemo(() => textNavigation(model), [model]);
  const selection = useMapSelection(navigation, 0);
  const { current, target, jump, step } = selection;
  const { start, end, previous, more } = useRowWindow(
    scroll,
    "data-merge-row",
    target,
    target?.position,
    model.rows.length,
    600,
    editing,
  );
  useLayoutEffect(() => {
    if (!editing || !target) return;
    const row = model.rows[target.position];
    const inputs = editors.current.querySelectorAll("textarea");
    [row.leftOffset, row.rightOffset].forEach((offset, i) => {
      const input = inputs[i];
      const height = parseFloat(getComputedStyle(input).lineHeight);
      input.scrollTop = (offset + 0.5) * height - input.clientHeight / 2;
    });
  }, [editing, target, model]);
  const positionAt = useMemo(
    () => (index) => {
      const row = model.rows[index];
      return (
        row && {
          mapStart: index,
          mapEnd: index + 1,
          leftStart: row.leftOffset,
          leftEnd: row.leftOffset + (row.leftLine ? 1 : 0),
          rightStart: row.rightOffset,
          rightEnd: row.rightOffset + (row.rightLine ? 1 : 0),
        }
      );
    },
    [model],
  );
  const viewport = useDiffViewport(scroll, {
    selector: "[data-merge-row]",
    attribute: "data-merge-row",
    positionAt,
    leftTotal: navigation.leftTotal,
    rightTotal: navigation.rightTotal,
    mapTotal: navigation.mapTotal,
    version: `${start}:${end}:${editing}`,
  });
  function adopt(from, index = current) {
    const h = model.hunks[index];
    if (!h) return;
    setHistory((hs) => [
      ...hs.slice(-19),
      { left: doc.left, right: doc.right },
    ]);
    change({ ...doc, ...adoptHunk(doc.left, doc.right, h, from) });
    setSide(from === "left" ? "right" : "left");
  }
  function undo() {
    if (!history.length) return;
    change({ ...doc, ...history[history.length - 1] });
    setHistory((h) => h.slice(0, -1));
  }
  useEffect(() => {
    const key = (e) => {
      if (e.key === "F7") {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        adopt("left");
      } else if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        adopt("right");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!busy) save(doc, side, e.shiftKey);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const leftLabel = pasted ? t(doc.sides.left.label) : doc.sides.left.label;
  const rightLabel = pasted ? t(doc.sides.right.label) : doc.sides.right.label;
  const firstRows = new Map(model.hunks.map((h, i) => [h.row, i]));
  return (
    <div className="text-document">
      <ToolbarSlot host={toolbarHost}>
        <ToolButton
          icon={ChevronUp}
          label={t("上一处差异")}
          shortcut="Shift+F7"
          disabled={!model.hunks.length}
          onClick={() => step(-1)}
        />
        <ToolButton
          icon={ChevronDown}
          label={t("下一处差异")}
          shortcut="F7"
          disabled={!model.hunks.length}
          onClick={() => step(1)}
        />
        <span className="workspace-tool-count">
          {model.hunks.length ? current + 1 : 0} / {model.hunks.length}
        </span>
        <span className="workspace-tool-separator" />
        <ToolButton
          icon={ArrowRight}
          label={t("使用左边")}
          shortcut="Alt+→"
          disabled={busy || current < 0}
          onClick={() => adopt("left")}
        />
        <ToolButton
          icon={ArrowLeft}
          label={t("使用右边")}
          shortcut="Alt+←"
          disabled={busy || current < 0}
          onClick={() => adopt("right")}
        />
        <ToolButton
          icon={RotateCcw}
          label={t("撤销合并")}
          disabled={busy || !history.length}
          onClick={undo}
        />
        <span className="workspace-tool-separator" />
        <select
          className="workspace-side-select"
          aria-label={t("保存目标侧")}
          value={side}
          onChange={(e) => setSide(e.target.value)}
        >
          <option value="left">{t("左侧")}</option>
          <option value="right">{t("右侧")}</option>
        </select>
        <ToolButton
          icon={Save}
          label={
            doc.sides[side].writable
              ? side === "left"
                ? t("保存左侧")
                : t("保存右侧")
              : side === "left"
                ? t("另存左侧")
                : t("另存右侧")
          }
          shortcut="Ctrl+S"
          disabled={
            busy ||
            (doc.sides[side].writable &&
              doc[side] === doc[side === "left" ? "savedLeft" : "savedRight"])
          }
          onClick={() => save(doc, side)}
        />
        <ToolButton
          icon={SquarePen}
          label={editing ? t("查看差分") : t("编辑文本")}
          active={editing}
          onClick={() => setEditing((v) => !v)}
        />
        <ActionMenu
          icon={MoreHorizontal}
          label={t("更多文件操作")}
          items={[
            {
              label: t("保存左侧"),
              disabled: busy,
              action: () => save(doc, "left"),
            },
            {
              label: t("保存右侧"),
              disabled: busy,
              action: () => save(doc, "right"),
            },
            {
              label: t("左侧另存为"),
              disabled: busy,
              action: () => save(doc, "left", true),
            },
            {
              label: t("右侧另存为"),
              disabled: busy,
              action: () => save(doc, "right", true),
            },
          ]}
        />
      </ToolbarSlot>
      {showNavigation && (
        <aside className="hunk-navigation">
          <b>
            {t("差分导航")} <span>{model.hunks.length}</span>
          </b>
          <DiffMap
            navigation={navigation}
            selection={selection}
            viewport={viewport}
          />
          <details className="text-navigation" hidden={!showTextNavigation}>
            <summary>{t("文本导航")}</summary>
            {model.hunks.map((h, i) => (
              <button
                className={current === i ? "active" : ""}
                key={i}
                onClick={() => jump(i)}
              >
                <strong>{navigation.ranges[i].label}</strong>
                <small>
                  {(
                    model.rows[h.row]?.left ||
                    model.rows[h.row]?.right ||
                    t("空行")
                  ).slice(0, 85)}
                </small>
              </button>
            ))}
          </details>
        </aside>
      )}
      <div
        className="editor-main"
        onPointerDown={(e) => {
          if (e.target.closest(".left-cell")) setSide("left");
          else if (e.target.closest(".right-cell")) setSide("right");
        }}
        onContextMenu={(e) => {
          if (e.target.closest("textarea")) return;
          e.preventDefault();
          const row = Number(
            e.target.closest("[data-merge-row]")?.dataset.mergeRow,
          );
          const index = model.hunks.findIndex(
            (h) => row >= h.row && row < h.endRow,
          );
          const targetSide = e.target.closest(".left-cell")
            ? "left"
            : e.target.closest(".right-cell")
              ? "right"
              : side;
          if (index >= 0) jump(index);
          setSide(targetSide);
          setContext({
            index: index >= 0 ? index : current,
            side: targetSide,
            anchor: { x: e.clientX, y: e.clientY, focus: e.currentTarget },
          });
        }}
      >
        {context && (
          <PopupMenu
            anchor={context.anchor}
            label={t("文本差分快捷菜单")}
            onClose={() => setContext(null)}
            items={[
              {
                label: t("使用左边"),
                icon: ArrowRight,
                shortcut: "Alt+→",
                disabled: busy || context.index < 0,
                action: () => adopt("left", context.index),
              },
              {
                label: t("使用右边"),
                icon: ArrowLeft,
                shortcut: "Alt+←",
                disabled: busy || context.index < 0,
                action: () => adopt("right", context.index),
              },
              {
                label: t("撤销合并"),
                icon: RotateCcw,
                disabled: busy || !history.length,
                action: undo,
              },
              { separator: true },
              {
                label: context.side === "left" ? t("保存左侧") : t("保存右侧"),
                icon: Save,
                shortcut: "Ctrl+S",
                disabled: busy,
                action: () => save(doc, context.side),
              },
              {
                label:
                  context.side === "left" ? t("左侧另存为") : t("右侧另存为"),
                disabled: busy,
                action: () => save(doc, context.side, true),
              },
            ]}
          />
        )}
        {model.error && (
          <div className="notice error-notice">{t(model.error)}</div>
        )}
        {editing ? (
          <div className="raw-editors" ref={editors}>
            {["left", "right"].map((s) => (
              <textarea
                key={s}
                aria-label={
                  s === "left" ? t("编辑左侧文本") : t("编辑右侧文本")
                }
                wrap="off"
                value={doc[s]}
                spellCheck={false}
                onFocus={() => setSide(s)}
                onChange={(e) => change({ ...doc, [s]: e.target.value })}
              />
            ))}
          </div>
        ) : (
          <div className="merge-scroll" ref={scroll}>
            {start > 0 && (
              <button className="load-more" onClick={previous}>
                {t("加载前面的行")}
              </button>
            )}
            <table className="merge-table">
              <colgroup>
                <col style={{ width: 42 }} />
                <col />
                <col style={{ width: 70 }} />
                <col style={{ width: 42 }} />
                <col />
              </colgroup>
              <thead className="merge-column-head">
                <tr>
                  <th colSpan={2}>
                    <button
                      className={side === "left" ? "active" : ""}
                      aria-label={t("选择左侧为保存目标")}
                      title={leftLabel}
                      onClick={() => setSide("left")}
                    >
                      A · {t("左侧")}{" "}
                      <span>
                        {base(leftLabel)} · {doc.sides.left.encoding}
                      </span>
                    </button>
                  </th>
                  <th />
                  <th colSpan={2}>
                    <button
                      className={side === "right" ? "active" : ""}
                      aria-label={t("选择右侧为保存目标")}
                      title={rightLabel}
                      onClick={() => setSide("right")}
                    >
                      B · {t("右侧")}{" "}
                      <span>
                        {base(rightLabel)} · {doc.sides.right.encoding}
                      </span>
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {model.rows.slice(start, end).map((r, offset) => {
                  const i = start + offset;
                  return (
                    <tr
                      key={i}
                      data-merge-row={i}
                      className={`${r.status} ${target?.position === i ? "focused-row" : ""} ${model.hunks[current] && i >= model.hunks[current].row && i < model.hunks[current].endRow ? "current-hunk" : ""}`}
                    >
                      <td className="line-number">{r.leftLine}</td>
                      <td
                        className={`left-cell ${r.left === null ? "missing" : ""}`}
                      >
                        {r.status === "changed" ? (
                          <CharacterDiff
                            left={r.left}
                            right={r.right}
                            side="left"
                          />
                        ) : (
                          r.left
                        )}
                      </td>
                      <td className="merge-gutter">
                        {firstRows.has(i) && (
                          <>
                            <button
                              title={t("使用左边的这个差分块")}
                              disabled={busy}
                              onClick={() => adopt("left", firstRows.get(i))}
                            >
                              <ArrowRight size={13} />
                            </button>
                            <button
                              title={t("使用右边的这个差分块")}
                              disabled={busy}
                              onClick={() => adopt("right", firstRows.get(i))}
                            >
                              <ArrowLeft size={13} />
                            </button>
                          </>
                        )}
                      </td>
                      <td className="line-number">{r.rightLine}</td>
                      <td
                        className={`right-cell ${r.right === null ? "missing" : ""}`}
                      >
                        {r.status === "changed" ? (
                          <CharacterDiff
                            left={r.left}
                            right={r.right}
                            side="right"
                          />
                        ) : (
                          r.right
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {model.rows.length > end && (
              <button className="load-more" onClick={more}>
                {t("继续加载（{end} / {total}）", {
                  end,
                  total: model.rows.length,
                })}
              </button>
            )}
            {!model.hunks.length && (
              <div className="editor-equal">
                {t("两侧内容一致")}
                {doc.left !== doc.savedLeft || doc.right !== doc.savedRight
                  ? ` · ${t("合并改动尚未保存")}`
                  : ""}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
