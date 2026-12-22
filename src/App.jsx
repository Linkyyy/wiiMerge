import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  ArrowLeftRight,
  ArrowRight,
  Braces,
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Download,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Files,
  Folder,
  FolderOpen,
  Info,
  LoaderCircle,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  X,
} from "lucide-react";
import { DEFAULT_RULES } from "../core/defaults.mjs";
import { PAIR_STATUSES, VERSION_STATUSES } from "../core/labels.mjs";
import { VERSION_LABELS } from "../core/inputs.mjs";

import { t, useLanguage } from "./i18n.js";
import ReportExport, { useReportExport } from "./ReportExport.jsx";
import Titlebar from "./Titlebar.jsx";
import { useToast } from "./WorkspaceControls.jsx";
import FolderOverview from "./FolderOverview.jsx";
import ArchiveWarnings from "./ArchiveWarnings.jsx";
const api = window.wiiMerge;
const MODES = [
  { id: "files", label: "文件比较", icon: Files },
  { id: "folders", label: "文件夹比较", icon: Folder },
  { id: "text", label: "文本比较", icon: FileText },
];
const SAMPLE_LEFT =
  '{\n  "name": "wiiMerge",\n  "version": "1.0.0",\n  "features": ["text", "files"],\n  "theme": "light"\n}\n';
const SAMPLE_RIGHT =
  '{\n  "name": "wiiMerge",\n  "version": "2.0.0",\n  "features": ["text", "files", "excel"],\n  "theme": "light",\n  "export": true\n}\n';
