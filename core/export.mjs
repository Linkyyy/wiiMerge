import { ReportWorkbook } from "./xlsx-writer.mjs";
import { expandEqualText, textComparator } from "./text.mjs";
import { decompileNotice } from "./language.mjs";
import {
  layout,
  fileInfo,
  folderRow,
  detailRows,
  statusStatistics,
  itemStatistics,
} from "./report-model.mjs";
export { STATUS_LABEL } from "./report-model.mjs";
export { htmlReport } from "./html-report.mjs";

// Excel limits tab names to 31 UTF-16 units. The ordinal guarantees
// uniqueness across folders, case variants, reserved names and truncation.
function fileSheetName(path, index) {
  const prefix = String(index + 1).padStart(3, "0") + " ";
  const base =
    path
      .split(/[\\/]/)
      .at(-1)
      .normalize("NFC")
      .replace(/[\p{Cc}\p{Cs}*?:[\]'!#%\uFFFE\uFFFF]/gu, "_")
      .trim() || "文件";
  const limit = 31 - prefix.length;
  if (base.length <= limit) return prefix + base;
  const ext = base.match(/\.[^.]{1,8}$/)?.[0] ?? "";
  return (
    prefix +
    base.slice(0, limit - ext.length - 1).replace(/\p{Cs}$/u, "") +
    "…" +
    ext
  );
}

// Targets only reference generated sheet names and row numbers. Compared
// strings, including formula-like content, never become formulas or URLs.
function jump(sheet, row = 1, text = sheet.name) {
  return { text, hyperlink: `#'${sheet.name}'!A${row}` };
}

function columnWidth(label) {
  if (/ (?:内容|值|値)$/.test(label)) return 52;
  if (/路径|パス|文件$|ファイル$|说明|備考|SHA-256/.test(label)) return 40;
  if (/行号|行番号|状态|状態|行数|字节|バイト|明细|詳細|^列$/.test(label))
    return 15;
  return 24;
}

function cellStyles(spec, model, values, status) {
  if (spec !== model.tables.text && spec !== model.tables.cells)
    return "normal";
  // The last columns of a comparison are (original row, value) pairs.
  const styles = [];
  const start = values.length - model.sources.length * 2;
  for (let i = start; i < values.length; i += 2) {
    const absent =
      values[i] == null ||
      (spec === model.tables.cells && values[i + 1] === "");
    styles[i] = "line";
    styles[i + 1] = absent
      ? "gap"
      : status === "equal"
        ? "normal"
        : "difference";
  }
  return styles;
}

// Excel does not auto-fit merged rows. Count full-width characters twice
// so typical paths stay on one line while long CJK paths can wrap.
function wrappedHeight(value, width) {
  const capacity = Math.floor(width * 0.9);
  let lines = 0;
  for (const line of value.split("\n")) {
    const length = line.replace(/[^\x00-\x7f]/gu, "xx").length;
    lines += Math.max(1, Math.ceil(length / capacity));
  }
  return Math.min(396, 18 * lines);
}

function textHeaders(model, info) {
  return model.sources.flatMap(([label, root], i) => {
    const path = info.paths[i];
    const separator = root?.includes("\\") ? "\\" : "/";
    const prefix = root?.replace(/[\\/]+$/, "") ?? "";
    const source = !path
      ? label + "（" + model.t("不存在") + "）"
      : model.mode === "folders"
        ? prefix + separator + path.replaceAll("/", separator)
        : model.mode === "files" && /\.(zip|jar|war)$/i.test(prefix)
          ? prefix + "!/" + path
          : prefix || path;
    return [label + model.t("行号"), source];
  });
}

function fileSheet(wb, files, item, info, model, index) {
  const { tables, sources, reviewColumns, t } = model;
  const ja = model.language === "ja";
  const details = item.details;
  const spec = details?.kind === "excel" ? tables.cells : tables[details?.kind];
  const text = spec === tables.text;
  const contentWidth = 80;
  const lineWidth = ja && sources.length > 2 ? 22 : 13;
  const widths = text
    ? [20, ...sources.flatMap(() => [lineWidth, contentWidth])]
    : spec
      ? spec.headers.map(columnWidth)
      : [20, 84];
  const sheet = wb.sheet(fileSheetName(item.path, index), widths, {
    reviewColumns,
    statistics: model.summaryRow && itemStatistics(item, info, model.language),
  });
  const mergedWidth = widths.slice(1).reduce((a, b) => a + b);
  function metadata(label, text) {
    sheet.row([t(label), text], "normal", wrappedHeight(text, mergedWidth), 2);
  }
  const back = jump(files, files.rows + 1, t("返回文件清单"));
  const compact = text && reviewColumns;
  function metadataBlock() {
    if (compact) metadata("文件", item.path);
    else
      sheet.header([back, item.path], wrappedHeight(item.path, mergedWidth), 2);
    const counts =
      info.lines != null
        ? `差分 ${info.lines} 行`
        : info.cells != null
          ? `差分 ${info.cells} ${ja ? "セル" : "个单元格"}`
          : null;
    metadata(
      "比较结果",
      [info.status, info.type, counts].filter(Boolean).join(" · "),
    );
    sources.forEach(([label], i) => {
      const size =
        info.sizes[i] == null ? "" : ` · ${info.sizes[i]} ${t("字节")}`;
      metadata(label, (info.paths[i] ?? t("不存在")) + size);
    });
    if (item.error) metadata("错误", t(item.error));
    const hasPreface =
      item.type === "class" &&
      details?.rows?.length &&
      (!model.changesOnly || info.lines > 0);
    if (
      hasPreface &&
      details.note?.includes("按当前规则文本一致，但原始字节不同。")
    )
      metadata("说明", t("按当前规则文本一致，但原始字节不同。"));
    else if (!hasPreface && info.note && details?.kind !== "binary")
      metadata("说明", info.note);
    if (item.warnings?.length)
      metadata("归档条目版本信息", item.warnings.map(t).join("\n"));
    if (details?.truncated)
      metadata("明细截断", t("仅列出保留的明细，统计覆盖完整输入。"));
  }
  if (!compact) metadataBlock();
  let current;
  function startTable(table) {
    current = table;
    if (table !== tables.text) {
      sheet.header(table.headers);
      return;
    }
    const headers = textHeaders(model, info);
    const height = Math.max(
      ...headers.map((h, i) =>
        wrappedHeight(h, i % 2 ? contentWidth : lineWidth),
      ),
    );
    sheet.filter = sheet.header(
      [compact ? back : t("状态"), ...headers],
      height,
    );
    if (item.type === "class" && details.rows?.length)
      sheet.row([decompileNotice(model.language)], "notice", 36, 1);
  }
  if (compact) startTable(tables.text);
  for (const [table, status, values] of detailRows(
    item,
    model,
    !model.changesOnly,
  )) {
    if (current !== table) startTable(table);
    sheet.dataRow(values, cellStyles(table, model, values, status));
  }
  if (compact) {
    sheet.filterEnd = sheet.rows;
    metadataBlock();
  }
  return sheet;
}

function groupedDetails(sheets, item, model) {
  let first, firstChange;
  for (const [spec, status, values] of detailRows(item, model)) {
    const sheet = sheets.get(spec);
    if (!first && item.type === "class" && spec === model.tables.text) {
      const note = sheet.row(
        [item.path, decompileNotice(model.language)],
        "notice",
        36,
        2,
      );
      first = jump(sheet, note);
    }
    const cells = [item.path, ...values];
    const row = sheet.dataRow(cells, cellStyles(spec, model, cells, status));
    first ??= jump(sheet, row);
    if (spec === model.tables.cells) firstChange ??= jump(sheet, row);
  }
  return firstChange ?? first;
}

function groupStatistics(items, model) {
  const { text, cells, sheets, binary } = model.tables;
  let lines = 0,
    cellCount = 0,
    sheetCount = 0,
    changedSheets = 0,
    blobs = 0,
    changedBlobs = 0;
  for (const item of items) {
    const d = item.details;
    if (d?.kind === "text") lines += fileInfo(item, model).lines;
    else if (d?.kind === "excel") {
      cellCount += d.totalChanges;
      sheetCount += d.sheets.length;
      for (const sheet of d.sheets)
        if (sheet.status !== "equal") changedSheets++;
    } else if (d?.kind === "binary") {
      blobs++;
      if (item.status !== "equal") changedBlobs++;
    }
  }
  if (model.language === "ja")
    return new Map([
      [text, `集計　差分 ${lines} 行`],
      [cells, `集計　差分 ${cellCount} セル`],
      [sheets, `集計　合計 ${sheetCount} シート　差分 ${changedSheets} シート`],
      [binary, `集計　合計 ${blobs} ファイル　差分 ${changedBlobs} ファイル`],
    ]);
  return new Map([
    [text, `统计　差异 ${lines} 行`],
    [cells, `统计　差异 ${cellCount} 个单元格`],
    [sheets, `统计　共 ${sheetCount} 张工作表　差异 ${changedSheets} 张`],
    [binary, `统计　共 ${blobs} 个文件　差异 ${changedBlobs} 个`],
  ]);
}

export async function excelReport(report, entries = report.items.entries()) {
  const model = layout(report);
  const { t, language } = model;
  const perFile = model.full && report.layout === "per-file";
  const grouped = model.full && !perFile;
  const wb = new ReportWorkbook();
  const summary = wb.sheet(t("比较摘要"), [30, 84]);
  summary.row([`wiiMerge · ${model.title}`], "header", 23, 1);
  for (const row of [
    [t("生成时间"), report.createdAt],
    ...model.sources,
    [t("耗时 (ms)"), report.durationMs],
    [t("总计"), model.summary.total],
    ...model.counts,
    [t("排除条目"), report.summary.excluded],
    [t("说明"), model.note],
    [t("规则"), JSON.stringify(report.rules)],
    [
      t("工作区编辑"),
      report.draft
        ? t("包含未保存编辑，编辑条目按原文比较")
        : t("已保存文件快照"),
    ],
  ])
    summary.row(row);
  const tables = [summary];
  function table(name, headers, statistics) {
    const sheet = wb.sheet(name, headers.map(columnWidth), {
      table: true,
      reviewColumns: model.reviewColumns,
      statistics: model.summaryRow && statistics,
    });
    tables.push(sheet);
    sheet.header(headers);
    summary.row([t("跳转"), jump(sheet)]);
    return sheet;
  }
  if (perFile)
    summary.row([
      t("明细布局"),
      report.includeEqualSheets
        ? t("每个文件单独一张工作表。点击文件清单中的文件名查看明细。")
        : t("一致文件不单独建表。点击文件清单中带链接的文件名查看明细。"),
    ]);
  const files = table(
    t("文件清单"),
    [
      ...model.fileHeaders,
      ...model.fileMetadata,
      ...(model.full ? [perFile ? t("工作表") : t("查看明细")] : []),
    ],
    statusStatistics(report.summary, model.statuses, language),
  );
  if (report.folders?.length) {
    const folders = table(
      t("文件夹与归档"),
      model.folders,
      statusStatistics(report.folderSummary, model.statuses, language),
    );
    for (const f of report.folders) folders.dataRow(folderRow(f, model));
  }
  if (report.warnings?.length) {
    const duplicates = table(
      t("归档重复路径"),
      ["侧", "归档", "原始路径", "出现次数", "处理方式"].map(t),
      language === "ja"
        ? `集計　重複パス ${report.warnings.length} 件`
        : `统计　共 ${report.warnings.length} 组重复路径`,
    );
    for (const w of report.warnings)
      duplicates.dataRow([
        t(w.side),
        w.archive,
        w.path,
        w.count,
        w.directory ? t("重复目录合并") : t("各文件按出现序号分别比较"),
      ]);
  }
  const sheets = new Map();
  if (grouped) {
    const totals = model.summaryRow
      ? groupStatistics(report.items, model)
      : null;
    for (const spec of Object.values(model.tables))
      sheets.set(
        spec,
        table(spec.name, [t("文件"), ...spec.headers], totals?.get(spec)),
      );
  }
  let compareTexts;
  for await (const [index, source] of entries) {
    const item =
      report.mode === "text" && language === "ja"
        ? { ...source, path: t(source.path) }
        : source;
    const info = fileInfo(item, model);
    let target,
      name = info.name;
    if (perFile && (item.status !== "equal" || report.includeEqualSheets)) {
      const detail =
        !model.changesOnly && item.details?.sameText !== undefined
          ? expandEqualText(
              item,
              (compareTexts ??= textComparator(report.rules)),
            )
          : item;
      const sheet = fileSheet(wb, files, detail, info, model, index);
      await wb.commit(sheet);
      name = jump(sheet, 1, info.name);
      target = sheet.name;
    } else if (grouped) target = groupedDetails(sheets, item, model);
    files.dataRow([
      name,
      info.folder,
      info.status,
      info.type,
      ...info.paths,
      ...info.sizes,
      t(item.error) ?? "",
      item.details?.truncated ? t("是") : t("否"),
      (item.warnings || []).map(t).join("\n"),
      info.lines,
      info.cells,
      info.note,
      ...(model.full ? [target] : []),
    ]);
  }
  for (const sheet of tables) await wb.commit(sheet);
  return wb.finish(report.createdAt);
}
