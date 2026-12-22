import { reportLabel } from "./report-language.mjs";
import { PAIR_STATUSES, VERSION_STATUSES, TYPE_LABELS } from "./labels.mjs";
import { VERSION_LABELS } from "./inputs.mjs";
import { MAX_DIFF_ROWS } from "./text.mjs";

export { PAIR_STATUSES as STATUS_LABEL };

export const REVIEW_HEADERS = ["確認者", "確認結果", "確認コメント"];

export function statusStatistics(summary, statuses, language) {
  const ja = language === "ja";
  return [
    ja ? "集計" : "统计",
    ja ? "合計 " + summary.total + " 件" : `共 ${summary.total} 项`,
    ...Object.entries(statuses).map(
      ([key, label]) => `${label} ${summary[key] ?? 0}`,
    ),
  ].join("　");
}

// Statistics describe the comparison, even when unchanged rows were omitted
// for a faster export or the retained detail rows reached the display limit.
export function itemStatistics(item, info, language) {
  const ja = language === "ja";
  const { counts, totalRows } = item.details ?? {};
  if (info.lines == null && info.cells == null)
    return ja ? "集計　1 件　" + info.status : `统计　1 项　${info.status}`;
  const unit = info.lines == null ? (ja ? "セル" : "个单元格") : "行";
  const changes = info.lines ?? info.cells;
  const fields = ja
    ? ["集計", "差分 " + changes + " " + unit]
    : ["统计", `差异 ${changes} ${unit}`];
  if (counts) {
    fields.push(
      (ja ? "変更 " : "修改 ") + counts.changed,
      (ja ? "追加 " : "新增 ") + counts.added,
      (ja ? "削除 " : "删除 ") + counts.removed,
      `一致 ${counts.equal}`,
    );
  } else if (totalRows != null) {
    fields.push(`一致 ${totalRows - changes}`);
  }
  return fields.join("　");
}

export const colors = {
  added: "DEF5EB",
  removed: "FFE9E5",
  changed: "FFF3D3",
  missing: "EEE8FA",
  error: "FFD6D6",
};

const identity = (value) => value;
export function layout(report) {
  // Desktop requests always carry the chosen language. Preserve established
  // sheet names for clients that do not request a localized report.
  const ja = report.language === "ja";
  const t = ja ? reportLabel : identity;
  const source = report.mode === "text" ? t : identity;
  const full = report.scope !== "overview";
  const sources = report.paths
    ? report.paths.map((path, i) => [
        (ja ? "バージョン " : "版本 ") + VERSION_LABELS[i],
        path,
      ])
    : [
        [t("左侧"), source(report.leftLabel)],
        [t("右侧"), source(report.rightLabel)],
      ];
  const states = report.paths ? VERSION_STATUSES : PAIR_STATUSES;
  const statuses = ja
    ? Object.fromEntries(
        Object.entries(states).map(([key, label]) => [key, t(label)]),
      )
    : states;
  const headers = (name) => sources.map(([label]) => `${label} ${t(name)}`);
  const pairs = (name) =>
    sources.flatMap(([label]) => [
      `${label} ${t("行号")}`,
      `${label} ${t(name)}`,
    ]);
  const summary = report.objectSummary ?? report.summary;
  const paths = headers("路径");
  return {
    t,
    full,
    changesOnly: !!report.changesOnly,
    reviewColumns: !!report.reviewColumns,
    summaryRow: !!report.summaryRow,
    language: report.language,
    mode: report.mode,
    sources,
    statuses,
    summary,
    title: t(
      report.scope === "file"
        ? "当前文件差分明细"
        : full
          ? "差分一览与文件明细"
          : "差分一览",
    ),
    note: [
      report.excludeEqual
        ? ja
          ? "差分とエラーのみ表示しています。一致した " +
            report.omittedEqual +
            " 件を除外しました。"
          : `已筛选差异文件和错误项，略过 ${report.omittedEqual} 个一致对象。`
        : "",
      report.changesOnly ? "文本和 Java 明细仅列差异行。" : "",
      report.folders?.length ? "统计包含文件夹与归档。" : "",
      report.paths ? "" : "仅左侧与仅右侧按输入方向标注。",
      report.items.some((item) => item.type === "excel")
        ? "Excel 比较单元格内容，不比较样式、图表、宏或合并布局。"
        : "",
      full
        ? ja
          ? "各項目の詳細は最大 " +
            MAX_DIFF_ROWS.toLocaleString("en-US") +
            " 行またはセルまで表示し、全件を集計します。"
          : `每项最多保留 ${MAX_DIFF_ROWS.toLocaleString("en-US")} 条文本行或单元格明细，统计覆盖完整输入。`
        : "仅含一览，不含文件内容或指纹。",
    ]
      .map(t)
      .join(""),
    counts: Object.entries(statuses).map(([key, label]) => [
      label,
      summary[key],
    ]),
    folders: [
      t("路径"),
      t("类型"),
      t("状态"),
      ...paths,
      t("内部文件"),
      t("差分文件"),
      t("说明"),
    ],
    fileHeaders: [t("文件名"), t("文件夹路径"), t("状态"), t("类型")],
    fileMetadata: [
      ...paths,
      ...headers("字节"),
      t("错误"),
      t("明细截断"),
      t("归档条目版本信息"),
      t("差分行数"),
      t("差分单元格数"),
      t("说明"),
    ],
    tables: {
      text: { name: t("文本差异"), headers: [t("状态"), ...pairs("内容")] },
      cells: {
        name: t("Excel差异"),
        headers: [t("工作表"), t("状态"), t("主键"), t("列"), ...pairs("值")],
      },
      sheets: {
        name: t("工作表清单"),
        headers: [t("工作表"), t("状态"), ...headers("行数")],
      },
      binary: {
        name: t("二进制指纹"),
        headers: [...headers("SHA-256"), t("说明")],
      },
    },
  };
}

