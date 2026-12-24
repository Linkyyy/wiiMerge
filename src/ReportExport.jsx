import React, { useEffect, useRef, useState } from "react";
import { t, useLanguage } from "./i18n.js";
import { createPortal } from "react-dom";
import {
  Download,
  FileCode2,
  FileSpreadsheet,
  LoaderCircle,
  X,
} from "lucide-react";

const formats = [
  {
    value: "xlsx",
    label: "Excel",
    icon: FileSpreadsheet,
    perFile: "每个文件一个工作表",
  },
  {
    value: "html",
    label: "HTML",
    icon: FileCode2,
    perFile: "每个文件一个网页",
  },
];
const scopes = [
  { value: "full", label: "一览和明细" },
  { value: "overview", label: "仅差分一览" },
  { value: "file", label: "当前文件" },
];

// Toolbar shortcuts and the workspace menu always open the same settings.
export function useReportExport(options) {
  const [initialFormat, open] = useState(null);
  const shortcuts = formats.map(({ value, label, icon }) => ({
    name: label,
    label: t("{format} 报告", { format: label }),
    icon,
    action: () => open(value),
    disabled: options.disabled,
  }));
  return {
    shortcuts,
    dialog: initialFormat && (
      <ExportDialog
        {...options}
        initialFormat={initialFormat}
        onClose={() => open(null)}
      />
    ),
  };
}

export default function ReportExport({ actions }) {
  const { shortcuts, dialog } = actions;
  return (
    <>
      <div
        className="report-export"
        role="group"
        aria-label={t("导出比较报告")}
      >
        <button
          className="report-format report-label"
          type="button"
          aria-label={t("导出报告")}
          aria-haspopup="dialog"
          title={t("导出报告")}
          disabled={shortcuts[0].disabled}
          onClick={shortcuts[0].action}
        >
          <Download size={15} />
          <span>{t("导出")}</span>
        </button>
        {shortcuts.map(({ name, icon: Icon, label, action, disabled }) => (
          <button
            key={name}
            type="button"
            aria-label={t("导出 {report}", { report: label })}
            aria-haspopup="dialog"
            title={t("导出 {report}", { report: label })}
            className="report-format"
            disabled={disabled}
            onClick={action}
          >
            <Icon size={15} className={`report-${name.toLowerCase()}`} />
            <span>{name}</span>
          </button>
        ))}
      </div>
      {dialog}
    </>
  );
}

function ChoiceGroup({ title, name, value, options, onChange, children }) {
  return (
    <fieldset>
      <legend>{title}</legend>
      <div className="export-choices">
        {options.map(({ value: id, label, icon: Icon, disabled }) => (
          <label key={id}>
            <input
              type="radio"
              name={name}
              aria-label={t(label)}
              value={id}
              checked={value === id}
              disabled={disabled}
              onChange={() => onChange(id)}
            />
            {Icon && (
              <Icon size={16} className={`report-${label.toLowerCase()}`} />
            )}
            {t(label)}
          </label>
        ))}
      </div>
      {children}
    </fieldset>
  );
}

