import { once } from "node:events";
import { Readable } from "node:stream";
import { ZipFile } from "yazl";
import { columnName } from "./rules.mjs";
import { REVIEW_HEADERS } from "./report-model.mjs";

// The report is append-only. Generate the small subset of SpreadsheetML it
// needs directly, without keeping a worksheet, row and style object per cell.
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const office =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006";
const rel = `${xml}<Relationships xmlns="${pkg}/relationships">`;
const endRel = "</Relationships>";
const content = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const entities = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
  "\r": "&#13;",
};
function escape(value) {
  return value.replace(/[&<>"'\r]/g, (c) => entities[c]);
}

// Excel decodes literal _xHHHH_ sequences. Quote their leading underscore
// before encoding non-XML control characters in Excel's own escape syntax.
function stringXml(value) {
  const text =
    value.length <= 32767
      ? value
      : value.slice(0, 32720).replace(/\p{Cs}$/u, "") +
        "\n[超过 Excel 单元格字符限制，已截断]";
  return escape(
    text
      .toWellFormed()
      .replace(/_(?=x[0-9a-fA-F]{4}_)/g, "_x005F_")
      .replace(
        /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g,
        (c) =>
          "_x" +
          c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0") +
          "_",
      ),
  );
}

// Text, line numbers and missing sides are styled independently: a line
// added on the right must not highlight an empty cell on the left.
const palette = {
  normal: "FFFFFF",
  header: "2E75B6",
  review: "A9D08E",
  statistics: "E6F0FA",
  line: "EFEFEF",
  difference: "F0CE00",
  gap: "BFBFBF",
  notice: "F2F6FA",
};
const styles = new Map(
  Object.keys(palette).map((name, i) => [name, 1 + i * 2]),
);
function stylesXml() {
  const font = (attributes) =>
    `<font>${attributes}<sz val="11"/><name val="Calibri"/></font>`;
  const patterns = Object.values(palette).map(
    (c) =>
      `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`,
  );
  const xfs = Object.keys(palette).flatMap((key, i) =>
    [0, 1].map((link) => {
      const font =
        key === "header"
          ? 2 + link
          : key === "review"
            ? 4
            : key === "statistics"
              ? 5
              : key === "notice"
                ? 6
                : link;
      const horizontal = ["header", "review"].includes(key)
        ? "center"
        : key === "line"
          ? "right"
          : "left";
      return `<xf numFmtId="0" fontId="${font}" fillId="${i + 2}" borderId="${key === "review" ? 1 : 0}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${horizontal}" vertical="center" wrapText="1"/></xf>`;
    }),
  );
  const base = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>';
  const border = ["left", "right", "top", "bottom"]
    .map((side) => `<${side} style="thin"><color rgb="FF57794B"/></${side}>`)
    .join("");
  return `${xml}<styleSheet xmlns="${main}">
<fonts count="7">${font("")}${font('<u/><color rgb="FF2356B8"/>')}${font('<b/><color rgb="FFFFFFFF"/>')}${font('<b/><u/><color rgb="FFFFFFFF"/>')}${font('<b/><color rgb="FF152611"/>')}${font('<b/><color rgb="FF1C4875"/>')}${font('<color rgb="FF38605B"/>')}</fonts>
<fills count="${patterns.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${patterns.join("")}</fills>
<borders count="2"><border/><border>${border}</border></borders><cellStyleXfs count="1">${base}</cellStyleXfs>
<cellXfs count="${xfs.length + 1}">${base}${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

// Intern frequent labels and paths. Unique large source lines stay inline,
// so the shared strings index doesn't retain a second copy of all input.
class Strings {
  index = new Map();
  count = 0;
  data = `${xml}<sst xmlns="${main}">`;
  chunks = [];
  cell(value) {
    let index = this.index.get(value);
    if (index === undefined) {
      const encoded = stringXml(value);
      if (
        (value.length > 160 || this.index.size >= 8192) &&
        !/_x[0-9A-F]{4}_/.test(encoded)
      )
        return `t="inlineStr"><is><t xml:space="preserve">${encoded}</t></is></c>`;
      // Control-character escapes need shared strings for compatibility
      // with ExcelJS. Chunk these too, even when they cannot be interned.
      index = this.count++;
      this.data += `<si><t xml:space="preserve">${encoded}</t></si>`;
      if (this.data.length >= 131072) {
        this.chunks.push(Buffer.from(this.data));
        this.data = "";
      }
      if (this.index.size < 8192 && value.length <= 160)
        this.index.set(value, index);
    }
    return `t="s"><v>${index}</v></c>`;
  }

  finish() {
    this.chunks.push(Buffer.from(this.data + "</sst>"));
    this.index.clear();
    return Readable.from(this.chunks);
  }
}

class Worksheet {
  rows = 0;
  merges = [];
  links = [];
  relations = [];
  chunks = [];
  data = "";
  constructor(
    name,
    widths,
    strings,
    { table, reviewColumns, statistics } = {},
  ) {
    this.contentWidth = widths.length;
    this.reviewColumns = reviewColumns;
    if (reviewColumns) widths = [...widths, 16, 18, 38];
    this.name = name;
    this.strings = strings;
    this.columns = widths.map((_, i) => columnName(i + 1));
    const frozen = statistics ? 2 : 1;
    this.filter = table ? frozen : null;
    const pane = table
      ? `xSplit="1" topLeftCell="B${frozen + 1}" activePane="bottomRight"`
      : `topLeftCell="A${frozen + 1}" activePane="bottomLeft"`;
    const cols = widths.map(
      (w, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`,
    );
    this.view = `<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${frozen}" state="frozen" ${pane}/></sheetView></sheetViews><cols>${cols.join("")}</cols><sheetData>`;
    if (statistics) this.row([statistics], "statistics", 24, 1);
  }

  header(values, height = 24, mergeFrom = 0) {
    return this.row(values, "header", height, mergeFrom, true);
  }

  dataRow(values, style) {
    return this.row(values, style, 0, 0, true);
  }

  row(
    values,
    style = "normal",
    height = 0,
    mergeFrom = 0,
    includeReview = false,
  ) {
    const row = ++this.rows;
    if (row > 1048576)
      throw new Error("Excel 单张工作表超过 1,048,576 行，请按文件分表导出。");
    const columns =
      includeReview && this.reviewColumns ? this.columns.length : values.length;
    const byCell = Array.isArray(style);
    this.data += `<row r="${row}"${height ? ` ht="${height}" customHeight="1"` : ""}>`;
    for (let i = 0; i < columns; i++) {
      if (mergeFrom && i >= mergeFrom && i < this.contentWidth) continue;
      const review = i >= this.contentWidth;
      const heading = review && style === "header";
      const value = heading ? REVIEW_HEADERS[i - this.contentWidth] : values[i];
      const cellStyle = heading
        ? "review"
        : review
          ? "normal"
          : byCell
            ? style[i]
            : style;
      const styleId = styles.get(cellStyle) ?? styles.get("normal");
      const address = this.columns[i] + row;
      // Excel can open at most 65,530 hyperlinks per sheet. Keep the
      // destination as text for any later entries in an enormous file list.
      const link = this.links.length < 65530 && value?.hyperlink;
      if (link) {
        const id = this.links.length + 1;
        // Some readers treat relationship XML as Latin-1. Character
        // references keep worksheet names intact in those readers too.
        const target = escape(link).replace(
          /[^\x00-\x7f]/gu,
          (c) => "&#" + c.codePointAt(0) + ";",
        );
        this.links.push(`<hyperlink ref="${address}" r:id="rId${id}"/>`);
        this.relations.push(
          `<Relationship Id="rId${id}" Type="${office}/hyperlink" Target="${target}" TargetMode="External"/>`,
        );
      }
      this.data += `<c r="${address}" s="${link ? styleId + 1 : styleId}"`;
      if (value == null) this.data += "/>";
      else if (typeof value === "number") this.data += `><v>${value}</v></c>`;
      else {
        let label = value.hyperlink ? value.text : value;
        if (value.hyperlink && !link)
          label += " (" + value.hyperlink.slice(1) + ")";
        this.data += " " + this.strings.cell(label);
      }
    }
    this.data += "</row>";
    if (mergeFrom && mergeFrom < this.contentWidth)
      this.merges.push(
        `<mergeCell ref="${this.columns[mergeFrom - 1]}${row}:${this.columns[this.contentWidth - 1]}${row}"/>`,
      );
    if (this.data.length >= 131072) this.flush();
    return row;
  }

  flush() {
    this.chunks.push(Buffer.from(this.data));
    this.data = "";
  }

  finish() {
    const range = `${this.columns.at(-1)}${this.rows}`;
    const start = `${xml}<worksheet xmlns="${main}" xmlns:r="${office}"><dimension ref="A1:${range}"/>${this.view}`;
    if (this.chunks.length) this.chunks.unshift(Buffer.from(start));
    else this.data = start + this.data;
    this.data += "</sheetData>";
    if (this.filter)
      this.data += `<autoFilter ref="A${this.filter}:${this.columns.at(-1)}${this.filterEnd ?? this.rows}"/>`;
    if (this.merges.length)
      this.data += `<mergeCells count="${this.merges.length}">${this.merges.join("")}</mergeCells>`;
    if (this.links.length)
      this.data += `<hyperlinks>${this.links.join("")}</hyperlinks>`;
    this.data += "</worksheet>";
    this.flush();
  }
}

