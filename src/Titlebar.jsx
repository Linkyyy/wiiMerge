import React from "react";
import {
  ArrowLeftRight,
  ChevronDown,
  Languages,
  Minus,
  Square,
  X,
} from "lucide-react";
import { t, useLanguage, setLanguage } from "./i18n.js";
import "./language.css";

export default function Titlebar({
  title = "wiiMerge",
  children,
  compact = false,
}) {
  const api = window.wiiMerge;
  const language = useLanguage();
  return (
    <>
      {api?.runtime === "webview2" && (
        <div className="window-resize-handles" aria-hidden="true">
          {["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((edge) => (
            <div
              key={edge}
              className={`resize-${edge}`}
              onMouseDown={(e) => {
                if (e.button === 0) {
                  e.preventDefault();
                  api.windowAction("resize-" + edge);
                }
              }}
            />
          ))}
        </div>
      )}
      <header
        className={`titlebar ${compact ? "compact-titlebar" : ""}`}
        onMouseDown={(e) => {
          if (
            e.button === 0 &&
            !e.target.closest(
              "button,input,select,textarea,a,[role=tablist],[data-no-drag]",
            )
          )
            api?.windowAction?.("drag");
        }}
        onDoubleClick={(e) => {
          if (!e.target.closest("button, select, [data-no-drag]"))
            api?.windowAction?.("maximize");
        }}
      >
        {!compact && (
          <div className="titlebar-brand">
            <ArrowLeftRight size={18} />
            <strong>{title}</strong>
          </div>
        )}
        <div className="titlebar-tools">{children}</div>
        <label className="language-picker" data-no-drag>
          <Languages size={14} aria-hidden="true" />
          <select
            value={language}
            aria-label="Language / 言語 / 语言"
            onChange={(event) => setLanguage(event.target.value)}
          >
            <option value="ja" lang="ja">
              日本語
            </option>
            <option value="zh" lang="zh-CN">
              简体中文
            </option>
          </select>
          <ChevronDown size={13} aria-hidden="true" />
        </label>
        <div className="window-controls">
          <button
            aria-label={t("最小化")}
            onClick={() => api?.windowAction?.("minimize")}
          >
            <Minus size={15} />
          </button>
          <button
            aria-label={t("最大化或还原")}
            onClick={() => api?.windowAction?.("maximize")}
          >
            <Square size={13} />
          </button>
          <button
            className="window-close"
            aria-label={t("关闭窗口")}
            onClick={() => api?.windowAction?.("close")}
          >
            <X size={16} />
          </button>
        </div>
      </header>
    </>
  );
}