function ExportForm({
  report,
  item,
  initialFormat,
  dirty,
  disabled,
  onSubmit,
  onClose,
}) {
  const language = useLanguage();
  const [format, setFormat] = useState(initialFormat),
    [scope, setScope] = useState("full"),
    [layout, setLayout] = useState("combined"),
    [excludeEqual, setExcludeEqual] = useState(false),
    [equalSheets, setEqualSheets] = useState(false),
    [reviewColumns, setReviewColumns] = useState(false),
    [summaryRow, setSummaryRow] = useState(false),
    [lines, setLines] = useState("changes");
  const split = scope === "full" && layout === "per-file",
    excel = format === "xlsx",
    includeEqualSheets = excel && split && !excludeEqual && equalSheets,
    changesRequired = excel && !split,
    single = scope === "file",
    count = single
      ? 1
      : report.summary.total - (excludeEqual ? report.summary.equal : 0);
  function layoutHint() {
    if (!excel)
      return split
        ? t("保存 .html 一览页，并在同级目录创建明细文件夹。分享时请一并发送。")
        : t("所有内容保存到一个 HTML 网页，方便分享。");
    if (!split) return t("按差分类别汇总到同一工作簿，适合大量文件。");
    if (excludeEqual) return t("已选择「仅差异文件」，一致文件不会导出。");
    if (!includeEqualSheets)
      return t("一致文件不单独建表。点击文件清单中带链接的文件名查看明细。");
    return lines === "changes"
      ? t("要查看一致文件的文本或 Java 内容，请选择「包含一致行」。")
      : t("点击文件清单中带链接的文件名查看明细。");
  }
  const submit = (event) => {
    event.preventDefault();
    if (disabled || (single && !item)) return;
    onSubmit(
      format,
      scope,
      single ? item.key : undefined,
      split ? "per-file" : "combined",
      {
        language,
        excludeEqual: !single && excludeEqual,
        includeEqualSheets,
        changesOnly: changesRequired || lines === "changes",
        reviewColumns,
        summaryRow,
      },
    );
  };
  return (
    <form onSubmit={submit}>
      <header>
        <Download size={19} />
        <h2>{t("导出设置")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("关闭导出设置")}
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="export-fields">
        <ChoiceGroup
          title={t("报告格式")}
          name="format"
          options={formats}
          value={format}
          onChange={setFormat}
        />
        <ChoiceGroup
          title={t("导出范围")}
          name="scope"
          options={item ? scopes : scopes.slice(0, 2)}
          value={scope}
          onChange={setScope}
        >
          {single ? (
            <p className="export-filename" title={item?.path}>
              {item?.path}
            </p>
          ) : (
            <>
              <label className="export-filter">
                <input
                  type="checkbox"
                  aria-label={t("仅差异文件")}
                  checked={excludeEqual}
                  onChange={(event) => setExcludeEqual(event.target.checked)}
                />
                {t("仅差异文件")}
                <span>
                  {dirty
                    ? t("按当前草稿筛选，保留错误项")
                    : t("跳过 {n} 个一致文件，保留错误项", {
                        n: report.summary.equal.toLocaleString(),
                      })}
                </span>
              </label>
              <p>
                {scope === "overview"
                  ? t("仅列出文件和比较结果，速度最快。")
                  : t("包含文件清单和差分明细。")}
                {t("搜索、筛选和分页不影响导出。")}
              </p>
            </>
          )}
        </ChoiceGroup>
        {scope === "full" && (
          <ChoiceGroup
            title={t("明细布局")}
            name="layout"
            options={[
              { value: "combined", label: "合并报告" },
              {
                value: "per-file",
                label: formats.find((f) => f.value === format).perFile,
              },
            ]}
            value={layout}
            onChange={setLayout}
          >
            {excel && split && (
              <label className="export-filter">
                <input
                  type="checkbox"
                  name="includeEqualSheets"
                  aria-label={t("一致文件也单独建表")}
                  aria-describedby="report-layout-hint"
                  checked={includeEqualSheets}
                  disabled={excludeEqual}
                  onChange={(event) => setEqualSheets(event.target.checked)}
                />
                {t("一致文件也单独建表")}
              </label>
            )}
            <p id="report-layout-hint">{layoutHint()}</p>
          </ChoiceGroup>
        )}
        {scope !== "overview" && (
          <ChoiceGroup
            title={t("文本与 Java 明细")}
            name="lines"
            value={changesRequired ? "changes" : lines}
            options={[
              { value: "changes", label: "仅差异行" },
              { value: "all", label: "包含一致行", disabled: changesRequired },
            ]}
            onChange={setLines}
          >
            <p>
              {changesRequired
                ? t("Excel 合并报告仅列出差异行。")
                : excel
                  ? t(
                      "仅导出差异行可缩小报告并加快导出。包含一致行可查看上下文。",
                    )
                  : t(
                      "仅差异行导出更快。要查看完整导航和上下文，请选「包含一致行」。",
                    )}
            </p>
          </ChoiceGroup>
        )}
        <fieldset className="export-review-options">
          <legend>{t("确认与统计")}</legend>
          <label>
            <input
              type="checkbox"
              name="reviewColumns"
              aria-label={t("添加确认列")}
              aria-describedby="review-columns-hint"
              checked={reviewColumns}
              onChange={(event) => setReviewColumns(event.target.checked)}
            />
            {t("添加确认列")}
            <span id="review-columns-hint">
              <span lang="ja">確認者、確認結果、確認コメント</span>
              {!excel && (
                <>
                  <br />
                  {t("可在浏览器中编辑，修改不会自动保存。")}
                </>
              )}
            </span>
          </label>
          <label>
            <input
              type="checkbox"
              name="summaryRow"
              aria-label={t("首行显示统计")}
              aria-describedby="summary-row-hint"
              checked={summaryRow}
              onChange={(event) => setSummaryRow(event.target.checked)}
            />
            {t("首行显示统计")}
            <span id="summary-row-hint">
              {excel
                ? t("各工作表分别统计，比较摘要保持原样")
                : scope === "overview"
                  ? t("统计文件清单")
                  : t("文件清单和文件明细分别统计")}
            </span>
          </label>
        </fieldset>
      </div>
      <footer>
        <span aria-live="polite">
          {dirty && !single && excludeEqual
            ? t("确认时重新统计差异文件")
            : t("预计导出 {n} 个文件", { n: count.toLocaleString() })}
        </span>
        <button type="button" className="button secondary" onClick={onClose}>
          {t("取消")}
        </button>
        <button
          type="submit"
          className="button primary"
          disabled={disabled || (single && !item)}
        >
          {t("确认导出")}
        </button>
      </footer>
    </form>
  );
}

