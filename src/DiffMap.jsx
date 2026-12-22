import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, X } from "lucide-react";
import { mapPosition, sheetPosition } from "../core/navigation.mjs";
import { t } from "./i18n.js";

const colors = { added: "#49a97e", removed: "#db6868", changed: "#d79a31" };
function MapCanvas({
  navigation,
  selection,
  viewport,
  expanded = false,
  onExpand,
}) {
  const host = useRef(null),
    canvas = useRef(null);
  const [size, setSize] = useState({ width: 140, height: 190 });
  const { ranges, mapTotal: total, empty } = navigation;
  const { current, target, locate, jump, step } = selection;
  const position = target?.position ?? ranges[current]?.mapStart ?? 0;
  const sheet = navigation.sheets && sheetPosition(navigation, position);
  const mapLabel = t(navigation.mapLabel);
  const label = sheet
    ? `${sheet.name} · ${t("第 {n} 行", { n: sheet.row })}`
    : `${mapLabel} ${position + 1}`;

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = canvas.current,
      ratio = window.devicePixelRatio || 1;
    element.width = Math.round(size.width * ratio);
    element.height = Math.round(size.height * ratio);
    const ctx = element.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.fillStyle = "#e8edf5";
    ctx.fillRect(0, 0, size.width, size.height);
    const marker = (range) => {
      const top = Math.max(
        0,
        Math.min(size.height - 3, (range.mapStart / total) * size.height),
      );
      return {
        top,
        height: Math.min(
          size.height - top,
          Math.max(3, ((range.mapEnd - range.mapStart) / total) * size.height),
        ),
      };
    };
    for (const range of ranges) {
      const { top, height } = marker(range);
      ctx.fillStyle = colors[range.status] || colors.changed;
      ctx.fillRect(2, top, size.width - 4, height);
    }
    if (ranges[current]) {
      const { top, height } = marker(ranges[current]);
      ctx.strokeStyle = "#385ed0";
      ctx.lineWidth = 2;
      ctx.strokeRect(1, top, size.width - 2, Math.max(4, height));
    }
    const view = viewport?.map;
    if (view) {
      const top = Math.max(0, Math.min(1, view.start)) * size.height,
        height = Math.min(
          size.height - top,
          Math.max(7, (view.end - view.start) * size.height),
        );
      ctx.fillStyle = "#3f64c51a";
      ctx.fillRect(0, top, size.width, height);
      ctx.strokeStyle = "#6b82bb";
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, top + 0.5, size.width - 1, height - 1);
    }
    if (target) {
      const y = Math.min(
        size.height - 2,
        Math.floor(((position + 0.5) / total) * size.height),
      );
      ctx.fillStyle = "#385ed0";
      ctx.fillRect(0, y, size.width, 2);
    }
  }, [navigation, current, size, viewport, position, target]);
  const pointer = (event) => {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    if (!height) return;
    // Both endpoints remain reachable even when one pixel spans many rows.
    const y = event.clientY - top;
    locate(mapPosition(y < 1 ? 0 : y >= height - 1 ? 1 : y / height, total));
  };
  return (
    <div
      className="diff-map"
      role="group"
      aria-label={t("可视化差分导航")}
      data-difference-count={ranges.length}
      onDoubleClick={onExpand}
    >
      <div className="map-labels">
        <span>
          {mapLabel} · {empty ? 0 : total}
        </span>
        <span>{t("{n} 处差分", { n: ranges.length })}</span>
      </div>
      <div className="map-surface" ref={host}>
        <canvas ref={canvas} aria-hidden="true" />
        <div
          className="map-track map-unified"
          role="slider"
          tabIndex={0}
          aria-label={t("差异位置")}
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={total}
          aria-disabled={empty}
          aria-valuenow={position + 1}
          aria-valuetext={
            empty ? t("没有可定位的内容") : ranges[current]?.label || label
          }
          title={t(
            "点击或拖动定位任意行，Shift + ↑ / ↓ 逐行移动，双击切换全屏",
          )}
          onPointerDown={(event) => {
            if (empty || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            pointer(event);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              pointer(event);
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onKeyDown={(event) => {
            if (empty) return;
            const down = event.key === "ArrowDown";
            if (down || event.key === "ArrowUp") {
              const direction = down ? 1 : -1;
              if (event.shiftKey || !ranges.length)
                locate(Math.max(0, Math.min(total - 1, position + direction)));
              else step(direction);
            } else if (event.key === "Home" || event.key === "End") {
              const last = event.key === "End";
              if (event.shiftKey || !ranges.length)
                locate(last ? total - 1 : 0);
              else jump(last ? ranges.length - 1 : 0);
            } else return;
            event.preventDefault();
          }}
        />
      </div>
      <small aria-hidden="true" title={label}>
        {empty
          ? t("没有可定位的内容")
          : target
            ? label
            : t("点击或拖动定位任意行")}
      </small>
      <div className="map-legend">
        <span className="removed">{t("仅左侧")}</span>
        <span className="added">{t("仅右侧")}</span>
        <span className="changed">{t("修改")}</span>
      </div>
      {!expanded && (
        <button
          className="map-expand"
          onClick={onExpand}
          aria-label={t("放大差分导航")}
          title={t("放大全屏（也可双击导航栏）")}
        >
          <Maximize2 size={13} />
        </button>
      )}
    </div>
  );
}

export default function DiffMap(props) {
  const [expanded, setExpanded] = useState(false),
    host = useRef(null),
    dialog = useRef(null);
  useEffect(() => {
    if (!expanded) return;
    const previous = document.activeElement;
    dialog.current?.querySelector("button")?.focus();
    const key = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
      }
      if (event.key === "Tab") {
        const targets = [
          ...dialog.current.querySelectorAll('button, [tabindex="0"]'),
        ];
        const index = targets.indexOf(document.activeElement);
        event.preventDefault();
        targets[
          (index + (event.shiftKey ? -1 : 1) + targets.length) % targets.length
        ]?.focus();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      if (previous?.isConnected) previous.focus();
      else host.current?.querySelector('[role="slider"]')?.focus();
    };
  }, [expanded]);
  return (
    <>
      <div
        className="diff-map-host"
        ref={host}
        inert={expanded}
        aria-hidden={expanded || undefined}
      >
        <MapCanvas {...props} onExpand={() => setExpanded(true)} />
      </div>
      {expanded &&
        createPortal(
          <div
            className="map-fullscreen"
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-label={t("全屏差分导航")}
          >
            <header>
              <div>
                <b>{t("差分位置一览")}</b>
                <span>{t("双击导航栏或按 Esc 返回")}</span>
              </div>
              <button
                className="icon-button"
                aria-label={t("退出全屏导航")}
                onClick={() => setExpanded(false)}
              >
                <X size={19} />
              </button>
            </header>
            <MapCanvas
              {...props}
              expanded
              onExpand={() => setExpanded(false)}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