const basename = (path) => path?.split(/[\\/]/).filter(Boolean).pop() ?? "";
function IconButton({ icon: Icon, title, ...props }) {
  return (
    <button className="icon-button" title={title} aria-label={title} {...props}>
      <Icon size={16} />
    </button>
  );
}
export default function App() {
  useLanguage();
  const [mode, setMode] = useState("files");
  const [inputCount, setInputCount] = useState(2);
  const [paths, setPaths] = useState({ files: [], folders: [] });
  const [texts, setTexts] = useState({ left: "", right: "" });
  const [rules, setRules] = useState(structuredClone(DEFAULT_RULES));
  const [rulesOpen, setRulesOpen] = useState(false);
  const [report, setReport] = useState(null),
    [signature, setSignature] = useState("");
  const [folderKey, setFolderKey] = useState(null),
    [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(false),
    [exporting, setExporting] = useState(false),
    [progress, setProgress] = useState(null);
  const [error, setError] = useState(""),
    [toast, setToast] = useToast();
  const [editText, setEditText] = useState(true);
  const selectedPaths = VERSION_LABELS.slice(0, inputCount).map(
    (_, i) => paths[mode]?.[i] ?? "",
  );
  const currentInput = mode === "text" ? texts : { paths: selectedPaths };
  const currentSignature = JSON.stringify({
    mode,
    input: currentInput,
    rules,
  });
  const stale = !!report && currentSignature !== signature;
  const canCompare = mode === "text" || selectedPaths.every(Boolean);

  useEffect(() => {
    if (api) {
      api
        .loadRules()
        .then(setRules)
        .catch((e) => setError(e.message));
      return api.onProgress((value) => {
        if (value.reportUpdated)
          setReport((previous) =>
            previous?.id === value.reportUpdated.id
              ? value.reportUpdated
              : previous,
          );
        else if (value.phase !== "export") setProgress(value);
      });
    }
  }, []);
  const notifyError = (e) =>
    setError(
      String(e.message ?? e).replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        "",
      ),
    );
  const exportActions = useReportExport({
    report,
    disabled: stale || busy || exporting,
    setBusy: setExporting,
    setMessage: setToast,
    setError: notifyError,
  });
  const choose = async (index) => {
    if (!api) {
      setError("请在桌面应用中选择本地文件。开发启动命令：npm run dev");
      return;
    }
    try {
      const result = await api.choosePath(
        mode === "folders" ? "folder" : "file",
      );
      if (result) {
        setPaths((previous) => {
          const next = [...previous[mode]];
          next[index] = result;
          return { ...previous, [mode]: next };
        });
        setError("");
      }
    } catch (e) {
      notifyError(e);
    }
  };
  const drop = async (event, index) => {
    event.preventDefault();
    if (!api || busy) return;
    const files = [...event.dataTransfer.files];
    if (!files.length) return;
    try {
      if (files.length > VERSION_LABELS.length)
        throw new Error("一次最多拖入四个文件或文件夹");
      const selected = api.droppedPaths
        ? await api.droppedPaths(files)
        : await Promise.all(files.map((file) => api.droppedPath(file)));
      const kind = selected[0].kind;
      if (selected.some((entry) => entry.kind !== kind))
        throw new Error("请一次拖入同类路径");
      const nextMode = kind === "folder" ? "folders" : "files";
      const start = selected.length === 1 ? index : 0;
      setMode(nextMode);
      setInputCount((count) => Math.max(count, selected.length));
      setPaths((previous) => {
        const next = [...previous[nextMode]];
        selected.forEach((entry, i) => {
          next[start + i] = entry.path;
        });
        return { ...previous, [nextMode]: next };
      });
      setError("");
    } catch (e) {
      notifyError(e);
    }
  };

  const run = useCallback(async () => {
    if (busy || exporting || !canCompare) return;
    if (!api) {
      setError("浏览器仅用于界面预览，请运行 npm run dev 启动桌面应用后比较。");
      return;
    }
    setBusy(true);
    setSignature("");
    setError("");
    setProgress({ message: "准备比较…" });
    try {
      const result = await api.compare({ mode, ...currentInput, rules });
      setReport(result);
      setSignature(currentSignature);
      setFilter("all");
      setFolderKey(null);
      setEditText(false);
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }, [
    busy,
    exporting,
    canCompare,
    mode,
    currentInput,
    rules,
    currentSignature,
  ]);
  useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        run();
      }
      if (e.key === "Escape") setRulesOpen(false);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [run]);
  const swap = () => {
    if (mode === "text") setTexts((p) => ({ left: p.right, right: p.left }));
    else
      setPaths((p) => {
        const [left, right, ...rest] = p[mode];
        return { ...p, [mode]: [right, left, ...rest] };
      });
  };
  const activeRules =
    [
      rules.ignoreCase,
      rules.ignoreBlankLines,
      rules.whitespace !== "none",
      rules.pathIgnoreCase,
      rules.encoding !== "auto",
      !!rules.excelKeyColumns,
      !rules.excelFormulas,
    ].filter(Boolean).length +
    rules.ignoreLines.length +
    rules.replacements.length +
    rules.pathReplacements.length;

  return (
    <div
      className={`app-shell ${report ? "has-results" : ""}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        if (!e.defaultPrevented) drop(e, 0);
      }}
    >
      <Titlebar>
        <button
          className="button subtle"
          disabled={busy || exporting}
          onClick={() => setRulesOpen(true)}
        >
          <Settings2 size={15} />
          {t("比较规则")}
          {activeRules > 0 && <span className="counter">{activeRules}</span>}
        </button>
      </Titlebar>
      <main className="main-layout">
        <section className="workspace-top">
          <div className="workspace-heading">
            <div>
              <div className="eyebrow">{t("比较工作区")}</div>
              <h1>
                {t("让每一处差异，都清晰可见")}
                <span>。</span>
              </h1>
              <p>{t("从一行文本到整个文件夹，用同一套规则发现不同。")}</p>
            </div>
            <div className="format-badges">
              <span>TXT</span>
              <span>XLSX</span>
              <span>ZIP</span>
              <span>WAR / JAR</span>
            </div>
          </div>
          <div className="mode-row">
            <div
              className="mode-tabs"
              role="tablist"
              aria-label={t("比较模式")}
            >
              {MODES.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={mode === id}
                  disabled={busy || exporting}
                  className={mode === id ? "active" : ""}
                  onClick={() => {
                    setMode(id);
                    setReport(null);
                    setError("");
                    setEditText(true);
                  }}
                >
                  <Icon size={16} />
                  {t(label)}
                </button>
              ))}
            </div>
            <div className="mode-controls">
              {mode !== "text" && (
                <label className="input-count">
                  {t("比较数量")}
                  <select
                    value={inputCount}
                    disabled={busy || exporting}
                    onChange={(e) => setInputCount(Number(e.target.value))}
                  >
                    {[2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {t("{n} 路", { n })}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="keyboard-hint">
                <kbd>Ctrl</kbd>
                <span>+</span>
                <kbd>Enter</kbd> {t("开始比较")}
              </div>
            </div>
          </div>
          <div
            className={`input-workspace ${mode === "text" ? "text-input-workspace" : ""}`}
          >
            {mode === "text" ? (
              <>
                <div className="text-input-header">
                  <span>
                    <Braces size={16} />
                    {t("粘贴文本，立即比较")}
                  </span>
                  <div>
                    <button
                      disabled={busy}
                      className="text-button"
                      onClick={() => {
                        setTexts({ left: SAMPLE_LEFT, right: SAMPLE_RIGHT });
                        setEditText(true);
                      }}
                    >
                      {t("载入示例")}
                    </button>
                    <button
                      className="text-button"
                      onClick={() => setEditText((v) => !v)}
                    >
                      {!report || editText ? t("收起输入") : t("编辑文本")}
                    </button>
                  </div>
                </div>
                {(!report || editText) && (
                  <div className="text-editors">
                    {["left", "right"].map((side, i) => (
                      <div className="text-editor" key={side}>
                        <label htmlFor={`text-${side}`}>
                          <span className={`side-tag ${side}`}>
                            {i === 0 ? "A" : "B"}
                          </span>
                          {i === 0
                            ? t("左侧 · 原始文本")
                            : t("右侧 · 对比文本")}
                          <span>
                            {t("{n} 字符", {
                              n: texts[side].length.toLocaleString(),
                            })}
                          </span>
                        </label>
                        <textarea
                          id={`text-${side}`}
                          disabled={busy}
                          spellCheck={false}
                          placeholder={
                            i === 0
                              ? t("在此粘贴原始文本…")
                              : t("在此粘贴需要对比的文本…")
                          }
                          value={texts[side]}
                          onChange={(e) =>
                            setTexts((p) => ({ ...p, [side]: e.target.value }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div
                className={`path-inputs ${inputCount > 2 ? "multi-path-inputs" : ""}`}
              >
                {selectedPaths.map((filename, i) => (
                  <React.Fragment key={VERSION_LABELS[i]}>
                    {inputCount === 2 && i === 1 && (
                      <IconButton
                        icon={ArrowLeftRight}
                        title={t("交换左右输入")}
                        disabled={busy}
                        onClick={swap}
                      />
                    )}
                    <div
                      className="path-card"
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => drop(e, i)}
                    >
                      <div className="path-label">
                        {inputCount > 2 && t("版本")}
                        <span
                          className="side-tag"
                          data-version={VERSION_LABELS[i]}
                        >
                          {VERSION_LABELS[i]}
                        </span>
                        {inputCount === 2 &&
                          (i === 0
                            ? t("左侧 · 原始版本")
                            : t("右侧 · 对比版本"))}
                      </div>
                      <div className="path-field">
                        <FolderOpen size={18} />
                        <input
                          aria-label={
                            inputCount > 2
                              ? t("版本 {version} 路径", {
                                  version: VERSION_LABELS[i],
                                })
                              : i === 0
                                ? t("左侧路径")
                                : t("右侧路径")
                          }
                          readOnly
                          title={filename}
                          value={filename}
                          placeholder={
                            mode === "folders"
                              ? t("选择或拖入文件夹…")
                              : t("选择或拖入文件、ZIP / WAR / JAR…")
                          }
                          onClick={() => !busy && choose(i)}
                        />
                        <button
                          className="browse-button"
                          disabled={busy}
                          onClick={() => choose(i)}
                        >
                          {mode === "folders" ? t("选择文件夹") : t("选择文件")}
                        </button>
                      </div>
                    </div>
                  </React.Fragment>
                ))}
              </div>
            )}
            <div className="input-actions">
              <div className="active-rules">
                <SlidersHorizontal size={14} />
                <span>
                  {activeRules
                    ? t("{n} 项自定义匹配规则", { n: activeRules })
                    : t("标准比较规则")}
                </span>
                <span className="separator">·</span>
                <span>
                  {mode === "text"
                    ? t("统一换行符")
                    : t("已排除 {n} 类路径", { n: rules.exclude.length })}
                </span>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => setRulesOpen(true)}
                >
                  {t("配置")}
                  <ChevronRight size={13} />
                </button>
              </div>
              <div className="action-buttons">
                {mode === "text" && (
                  <IconButton
                    icon={ArrowDownUp}
                    title={t("交换左右文本")}
                    disabled={busy}
                    onClick={swap}
                  />
                )}
                {busy ? (
                  <button
                    className="button cancel-button"
                    onClick={() => api.cancel()}
                  >
                    <X size={16} />
                    {t("取消比较")}
                  </button>
                ) : (
                  <button
                    className="button primary"
                    disabled={!canCompare || exporting}
                    onClick={run}
                  >
                    <Play size={15} fill="currentColor" />
                    {t("开始比较")}
                    <ArrowRight size={15} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
        {!api && (
          <div className="notice">
            <Info size={16} />
            {t("当前是浏览器界面预览，完整功能请使用 Electron 桌面端。")}
          </div>
        )}
        {error && (
          <div role="alert" className="notice error-notice">
            <CircleAlert size={17} />
            <span>{t(error)}</span>
            <IconButton
              icon={X}
              title={t("关闭错误提示")}
              onClick={() => setError("")}
            />
          </div>
        )}
        {busy && (
          <div className="notice progress-notice" role="status">
            <LoaderCircle className="spin" size={16} />
            <span>{t(progress?.message || "")}</span>
            {progress?.total > 0 && (
              <span>
                {progress.completed} / {progress.total}
              </span>
            )}
          </div>
        )}
        {report ? (
          <section className={`results-section ${busy ? "is-busy" : ""}`}>
            <div className="results-heading">
              <div>
                <h2>
                  {t("比较结果")}{" "}
                  <span className="result-count">
                    {(report.objectSummary || report.summary).total}
                  </span>
                </h2>
                <span className={`result-status ${stale ? "stale" : ""}`}>
                  {stale ? (
                    <>
                      <CircleAlert size={13} />
                      {t("输入或规则已更改，请重新比较")}
                    </>
                  ) : (
                    <>
                      <CheckCheck size={14} />
                      {(report.objectSummary || report.summary).error
                        ? t("比较完成，部分条目未能读取")
                        : t("比较完成")}
                      <span>
                        ·{" "}
                        {t("{n} 秒", {
                          n: (report.durationMs / 1000).toFixed(2),
                        })}
                      </span>
                    </>
                  )}
                </span>
              </div>
              <ReportExport actions={exportActions} />
            </div>
            <ArchiveWarnings warnings={report.warnings} />
            <div className="summary-strip">
              {[
                { key: "changed", icon: ArrowLeftRight },
                ...(report.paths
                  ? [{ key: "missing", icon: Minus }]
                  : [
                      { key: "added", icon: Plus },
                      { key: "removed", icon: Minus },
                    ]),
                { key: "equal", icon: Check },
                ...((report.objectSummary || report.summary).error
                  ? [{ key: "error", icon: CircleAlert }]
                  : []),
              ].map(({ key, icon: Icon }) => (
                <button
                  key={key}
                  className={`summary-stat ${key} ${filter === key ? "selected" : ""}`}
                  onClick={() => setFilter((v) => (v === key ? "all" : key))}
                >
                  <span className="stat-icon">
                    <Icon size={16} />
                  </span>
                  <span>
                    {t((report.paths ? VERSION_STATUSES : PAIR_STATUSES)[key])}
                  </span>
                  <b>{(report.objectSummary || report.summary)[key]}</b>
                </button>
              ))}
            </div>
            <div className="result-workspace overview-workspace">
              <div className="comparison-overview archive-overview">
                <FolderOverview
                  key={report.id}
                  report={report}
                  folderKey={folderKey}
                  onNavigate={setFolderKey}
                  filter={filter}
                  onFilter={setFilter}
                  onOpenFile={(item) =>
                    api.openDiff?.({ reportId: report.id, itemKey: item.key })
                  }
                  extra={
                    <button
                      className="button primary"
                      onClick={() =>
                        api.openDiff?.({ reportId: report.id, folderKey })
                      }
                    >
                      {t("打开独立差分窗口")}
                    </button>
                  }
                />
              </div>
            </div>
          </section>
        ) : (
          <EmptyState
            mode={mode}
            inputCount={inputCount}
            onSample={() => {
              setMode("text");
              setTexts({ left: SAMPLE_LEFT, right: SAMPLE_RIGHT });
            }}
          />
        )}
      </main>
      <footer className="app-footer">
        <span>
          <i className="ready-dot" />
          {busy ? t("正在比较") : t("就绪")}
          <span className="footer-divider">/</span>
          {t("本地差异引擎")}
        </span>
        <span>
          {t("本地比较，合并后手动保存")}
          <ShieldCheck size={13} />
          <span className="footer-divider">·</span>
          {t("Windows 优先")}
        </span>
      </footer>
      {rulesOpen && (
        <RulesPanel
          initial={rules}
          onClose={() => setRulesOpen(false)}
          onApply={async (next) => {
            if (!api) throw new Error("规则保存需要在桌面端完成");
            const saved = await api.saveRules(next);
            setRules(saved);
            setToast(t("比较规则已保存，将应用于下一次比较"));
            setRulesOpen(false);
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <CheckCheck size={18} />
          <span>{toast}</span>
          <IconButton
            icon={X}
            title={t("关闭通知")}
            onClick={() => setToast("")}
          />
        </div>
      )}
    </div>
  );
}

function EmptyState({ mode, inputCount, onSample }) {
  return (
    <section className="empty-state">
      <div className="empty-pattern">
        <div className="empty-file left-file">
          <FileText size={35} />
          <span />
          <span />
          <span />
        </div>
        <div className="empty-compare">
          <ArrowLeftRight size={23} />
        </div>
        <div className="empty-file right-file">
          <FileText size={35} />
          <span />
          <span />
          <span />
        </div>
      </div>
      <h2>{t("好奇不同，从这里开始")}</h2>
      <p>
        {mode === "text"
          ? t("在上方粘贴两段文本，开始你的第一次比较。")
          : t(
              mode === "folders"
                ? "选择或拖入 {n} 个文件夹开始比较。"
                : "选择或拖入 {n} 个文件开始比较。",
              { n: inputCount },
            )}
      </p>
      <button className="text-button sample-link" onClick={onSample}>
        {t("用一段示例体验文本比较")}
        <ArrowRight size={15} />
      </button>
      <div className="capability-grid">
        {[
          {
            icon: FileCode2,
            title: t("文本与代码"),
            body: t("字符差异 · .class 自动反编译"),
          },
          {
            icon: FileSpreadsheet,
            title: t("Excel 工作簿"),
            body: t("单元格差异 · 主键行匹配"),
          },
          {
            icon: FileArchive,
            title: t("归档与文件夹"),
            body: t("ZIP / WAR / JAR · 嵌套展开"),
          },
          {
            icon: Download,
            title: t("分享比较结果"),
            body: t("导出 HTML / Excel 报告"),
          },
        ].map(({ icon: Icon, title, body }) => (
          <div className="capability" key={title}>
            <Icon size={20} />
            <b>{title}</b>
            <small>{body}</small>
          </div>
        ))}
      </div>
      <div className="privacy-note">
        <ShieldCheck size={13} />
        {t("所有内容均在本地处理，无需账号，无需上传。")}
      </div>
    </section>
  );
}

function RulesPanel({ initial, onClose, onApply }) {
  const [draft, setDraft] = useState(structuredClone(initial)),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false);
  const panel = useRef(null);
  const update = (name, value) => setDraft((d) => ({ ...d, [name]: value }));
  const cleanedDraft = () => ({
    ...draft,
    ignoreLines: draft.ignoreLines.filter((s) => s.trim()),
    exclude: draft.exclude.filter((s) => s.trim()),
  });
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.querySelector("button")?.focus();
    const trap = (e) => {
      if (e.key !== "Tab") return;
      const focusable = [
        ...panel.current.querySelectorAll(
          'button:not(:disabled), input:not(:disabled), select, textarea, [tabindex="0"]',
        ),
      ];
      if (e.shiftKey && document.activeElement === focusable[0]) {
        e.preventDefault();
        focusable.at(-1)?.focus();
      }
      if (!e.shiftKey && document.activeElement === focusable.at(-1)) {
        e.preventDefault();
        focusable[0]?.focus();
      }
    };
    const node = panel.current;
    node.addEventListener("keydown", trap);
    return () => {
      node.removeEventListener("keydown", trap);
      previous?.focus();
    };
  }, []);
  const perform = async (task) => {
    setError("");
    setSaving(true);
    try {
      await task();
    } catch (e) {
      setError(
        e.message.replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <section
        ref={panel}
        className="rules-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rules-title"
      >
        <header className="rules-header">
          <div>
            <span className="eyebrow">{t("自定义比较")}</span>
            <h2 id="rules-title">
              <Settings2 size={21} />
              {t("比较规则")}
            </h2>
            <p>{t("减少噪声，只关注真正重要的变化。")}</p>
          </div>
          <IconButton
            icon={X}
            title={t("关闭规则")}
            disabled={saving}
            onClick={onClose}
          />
        </header>
        <div className="rules-body">
          <section className="rule-section">
            <h3>
              <FileText size={16} />
              {t("文本匹配")}
            </h3>
            <div className="two-fields">
              <label className="form-field">
                {t("空白字符")}
                <select
                  value={draft.whitespace}
                  onChange={(e) => update("whitespace", e.target.value)}
                >
                  <option value="none">{t("保留全部空白")}</option>
                  <option value="trim">{t("忽略行首 / 行尾空白")}</option>
                  <option value="all">{t("忽略所有空白")}</option>
                </select>
              </label>
              <label className="form-field">
                {t("文本编码")}
                <select
                  value={draft.encoding}
                  onChange={(e) => update("encoding", e.target.value)}
                >
                  <option value="auto">{t("自动（UTF-8 / BOM）")}</option>
                  <option value="utf8">UTF-8</option>
                  <option value="gb18030">GB18030 / GBK</option>
                  <option value="utf16le">UTF-16 LE</option>
                </select>
              </label>
            </div>
            <label className="toggle-row">
              <span>
                <b>{t("反编译 Java Class")}</b>
                <small>
                  {t(
                    "将 .class 转成只读 Java 文本再比较，支持 JAR / WAR 内的类。关闭后比较原始字节。",
                  )}
                </small>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={draft.decompileClass}
                onChange={(e) => update("decompileClass", e.target.checked)}
              />
            </label>
            <label className="toggle-row">
              <span>
                <b>{t("忽略大小写")}</b>
                <small>{t("例如 Hello 与 hello 视为一致")}</small>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={draft.ignoreCase}
                onChange={(e) => update("ignoreCase", e.target.checked)}
              />
            </label>
            <label className="toggle-row">
              <span>
                <b>{t("忽略空白行")}</b>
                <small>{t("不比较空行及仅包含空白的行")}</small>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={draft.ignoreBlankLines}
                onChange={(e) => update("ignoreBlankLines", e.target.checked)}
              />
            </label>
            <label className="form-field">
              {t("忽略匹配的整行")}
              <small>
                {t("每行一个正则表达式，不带 / 分隔符；在原始行上匹配。")}
              </small>
              <textarea
                className="rule-code"
                placeholder={"^\\s*//\n^# Generated at:"}
                value={draft.ignoreLines.join("\n")}
                onChange={(e) =>
                  update("ignoreLines", e.target.value.split("\n"))
                }
              />
            </label>
            <ReplacementEditor
              title={t("内容替换规则")}
              description={t(
                "比较前在两侧执行；例如把时间戳替换为空，报告保留原文。",
              )}
              value={draft.replacements}
              onChange={(value) => update("replacements", value)}
            />
          </section>
          <section className="rule-section">
            <h3>
              <Folder size={16} />
              {t("文件夹与归档")}
            </h3>
            <label className="toggle-row">
              <span>
                <b>{t("路径不区分大小写")}</b>
                <small>
                  {t("匹配 Readme.txt 与 README.txt；重名冲突会报错")}
                </small>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={draft.pathIgnoreCase}
                onChange={(e) => update("pathIgnoreCase", e.target.checked)}
              />
            </label>
            <label className="form-field">
              {t("排除路径")}
              <small>
                {t("每行一个 Glob；支持 **、*、?。目录及其子项一并排除。")}
              </small>
              <textarea
                className="rule-code"
                value={draft.exclude.join("\n")}
                onChange={(e) => update("exclude", e.target.value.split("\n"))}
                placeholder={"**/.git/**\n**/node_modules/**\n**/*.log"}
              />
            </label>
            <ReplacementEditor
              title={t("路径匹配规则")}
              description={t(
                "对相对路径做正则替换后再配对，例如忽略文件名中的版本号。",
              )}
              value={draft.pathReplacements}
              onChange={(value) => update("pathReplacements", value)}
            />
          </section>
          <section className="rule-section">
            <h3>
              <FileSpreadsheet size={16} />
              {t("Excel 工作簿")}
            </h3>
            <label className="form-field">
              {t("主键列（可选）")}
              <small>
                {t(
                  "留空按行列位置比较。填写 A 或 A,B 后，第 1 行视为表头，其余行按主键匹配，不受行顺序影响。空主键或重复主键会报错。",
                )}
              </small>
              <input
                value={draft.excelKeyColumns}
                onChange={(e) => update("excelKeyColumns", e.target.value)}
                placeholder={t("例如 A 或 A,B")}
              />
            </label>
            <label className="toggle-row">
              <span>
                <b>{t("比较公式表达式")}</b>
                <small>
                  {t("关闭后比较文件中缓存的计算值；不会重新计算公式")}
                </small>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={draft.excelFormulas}
                onChange={(e) => update("excelFormulas", e.target.checked)}
              />
            </label>
            <div className="rule-help">
              <Info size={15} />
              <p>
                {t(
                  "支持 .xls / .xlsx / .xlsm 的单元格内容和跨格式比较。 样式、图表、宏及合并布局不参与比较。归档支持 ZIP、WAR、JAR，暂不支持 RAR、7z 或加密文件。",
                )}
              </p>
            </div>
          </section>
          <div className="rules-transfer">
            <button
              className="button secondary"
              disabled={saving || !api}
              onClick={() =>
                perform(async () => {
                  const value = await api.importRules();
                  if (value) setDraft(value);
                })
              }
            >
              <Upload size={14} />
              {t("导入 JSON")}
            </button>
            <button
              className="button secondary"
              disabled={saving || !api}
              onClick={() => perform(() => api.exportRules(cleanedDraft()))}
            >
              <Download size={14} />
              {t("导出 JSON")}
            </button>
            <button
              className="text-button"
              disabled={saving}
              onClick={() => setDraft(structuredClone(DEFAULT_RULES))}
            >
              <RotateCcw size={14} />
              {t("恢复默认")}
            </button>
          </div>
          {error && (
            <div role="alert" className="notice error-notice">
              <CircleAlert size={16} />
              {t(error)}
            </div>
          )}
        </div>
        <footer className="rules-footer">
          <span>{t("保存至本机 · 下次启动自动恢复")}</span>
          <div>
            <button
              className="button secondary"
              disabled={saving}
              onClick={onClose}
            >
              {t("取消")}
            </button>
            <button
              className="button primary"
              disabled={saving}
              onClick={() => perform(() => onApply(cleanedDraft()))}
            >
              {saving ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Check size={15} />
              )}
              {t("保存规则")}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

function ReplacementEditor({ title, description, value, onChange }) {
  return (
    <div className="replacement-editor">
      <div className="replacement-heading">
        <b>{title}</b>
        <button
          className="text-button"
          disabled={value.length >= 20}
          onClick={() => onChange([...value, { pattern: "", replacement: "" }])}
        >
          <Plus size={13} />
          {t("添加")}
        </button>
      </div>
      <small>{description}</small>
      {value.map((r, index) => (
        <div className="replacement-row" key={index}>
          <input
            aria-label={t("{title}正则 {n}", { title, n: index + 1 })}
            placeholder={t("正则表达式，如 v\\d+")}
            value={r.pattern}
            onChange={(e) =>
              onChange(
                value.map((r, i) =>
                  i === index ? { ...r, pattern: e.target.value } : r,
                ),
              )
            }
          />
          <ArrowRight size={13} />
          <input
            aria-label={t("{title}替换值 {n}", { title, n: index + 1 })}
            placeholder={t("替换为（可留空）")}
            value={r.replacement}
            onChange={(e) =>
              onChange(
                value.map((r, i) =>
                  i === index ? { ...r, replacement: e.target.value } : r,
                ),
              )
            }
          />
          <IconButton
            icon={X}
            title={t("删除替换规则")}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
          />
        </div>
      ))}
    </div>
  );
}
