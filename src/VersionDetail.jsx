import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CircleAlert } from "lucide-react";
import { MISSING_LABEL, VERSION_LABELS } from "../core/inputs.mjs";
import Pagination, { PAGE_SIZE, usePagination } from "./Pagination.jsx";
import { ToolbarSlot, ToolButton } from "./WorkspaceControls.jsx";

const statuses = { changed: "有差异", missing: MISSING_LABEL, equal: "一致" };

export default function VersionDetail({ item, toolbarHost }) {
  const details = item.details;
  const kind = details?.kind;
  const versions = VERSION_LABELS.slice(0, item.versions.length);
  const [onlyDifferences, setOnlyDifferences] = useState(false);
  const [sheet, setSheet] = useState("");
  const [selected, setSelected] = useState(-1);
  const focusedRow = useRef(null);
  const rows = useMemo(() => {
    if (kind === "text")
      return onlyDifferences
        ? details.rows.filter((row) => row.status !== "equal")
        : details.rows;
    if (kind !== "excel") return [];
    const bySheet = new Map(details.sheets.map((s) => [s.name, []]));
    for (const row of details.changes) bySheet.get(row.sheet).push(row);
    return details.sheets
      .filter((s) => !sheet || s.name === sheet)
      .flatMap((s) => [s, ...bySheet.get(s.name)]);
  }, [details, kind, onlyDifferences, sheet]);
  const differences = useMemo(
    () => rows.flatMap((row, index) => (row.status !== "equal" ? [index] : [])),
    [rows],
  );
  const paging = usePagination(rows, JSON.stringify([sheet, onlyDifferences]));
  const position = differences.indexOf(selected);
  const jump = (step) => {
    if (!differences.length) return;
    const start = position < 0 && step < 0 ? 0 : position;
    const index =
      differences[(start + step + differences.length) % differences.length];
    paging.go(Math.floor(index / PAGE_SIZE));
    setSelected(index);
  };
  useEffect(() => {
    focusedRow.current?.scrollIntoView({ block: "nearest" });
  }, [selected, paging.page]);
  useEffect(() => {
    if (!differences.length) return;
    const handle = (event) => {
      if (event.key === "F7") {
        event.preventDefault();
        jump(event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });

  if (item.error)
    return (
      <div className="detail-empty error-detail">
        <CircleAlert size={32} />
        <h3>此条目未能比较</h3>
        <p>{item.error}</p>
      </div>
    );

  return (
    <>
      <ToolbarSlot host={toolbarHost}>
        <span className={`status-pill ${item.status}`}>
          {statuses[item.status]}
        </span>
        {(kind === "text" || kind === "excel") && (
          <>
            <ToolButton
              icon={ArrowUp}
              label="上一处差异"
              shortcut="Shift+F7"
              disabled={!differences.length}
              onClick={() => jump(-1)}
            />
            <ToolButton
              icon={ArrowDown}
              label="下一处差异"
              shortcut="F7"
              disabled={!differences.length}
              onClick={() => jump(1)}
            />
            <span className="workspace-tool-count">
              {position + 1} / {differences.length}
            </span>
          </>
        )}
        {kind === "text" && (
          <label className="check-inline version-filter">
            <input
              type="checkbox"
              checked={onlyDifferences}
              onChange={(event) => {
                setOnlyDifferences(event.target.checked);
                setSelected(-1);
              }}
            />
            只看差异
          </label>
        )}
        {kind === "excel" && (
          <select
            className="workspace-sheet-select"
            aria-label="工作表"
            value={sheet}
            onChange={(event) => {
              setSheet(event.target.value);
              setSelected(-1);
            }}
          >
            <option value="">全部工作表</option>
            {details.sheets.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name} · {statuses[s.status]}
              </option>
            ))}
          </select>
        )}
      </ToolbarSlot>
      {details.truncated && (
        <div className="inline-warning">
          <CircleAlert size={14} />
          {details.contextOmitted
            ? "长文本已省略一致行；最多显示 12,000 行差异。"
            : "明细最多显示 12,000 条，统计包含完整输入。"}
        </div>
      )}
      <Pagination paging={paging} label="多路差分分页" />
      <div className="diff-scroll version-diff-scroll">
        <table
          className="version-diff"
          aria-label="多路差分明细"
          style={{
            minWidth: versions.length * 150 + (kind === "text" ? 0 : 130),
          }}
        >
          <thead>
            <tr>
              {kind !== "text" && (
                <th className="version-position" scope="col">
                  {kind === "excel" ? "工作表 / 位置" : "属性"}
                </th>
              )}
              {item.versions.map((version, i) => (
                <th key={versions[i]} scope="col">
                  <div className="version-heading" title={version?.path}>
                    <span className="side-tag" data-version={versions[i]}>
                      {versions[i]}
                    </span>
                    <span>
                      {version
                        ? version.path.split(/[\\/]/).pop()
                        : "文件不存在"}
                    </span>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          {kind === "binary" ? (
            <tbody>
              <tr>
                <th scope="row">字节数</th>
                {item.versions.map((version, i) => (
                  <td key={versions[i]}>{version?.size ?? "—"}</td>
                ))}
              </tr>
              <tr className={item.status !== "equal" ? "is-difference" : ""}>
                <th scope="row">SHA-256</th>
                {details.hashes.map((value, i) => (
                  <td
                    className={`version-value ${value === null ? "is-absent" : ""}`}
                    key={versions[i]}
                  >
                    <code>{value ?? "—"}</code>
                  </td>
                ))}
              </tr>
            </tbody>
          ) : (
            <tbody>
              {paging.rows.map((row, i) => {
                const index = paging.page * PAGE_SIZE + i;
                const active = selected === index;
                const sheetSummary = !!row.rowCounts;
                const values = sheetSummary ? row.rowCounts : row.values;
                return (
                  <tr
                    key={index}
                    ref={active ? focusedRow : undefined}
                    className={[
                      row.status !== "equal" && "is-difference",
                      active && "focused-row",
                      sheetSummary && "version-sheet-row",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    {kind === "excel" && (
                      <th scope="row">
                        {sheetSummary
                          ? row.name
                          : `${row.sheet} · ${row.column} 列`}
                        {sheetSummary && <small>{statuses[row.status]}</small>}
                        {row.key && <small>主键 {row.key}</small>}
                      </th>
                    )}
                    {values.map((value, side) => (
                      <td
                        key={versions[side]}
                        className={`version-value ${value === null ? "is-absent" : ""}`}
                      >
                        {sheetSummary ? (
                          value === null ? (
                            "—"
                          ) : (
                            `${value} 行`
                          )
                        ) : (
                          <div className="version-content">
                            <span className="version-line">
                              {value ? (value.line ?? value.row) : "—"}
                            </span>
                            <span>{value?.text ?? value?.value}</span>
                          </div>
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          )}
        </table>
        {kind !== "binary" && !rows.length && (
          <div className="detail-empty">没有可显示的差分明细</div>
        )}
      </div>
    </>
  );
}