const fast = { compressionLevel: 3 };

export class ReportWorkbook {
  #names = [];
  #strings = new Strings();
  #zip = new ZipFile();
  #output = [];
  #pending = 0;

  constructor() {
    this.#zip.outputStream.on("data", (chunk) => this.#output.push(chunk));
  }

  sheet(name, widths, options) {
    const sheet = new Worksheet(name, widths, this.#strings, options);
    sheet.id = this.#names.push(name);
    return sheet;
  }

  async commit(sheet) {
    sheet.finish();
    const name = `sheet${sheet.id}.xml`;
    if (sheet.relations.length)
      this.#zip.addBuffer(
        Buffer.from(rel + sheet.relations.join("") + endRel),
        "xl/worksheets/_rels/" + name + ".rels",
        fast,
      );
    // Stream large sheets. Use a small batch for tiny tabs and wait for the
    // ZIP writer to catch up before allocating more deflate contexts.
    const file = "xl/worksheets/" + name;
    if (sheet.chunks.length === 1 && ++this.#pending < 32)
      this.#zip.addBuffer(sheet.chunks[0], file, fast);
    else {
      this.#pending = 0;
      const stream = Readable.from(sheet.chunks);
      this.#zip.addReadStream(stream, file, fast);
      await once(stream, "end");
    }
    sheet.chunks.length = 0;
    sheet.relations.length = 0;
    sheet.links.length = 0;
  }

  async finish(createdAt) {
    const add = (path, data) =>
      this.#zip.addBuffer(Buffer.from(data), path, fast);
    const refs = [],
      parts = [],
      names = [];
    this.#names.forEach((name, i) => {
      const id = i + 1,
        path = `worksheets/sheet${id}.xml`;
      names.push(
        `<sheet name="${escape(name)}" sheetId="${id}" r:id="rId${id}"/>`,
      );
      parts.push(
        `<Override PartName="/xl/${path}" ContentType="${content}.worksheet+xml"/>`,
      );
      refs.push(
        `<Relationship Id="rId${id}" Type="${office}/worksheet" Target="${path}"/>`,
      );
    });
    add(
      "xl/workbook.xml",
      `${xml}<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${names.join("")}</sheets></workbook>`,
    );
    add("xl/styles.xml", stylesXml());
    this.#zip.addReadStream(
      this.#strings.finish(),
      "xl/sharedStrings.xml",
      fast,
    );
    add(
      "xl/_rels/workbook.xml.rels",
      `${rel}${refs.join("")}<Relationship Id="styles" Type="${office}/styles" Target="styles.xml"/><Relationship Id="strings" Type="${office}/sharedStrings" Target="sharedStrings.xml"/>${endRel}`,
    );
    add(
      "docProps/core.xml",
      `${xml}<cp:coreProperties xmlns:cp="${pkg}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>wiiMerge</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date(createdAt).toISOString()}</dcterms:created></cp:coreProperties>`,
    );
    add(
      "_rels/.rels",
      `${rel}<Relationship Id="book" Type="${office}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="core" Type="${pkg}/relationships/metadata/core-properties" Target="docProps/core.xml"/>${endRel}`,
    );
    add(
      "[Content_Types].xml",
      `${xml}<Types xmlns="${pkg}/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/xl/workbook.xml" ContentType="${content}.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="${content}.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="${content}.sharedStrings+xml"/>
${parts.join("")}</Types>`,
    );
    this.#zip.end();
    await once(this.#zip.outputStream, "end");
    return Buffer.concat(this.#output);
  }
}
