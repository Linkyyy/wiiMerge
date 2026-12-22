import { expandEqualText, textComparator } from "./text.mjs";
import {
  itemStatistics,
  statusStatistics,
  REVIEW_HEADERS,
  layout,
  fileInfo,
  folderRow,
  detailRows,
} from "./report-model.mjs";
import { styles, navigation, policy } from "./html-view.mjs";
import { decompileNotice } from "./language.mjs";

const htmlEntities = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escape(value) {
  const text = String(value ?? "");
  return /[&<>"']/.test(text)
    ? text.replace(/[&<>"']/g, (c) => htmlEntities[c])
    : text;
}

const reviewHeaders = REVIEW_HEADERS.map(
  (label) => `<th class="review">${escape(label)}</th>`,
).join("");
const reviewCells =
  '<td class="review" contenteditable="plaintext-only"></td>'.repeat(
    REVIEW_HEADERS.length,
  );
function reviewNotice(ja) {
  return ja
    ? '<p class="meta">緑色の見出しの下に確認内容を入力できます。入力内容は自動保存されません。ページを離れる前に印刷するか、PDF として保存してください。</p>'
    : '<p class="meta">绿色表头下方可填写审核意见。内容仅保留在当前页面，不会自动保存，请在离开前打印或另存为 PDF。</p>';
}

function displayPath(item, model) {
  return model.mode === "text" ? model.t(item.path) : item.path;
}

function sidePath(info, i, model) {
  return escape(info.paths[i] ?? (model.language === "ja" ? "なし" : "不存在"));
}

// Translate the archive summary from structured fields. Replacing words in
// the original message could also replace part of the user's archive path.
function archiveWarning(warning, model) {
  const { side, archive, path, count, directory } = warning;
  if (model.language !== "ja" || !side || archive == null || path == null)
    return model.t(warning.message);
  const label = model.t(side).replace(/^版本 ([A-D])$/, "バージョン $1");
  const result = directory
    ? model.t("重复目录已合并")
    : "同名ファイルは出現順に個別に比較します。";
  return `${label}のアーカイブ「${archive}」に「${path}」が ${count} 件あります。${result}`;
}

function stats(text) {
  return `<div class="stats">${escape(text)}</div>`;
}

function table(headers, rows, review = false) {
  const columns = headers.map((name) => `<th>${escape(name)}</th>`).join("");
  return `<div class="scroll"><table><thead><tr>${columns}${review ? reviewHeaders : ""}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function row(values, status, link, review = false) {
  let cells = "";
  for (let i = 0; i < values.length; i++) {
    const text = escape(values[i]);
    cells +=
      link && !i
        ? `<td><a href="${escape(link.href)}">${text}</a></td>`
        : `<td>${text}</td>`;
  }
  return `<tr class="${escape(status)}"${link ? ` id="entry-${link.index}"` : ""}>${cells}${review ? reviewCells : ""}</tr>`;
}

// Retain physical line numbers from the snapshot, including gaps caused by
// ignored lines, truncation, or the changes-only filter. Missing is distinct
// from a present, empty line.
function line(status, cells, review) {
  let html = `<tr class="${escape(status)}">`;
  for (let i = 1; i < cells.length; i += 2)
    html +=
      cells[i] == null
        ? '<td class="gap"></td><td class="gap"></td>'
        : `<td>${escape(cells[i])}</td><td>${escape(cells[i + 1])}</td>`;
  return html + (review ? reviewCells : "") + "</tr>";
}

function lines(item, info, model, rows) {
  const { sources, reviewColumns: review } = model;
  const columns =
    '<col class="ln"><col>'.repeat(sources.length) +
    (review
      ? '<col style="width:88px"><col style="width:88px"><col style="width:166px">'
      : "");
  const heads = sources
    .map(
      ([label], i) =>
        `<th colspan="2">${String.fromCharCode(65 + i)} · ${escape(label)}　${sidePath(info, i, model)}</th>`,
    )
    .join("");
  const note =
    item.type === "class"
      ? `<tr><th colspan="${sources.length * 2 + (review ? REVIEW_HEADERS.length : 0)}" class="notice">${escape(decompileNotice(model.language))}</th></tr>`
      : "";
  const width = sources.length * 246 + (review ? 342 : 0);
  return `<div class="scroll" tabindex="0"><table class="lines${sources.length === 2 ? " pair" : ""}" style="min-width:${width}px"><colgroup>${columns}</colgroup><thead><tr>${heads}${review ? reviewHeaders : ""}</tr>${note}</thead><tbody>${rows}</tbody></table></div>`;
}

// Compact exact matches already have the same original line numbers in
// every version. Without ignored lines they need neither diff nor alignment.
function equalRows(text, model) {
  if (!text) return "";
  const lines = text.split(/\r\n?|\n/);
  const end = (model.reviewColumns ? reviewCells : "") + "</tr>";
  let markup = "";
  for (let i = 0; i < lines.length; i++) {
    const cells = `<td>${i + 1}</td><td>${escape(lines[i])}</td>`;
    markup += '<tr class="equal">' + cells.repeat(model.sources.length) + end;
  }
  return markup;
}

function detail(item, info, model, index, back) {
  const ja = model.language === "ja";
  let body = "";
  if (item.error)
    body += `<p class="warning">${escape(model.t(item.error))}</p>`;
  if (item.warnings?.length)
    body += `<details class="warning"><summary>${ja ? "アーカイブ内の同名ファイル" : "归档条目版本信息"}</summary><ul>${item.warnings.map((message) => `<li>${escape(model.t(message))}</li>`).join("")}</ul></details>`;

  if (model.reviewColumns) body += reviewNotice(ja);
  if (item.details?.truncated)
    body += `<p class="warning">${ja ? "詳細の一部を省略しています。集計にはすべてのデータが含まれます。" : "明细已截断，统计仍覆盖完整输入。"}</p>`;

  let current;
  let rows = "";
  const { tables, reviewColumns: review } = model;
  function flush() {
    if (current === tables.text)
      body += `<div class="diff">${lines(item, info, model, rows)}</div>`;
    else {
      const content = table(current.headers, rows, review);
      body +=
        current === tables.cells
          ? `<div class="diff">${content}</div>`
          : content;
    }
    rows = "";
  }
  if (!model.changesOnly && item.details?.sameText) {
    current = model.tables.text;
    rows = equalRows(item.details.sameText, model);
  }
  for (const [spec, status, cells] of detailRows(
    item,
    model,
    !model.changesOnly,
  )) {
    if (current && current !== spec) flush();
    current = spec;
    rows +=
      spec === tables.text
        ? line(status, cells, review)
        : row(cells, status, null, review);
  }
  const text = current === tables.text;
  if (item.type === "class" && text) {
    // The code header already explains decompilation. Keep the independent
    // byte-level warning even when the source looks identical.
    const mismatch = "按当前规则文本一致，但原始字节不同。";
    if (item.details.note?.includes(mismatch))
      body += `<p class="warning">${escape(model.t(mismatch))}</p>`;
  } else if (info.note && item.details?.kind !== "binary")
    body += `<p>${escape(info.note)}</p>`;
  if (current) flush();
  else {
    let note = info.status;
    if (item.details?.kind === "text") {
      const empty = ja
        ? "表示するテキスト行はありません。"
        : "没有可显示的文本行。";
      const equal = ja
        ? "表示する差分行はありません。"
        : "没有可显示的差异行。";
      note = model.changesOnly ? equal : empty;
    }
    if (review)
      body += table(
        [ja ? "結果" : "结果"],
        row([note], item.status, null, true),
        true,
      );
    else if (item.details?.kind === "text")
      body += `<p class="meta">${note}</p>`;
  }
  const paths = text
    ? ""
    : model.sources
        .map(([label], i) => `${escape(label)}：${sidePath(info, i, model)}`)
        .join("　/　");
  return `<section id="file-${index}" class="detail">
${model.summaryRow ? stats(itemStatistics(item, info, model.language)) : ""}
<div class="back"><a href="${escape(back)}">${ja ? "差分一覧に戻る" : "返回一览"}</a><h2>${escape(displayPath(item, model))}</h2><small>${escape(info.status)} · ${escape(info.type)}</small>${paths ? `<span>${paths}</span>` : ""}</div>${body}</section>`;
}

function pageStart(title, ja) {
  return `<!doctype html><html lang="${ja ? "ja" : "zh-CN"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>${escape(title)}</title><style>${styles}</style></head>
<body><main>`;
}
function pageEnd(interactive, ja) {
  return `
<footer>${ja ? "wiiMerge で作成 · すべての比較はローカルで実行されました" : "由 wiiMerge 生成 · 所有比较均在本地完成"}</footer></main>${interactive ? navigation[ja ? "ja" : "zh"] : ""}</body></html>`;
}
function page(title, content, interactive, ja) {
  return pageStart(title, ja) + content + pageEnd(interactive, ja);
}

export function htmlReport(report) {
  const document = createHtmlReport(report);
  report.items.forEach(document.add);
  return document.finish();
}

// The worker can stream a combined report when the overview is known up
// front. Deferred Class decompilation may change file types and error notes,
// so in that case the overview must wait for the resolved entries.
export function createHtmlReport(report, pages, write) {
  const model = layout(report);
  const ja = model.language === "ja";
  const sources = model.sources
    .map(([label, path]) => `${escape(label)}：${escape(path)}`)
    .join("<br>");
  const counts = model.counts
    .map(([label, count]) => `<b>${escape(label)} ${escape(count)}</b>`)
    .join("");
  const duplicates = report.warnings?.length;
  const archiveNotes = duplicates
    ? `<div class="warning"><p>${ja ? `アーカイブ内に重複するパスが ${duplicates} 件あります。同名ファイルは出現順に比較します。` : `归档同名路径共 ${duplicates} 组，文件按出现序号分别比较。`}</p><ul>${report.warnings.map((w) => `<li>${escape(archiveWarning(w, model))}</li>`).join("")}</ul></div>`
    : "";
  const folders = report.folders?.length
    ? table(
        model.folders,
        report.folders.map((f) => row(folderRow(f, model), f.status)).join(""),
      )
    : "";
  const files = [],
    sections = [];
  let compareTexts;
  const applyRules =
    model.full &&
    !model.changesOnly &&
    (report.rules?.ignoreBlankLines || report.rules?.ignoreLines?.length);
  function list(item, index, info) {
    const remark = [
      item.error && model.t(item.error),
      info.note,
      item.details?.truncated && (ja ? "詳細を一部省略" : "明细已截断"),
    ]
      .filter(Boolean)
      .join(" ");
    const paths = info.paths.map((path, i) => {
      if (path == null) return ja ? "なし" : "不存在";
      const size = info.sizes[i] == null ? "" : `${info.sizes[i]} B`;
      if (path === item.path) return size || (ja ? "あり" : "存在");
      return [path, size].filter(Boolean).join(" · ");
    });
    const difference =
      info.lines != null
        ? `${info.lines} 行`
        : info.cells != null
          ? `${info.cells} ${ja ? "セル" : "个单元格"}`
          : "—";
    // Never use an archive member path as a filesystem path. An ordinal
    // also keeps same-named and case-only variants distinct on Windows.
    const filename = pages
      ? `file-${String(index + 1).padStart(5, "0")}.html`
      : null;
    const href = pages
      ? `${encodeURIComponent(pages.folder)}/${filename}`
      : `#file-${index}`;
    files[index] = row(
      [
        info.name,
        info.folder,
        info.status,
        info.type,
        difference,
        ...paths,
        remark,
      ],
      item.status,
      model.full ? { index, href } : null,
      model.reviewColumns,
    );
    return filename;
  }
  function add(source, index) {
    const item =
      applyRules && source.details?.sameText !== undefined
        ? expandEqualText(
            source,
            (compareTexts ??= textComparator(report.rules)),
          )
        : source;
    const info = fileInfo(item, model);
    const filename = write ? null : list(item, index, info);
    if (!model.full) return;
    const back =
      (pages ? "../" + encodeURIComponent(pages.index) : "") +
      "#entry-" +
      index;
    const section = detail(item, info, model, index, back);
    if (pages) {
      const draft = ja
        ? "この比較には未保存の編集が含まれています。"
        : "本次比较包含未保存的编辑。";
      const header = `<header><b>wiiMerge · ${ja ? "ファイル差分の詳細" : "文件差分明细"}</b><div class="meta">${sources}</div>${report.draft ? `<p class="warning">${draft}</p>` : ""}</header>`;
      return {
        filename,
        content: page(
          displayPath(item, model) + " · wiiMerge",
          header + section,
          section.includes('<div class="diff">'),
          ja,
        ),
      };
    }
    if (write) write(section);
    else sections[index] = section;
  }
  function header() {
    const overview = table(
      [
        ...model.fileHeaders,
        ja ? "内容の差分" : "内容差分",
        ...model.sources.map(([label]) => label),
        ja ? "説明" : "说明",
      ],
      files.join(""),
      model.reviewColumns,
    );
    const listTitle = ja ? "ファイル差分一覧" : "文件差分一览";
    const folderTitle = ja ? "フォルダーとアーカイブ" : "文件夹与归档";
    const split = ja
      ? "ファイル名をクリックすると詳細が開きます。移動や共有の際は、一覧と同じ場所にある詳細フォルダーも含めてください。"
      : "点击文件名打开独立明细页。移动或分享报告时，请同时保留旁边的明细文件夹。";
    const draft = ja
      ? "未保存のマージ内容を含みます。編集した項目は原文のまま比較しています。"
      : "包含未保存的合并编辑，编辑条目按原文比较。";
    const error = ja
      ? "比較できなかった項目があります。エラーの詳細をご確認ください。"
      : "部分条目未能比较，请查看错误详情。";
    const unit = ja ? "件" : "项";
    return `${model.summaryRow ? stats(statusStatistics(model.summary, model.statuses, model.language)) : ""}<header><b>wiiMerge</b><h1>${pages ? listTitle : escape(model.title)}</h1>
${pages ? `<p>${split}</p>` : ""}
<div class="meta">${ja ? "作成日時" : "生成时间"} ${escape(report.createdAt)} · ${ja ? "所要時間" : "耗时"} ${escape(report.durationMs)} ms · ${ja ? "合計" : "共"} ${escape(model.summary.total)} ${unit} · ${ja ? "除外" : "排除"} ${escape(report.summary.excluded)} ${unit}</div>
<p>${sources}</p><div class="counts">${counts}</div>
<p class="meta">${escape(model.note)}</p>
${model.summary.error ? `<p class="warning">${error}</p>` : ""}
${archiveNotes}${report.draft ? `<p class="warning">${draft}</p>` : ""}
<nav>${folders ? `<a href="#folders">${folderTitle}</a>` : ""}<a href="#files">${listTitle}</a><a href="#rules">${ja ? "比較ルール" : "比较规则"}</a></nav></header>
${folders ? `<section id="folders"><h2>${folderTitle}${ja ? "の差分一覧" : "差分一览"}</h2>${folders}</section>` : ""}
<section id="files"><h2>${listTitle}</h2>${model.reviewColumns ? reviewNotice(ja) : ""}${overview}</section>`;
  }
  const title = ja ? "wiiMerge 比較レポート" : "wiiMerge 比较报告";
  const rules = `
<details id="rules"><summary>${ja ? "今回の比較ルール" : "本次比较规则"}</summary><pre>${escape(JSON.stringify(report.rules, null, 2))}</pre></details>
`;
  if (write) {
    report.items.forEach((item, i) => list(item, i, fileInfo(item, model)));
    write(pageStart(title, ja) + header());
    files.length = 0;
  }
  function finish() {
    if (write) return write(rules + pageEnd(model.full, ja));
    return page(
      title,
      header() + sections.join("") + rules,
      !pages && model.full,
      ja,
    );
  }
  return { add, finish };
}
