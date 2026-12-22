import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  File,
  FileCode2,
  Folder,
  WrapText,
} from "lucide-react";
import { diffChars } from "diff";
import { PAIR_STATUSES as LABELS } from "../core/labels.mjs";
import {
  excelNavigation,
  readOnlyNavigation,
  sheetPosition,
} from "../core/navigation.mjs";
import { ToolButton, ToolbarSlot } from "./WorkspaceControls.jsx";
import DiffMap from "./DiffMap.jsx";
import useDiffViewport from "./useDiffViewport.js";
import { useMapSelection, useRowWindow } from "./useMapSelection.js";
import { t, useLanguage } from "./i18n.js";
import { decompileNotice } from "../core/language.mjs";

function bytes(value) {
  return value == null
    ? t("不存在")
    : value < 1024
      ? `${value} B`
      : value < 1048576
        ? `${(value / 1024).toFixed(1)} KB`
        : `${(value / 1048576).toFixed(1)} MB`;
}

// Keep the preface outside the source rows so line numbers, filters and
// navigation continue to refer to the original decompiler output.
export function DecompilePreface({ details, colSpan }) {
  const language = useLanguage();
  const mismatch = "按当前规则文本一致，但原始字节不同。";
  return (
    <tr>
      <td className="decompile-preface" colSpan={colSpan}>
        <div className="match-note decompile-note">
          <FileCode2 size={15} aria-hidden="true" />
          <code>{decompileNotice(language)}</code>
          {details.note?.endsWith(mismatch) && <strong>{t(mismatch)}</strong>}
        </div>
      </td>
    </tr>
  );
}

export function CharacterDiff({ left, right, side }) {
  const changes = useMemo(
    () =>
      left?.length + right?.length < 4000
        ? diffChars(left ?? "", right ?? "")
        : null,
    [left, right],
  );
  if (!changes) return side === "left" ? left : right;
  return changes
    .filter((c) => (side === "left" ? !c.added : !c.removed))
    .map((c, i) => (
      <span key={i} className={c.added || c.removed ? "character-change" : ""}>
        {c.value}
      </span>
    ));
}