function ExportDialog({
  report,
  setBusy,
  setMessage,
  setError,
  beforeExport,
  onClose,
  ...settings
}) {
  const dialog = useRef(null);
  const [running, setRunning] = useState(false),
    [progress, setProgress] = useState(null),
    [cancelling, setCancelling] = useState(false),
    [cancelError, setCancelError] = useState("");
  useEffect(() => {
    const node = dialog.current,
      trigger = document.activeElement;
    node.showModal();
    node.querySelector('input[name="format"]:checked').focus();
    return () => {
      node.close();
      trigger?.focus();
    };
  }, []);
  useEffect(() => {
    if (running) dialog.current.focus();
  }, [running]);

  async function save(format, scope, itemKey, layout, options) {
    setRunning(true);
    setBusy(true);
    setMessage("");
    setError("");
    let unsubscribe;
    try {
      await beforeExport?.(itemKey);
      unsubscribe = window.wiiMerge.onProgress((event) => {
        if (event.phase === "export" && event.reportId === report.id)
          setProgress(event);
      });
      const file = await window.wiiMerge.exportReport(
        report.id,
        format,
        scope,
        itemKey,
        layout,
        options,
      );
      if (file) {
        const reminder =
          layout === "per-file" && format === "html"
            ? t("（分享时请一并发送同级的明细文件夹）")
            : "";
        setMessage(
          t("已导出{scope}：{file}{reminder}", {
            scope: t(scopes.find((s) => s.value === scope).label),
            file,
            reminder,
          }),
        );
      }
    } catch (e) {
      const message = e.message || String(e);
      if (message.includes("任务已取消")) setMessage(t("已取消导出"));
      else setError(message);
    } finally {
      unsubscribe?.();
      setBusy(false);
      onClose();
    }
  }
  async function cancel() {
    setCancelling(true);
    setCancelError("");
    try {
      if (!(await window.wiiMerge.cancel(report.id))) setCancelling(false);
    } catch (e) {
      setCancelError(e.message);
      setCancelling(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="export-dialog"
      aria-label={running ? t("正在导出") : t("导出设置")}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!running) onClose();
      }}
    >
      {running ? (
        <div className="export-progress">
          <header>
            <LoaderCircle className="spin" size={19} />
            <h2>{cancelling ? t("正在取消导出…") : t("正在导出")}</h2>
            {progress?.total > 0 && (
              <span>
                {progress.completed.toLocaleString()} /{" "}
                {progress.total.toLocaleString()}
              </span>
            )}
          </header>
          <progress
            aria-label={t("导出进度")}
            max={progress?.total || 1}
            value={progress?.total ? progress.completed : undefined}
          />
          <footer>
            <span>{t(progress?.message || "正在准备报告…")}</span>
            {progress && (
              <button
                type="button"
                className="button secondary"
                onClick={cancel}
                disabled={cancelling}
              >
                {t("取消导出")}
              </button>
            )}
          </footer>
          {cancelError && <p role="alert">{t(cancelError)}</p>}
        </div>
      ) : (
        <ExportForm
          {...settings}
          report={report}
          onSubmit={save}
          onClose={onClose}
        />
      )}
    </dialog>,
    document.body,
  );
}