function pathsFor(item) {
  return (
    item.versions?.map((version) => version?.path ?? null) ?? [
      item.leftPath,
      item.rightPath,
    ]
  );
}

export function folderRow(folder, model) {
  return [
    folder.path,
    model.t(folder.type === "archive" ? "归档" : "文件夹"),
    model.statuses[folder.status],
    ...pathsFor(folder),
    folder.counts.total,
    folder.counts.total - folder.counts.equal,
    model.t(folder.error || ""),
  ];
}

export function fileInfo(item, model) {
  const d = item.details;
  const sizes = item.versions?.map((version) => version?.size ?? null) ?? [
    item.leftSize,
    item.rightSize,
  ];
  const type = model.t(TYPE_LABELS[item.type] ?? item.type);
  const omitted = d?.contextOmitted ? "一致行已省略" : "";
  const note = [model.t(d?.note), model.full && d?.md5, model.t(omitted)]
    .filter(Boolean)
    .join(" ");
  // Split the displayed path only. Archive boundaries and duplicate markers
  // must survive intact, and the full path still identifies the detail view.
  const path = model.mode === "text" ? model.t(item.path) : item.path;
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return {
    name: path.slice(separator + 1),
    folder: separator < 0 ? "" : path.slice(0, separator),
    type,
    status: model.statuses[item.status],
    paths: model.mode === "text" ? pathsFor(item).map(model.t) : pathsFor(item),
    sizes,
    lines:
      d?.kind === "text"
        ? (d.differences ?? d.totalRows - d.counts.equal)
        : null,
    cells: d?.kind === "excel" ? d.totalChanges : null,
    note,
  };
}

// Iterate the original rows so a second copy of all detail data isn't materialized.
export function* detailRows(item, model, includeContext = false) {
  const d = item.details;
  const { statuses, tables } = model;
  if (d?.kind === "text") {
    for (const row of d.rows ?? []) {
      if (!includeContext && row.status === "equal") continue;
      const values = row.values?.flatMap((cell) => [
        cell?.line,
        cell?.text,
      ]) ?? [row.leftLine, row.left, row.rightLine, row.right];
      yield [tables.text, row.status, [statuses[row.status], ...values]];
    }
  } else if (d?.kind === "excel") {
    for (const sheet of d.sheets) {
      const counts = sheet.rowCounts ?? [sheet.leftRows, sheet.rightRows];
      yield [
        tables.sheets,
        sheet.status,
        [sheet.name, statuses[sheet.status], ...counts],
      ];
    }
    for (const row of d.changes) {
      const values = row.values?.flatMap((cell) => [
        cell?.row,
        cell?.value,
      ]) ?? [row.leftRow, row.left, row.rightRow, row.right];
      yield [
        tables.cells,
        row.status,
        [row.sheet, statuses[row.status], row.key, row.column, ...values],
      ];
    }
  } else if (d?.kind === "binary") {
    yield [
      tables.binary,
      item.status,
      [...(d.hashes ?? [d.leftHash, d.rightHash]), model.t(d.note)],
    ];
  }
}