export default function ReadOnlyDetail({
  item,
  toolbarHost,
  showNavigation = true,
  showTextNavigation = false,
}) {
  const d = item.details;
  const archive = d?.kind === "archive";
  const [diffOnly, setDiffOnly] = useState(false),
    [wrap, setWrap] = useState(true),
    [navLimit, setNavLimit] = useState(500);
  const [sheet, setSheet] = useState("all");
  const scroll = useRef(null);
  const rows = useMemo(
    () =>
      d?.kind === "text"
        ? diffOnly
          ? d.rows.filter((r) => r.status !== "equal")
          : d.rows
        : d?.kind === "excel"
          ? sheet === "all"
            ? d.changes
            : d.changes.filter((r) => sheet === r.sheet)
          : [],
    [d, diffOnly, sheet],
  );
  const changes = useMemo(
    () =>
      rows
        .map((r, i) => (r.status !== "equal" ? i : -1))
        .filter((i) => i !== -1),
    [rows],
  );
  const navigation = useMemo(
    () =>
      d?.kind === "excel"
        ? excelNavigation(d, rows, sheet)
        : readOnlyNavigation(rows, changes),
    [d, rows, sheet, changes],
  );
  const selection = useMapSelection(navigation);
  const { current: cursor, target, step, jump, reset } = selection;
  const excel = d?.kind === "excel";
  const gap = excel && target && cursor < 0 ? target : null;
  const selected = excel ? (gap?.next ?? cursor) : target?.position;
  // The Excel model retains only differing cells. Add a temporary position
  // between them for a selected sheet row without claiming to know its values.
  const displayRows = useMemo(() => {
    if (!excel) return rows;
    const ordered = navigation.ranges.map(({ index }) => rows[index]);
    if (gap) ordered.splice(gap.next, 0, null);
    return ordered;
  }, [excel, navigation, rows, gap]);
  const { start, end, previous, more } = useRowWindow(
    scroll,
    "data-row",
    target,
    selected,
    displayRows.length,
    500,
  );
  const positionAt = useMemo(
    () => (index) => {
      if (!excel) return { mapStart: index, mapEnd: index + 1 };
      if (gap && index === gap.next)
        return { mapStart: gap.position, mapEnd: gap.position + 1 };
      return navigation.ranges[gap && index > gap.next ? index - 1 : index];
    },
    [navigation, excel, gap],
  );
  const viewport = useDiffViewport(scroll, {
    selector: "[data-row]",
    attribute: "data-row",
    positionAt,
    leftTotal: navigation.leftTotal,
    rightTotal: navigation.rightTotal,
    mapTotal: navigation.mapTotal,
    version: `${start}:${end}:${wrap}`,
  });
  useEffect(() => {
    const key = (event) => {
      if (changes.length && event.key === "F7") {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step, changes]);
  return (
    <>
      <ToolbarSlot host={toolbarHost}>
        {(d?.kind === "excel" || d?.kind === "text") && (
          <>
            <ToolButton
              icon={ArrowUp}
              label={t("上一处差异")}
              shortcut="Shift+F7"
              disabled={!changes.length}
              onClick={() => step(-1)}
            />
            <ToolButton
              icon={ArrowDown}
              label={t("下一处差异")}
              shortcut="F7"
              disabled={!changes.length}
              onClick={() => step(1)}
            />
            <span className="workspace-tool-count">
              {cursor < 0 ? 0 : cursor + 1} / {changes.length}
            </span>
          </>
        )}
        {d?.kind === "excel" && (
          <select
            className="workspace-sheet-select"
            aria-label={t("工作表")}
            value={sheet}
            onChange={(e) => {
              setSheet(e.target.value);
              reset();
              setNavLimit(500);
            }}
          >
            <option value="all">{t("全部工作表")}</option>
            {d.sheets.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name} · {t(LABELS[s.status])}
              </option>
            ))}
          </select>
        )}
        {d?.kind === "text" && (
          <>
            <label className="check-inline version-filter">
              <input
                type="checkbox"
                checked={diffOnly}
                onChange={(e) => {
                  setDiffOnly(e.target.checked);
                  reset();
                  setNavLimit(500);
                }}
              />
              {t("只看差异")}
            </label>
            <ToolButton
              icon={WrapText}
              label={t("自动换行")}
              active={wrap}
              onClick={() => setWrap((v) => !v)}
            />
          </>
        )}
      </ToolbarSlot>
      {d?.kind === "text" && item.type !== "class" && d.note && (
        <div className="match-note">
          <FileCode2 size={15} />
          {t(d.note)}
        </div>
      )}
      {d?.truncated && (
        <div className="inline-warning">
          <CircleAlert size={14} />
          {d.contextOmitted
            ? t(
                "文本较长，已省略一致行；最多保留 12,000 行差异，统计包含完整输入。",
              )
            : t("明细超过 12,000 条，已截断；统计总数仍包含完整输入。")}
        </div>
      )}
      <div className="detail-with-map">
        {showNavigation && ["excel", "text"].includes(d?.kind) && (
          <aside className="hunk-navigation excel-navigation">
            <b>
              {t("差分导航")} <span>{changes.length}</span>
            </b>
            <DiffMap
              navigation={navigation}
              selection={selection}
              viewport={viewport}
            />
            <details className="text-navigation" hidden={!showTextNavigation}>
              <summary>{t("文本导航")}</summary>
              {navigation.ranges.slice(0, navLimit).map((range, i) => (
                <button
                  key={i}
                  className={cursor === i ? "active" : ""}
                  onClick={() => jump(i)}
                >
                  <strong>{range.label}</strong>
                </button>
              ))}
              {changes.length > navLimit && (
                <button onClick={() => setNavLimit((n) => n + 500)}>
                  {t("继续显示差分")}
                </button>
              )}
            </details>
          </aside>
        )}
        <div className="diff-scroll" ref={scroll}>
          {start > 0 && (
            <button className="load-more" onClick={previous}>
              {t("加载前面的行")}
            </button>
          )}
          {item.error ? (
            <div className="detail-empty error-detail">
              <CircleAlert size={32} />
              <h3>{t("此条目未能比较")}</h3>
              <p>{t(item.error)}</p>
              <small>{t("该条目不会计入“一致”，请修正输入后重新比较。")}</small>
            </div>
          ) : d?.kind === "text" ? (
            <table className={`text-diff ${wrap ? "wrap" : "nowrap"}`}>
              <colgroup>
                <col className="line-col" />
                <col className="content-col" />
                <col className="line-col" />
                <col className="content-col" />
              </colgroup>
              <thead>
                <tr>
                  <th colSpan={2}>
                    <span className="side-tag left">A</span>
                    {item.leftPath ?? t("左侧不存在")}
                    <span>{t("{n} 行", { n: d.leftLines })}</span>
                  </th>
                  <th colSpan={2}>
                    <span className="side-tag right">B</span>
                    {item.rightPath ?? t("右侧不存在")}
                    <span>{t("{n} 行", { n: d.rightLines })}</span>
                  </th>
                </tr>
                {item.type === "class" && (
                  <DecompilePreface details={d} colSpan={4} />
                )}
              </thead>
              <tbody>
                {displayRows.slice(start, end).map((r, offset) => {
                  const i = start + offset;
                  return (
                    <tr
                      key={i}
                      data-row={i}
                      className={`${r.status} ${selected === i ? "focused-row" : ""}`}
                    >
                      <td className="line-number">{r.leftLine ?? ""}</td>
                      <td
                        className={`code-cell ${r.left === null ? "missing" : ""}`}
                      >
                        <span className="line-marker">
                          {r.status === "removed" || r.status === "changed"
                            ? "−"
                            : " "}
                        </span>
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
                      <td className="line-number">{r.rightLine ?? ""}</td>
                      <td
                        className={`code-cell ${r.right === null ? "missing" : ""}`}
                      >
                        <span className="line-marker">
                          {r.status === "added" || r.status === "changed"
                            ? "+"
                            : " "}
                        </span>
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
          ) : d?.kind === "excel" ? (
            <table className="excel-diff">
              <thead>
                <tr>
                  <th>{t("工作表 / 位置")}</th>
                  <th>{t("状态")}</th>
                  <th>{t("左侧值")}</th>
                  <th>{t("右侧值")}</th>
                </tr>
              </thead>
              <tbody>
                {displayRows.slice(start, end).map((r, offset) => {
                  const i = start + offset;
                  if (!r) {
                    const cell = sheetPosition(navigation, gap.position);
                    return (
                      <tr key="gap" className="focused-row" data-row={i}>
                        <td>
                          <b>{cell.name}</b>
                          <small>{t("第 {n} 行", { n: cell.row })}</small>
                        </td>
                        <td colSpan={3}>{t("该位置没有可显示的差异单元格")}</td>
                      </tr>
                    );
                  }
                  return (
                    <tr
                      key={i}
                      data-row={i}
                      className={`${r.status} ${selected === i ? "focused-row" : ""}`}
                    >
                      <td>
                        <b>{r.sheet}</b>
                        <small>
                          {r.column}
                          {r.leftRow ?? "—"} → {r.column}
                          {r.rightRow ?? "—"}
                          {r.key && (
                            <span>{t("主键 {key}", { key: r.key })}</span>
                          )}
                        </small>
                      </td>
                      <td>
                        <span className={`status-pill ${r.status}`}>
                          {t(LABELS[r.status])}
                        </span>
                      </td>
                      <td>{r.left}</td>
                      <td>{r.right}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : d?.kind === "directory" ? (
            <div className="detail-empty">
              <Folder size={34} />
              <h3>{t("空文件夹比较")}</h3>
              <p>{t(d.note)}</p>
            </div>
          ) : archive || d?.kind === "binary" ? (
            <div className="binary-detail">
              <div className="binary-icon">
                {archive ? <Archive size={34} /> : <File size={34} />}
              </div>
              <h3>
                {archive
                  ? t("归档指纹一致")
                  : item.status === "equal"
                    ? t("文件内容完全一致")
                    : t("二进制内容比较")}
              </h3>
              <p>{t(d.note)}</p>
              <div className="hash-cards">
                {["left", "right"].map((side, i) => (
                  <div key={side}>
                    <label>
                      <span className={`side-tag ${side}`}>
                        {i ? "B" : "A"}
                      </span>
                      {i ? t("右侧") : t("左侧")}
                      <span>{bytes(item[`${side}Size`])}</span>
                    </label>
                    <small>{archive ? "MD5" : "SHA-256"}</small>
                    <code>
                      {archive ? d.md5 : (d[`${side}Hash`] ?? t("文件不存在"))}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {!item.error &&
            ["text", "excel"].includes(d?.kind) &&
            !displayRows.length && (
              <div className="detail-empty">
                <CheckCheck size={32} />
                <h3>
                  {d?.equal
                    ? t("按当前规则，内容一致")
                    : t("此视图没有单元格差异")}
                </h3>
                <p>
                  {d?.kind === "excel"
                    ? t(
                        "可在上方查看新增、移除的工作表。样式、图表和宏不参与比较。",
                      )
                    : diffOnly
                      ? t("当前没有需要显示的不同内容。")
                      : t("两侧均为空文本或内容已被规则忽略。")}
                </p>
              </div>
            )}
          {displayRows.length > end && (
            <button className="load-more" onClick={more}>
              {t("继续加载 500 行（{end} / {total}）", {
                end,
                total: displayRows.length,
              })}
              <ChevronDown size={14} />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
