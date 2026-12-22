import { useSyncExternalStore } from "react";
import { DEFAULT_LANGUAGE, validLanguage } from "../core/language.mjs";
import main from "./ja-main.js";
import diff from "./ja-diff.js";
import core, { translateMessage } from "../core/ja-core.mjs";

const dictionary = Object.assign(Object.create(null), core, main, diff);
const listeners = new Set();
let current = DEFAULT_LANGUAGE;
const channel =
  typeof window !== "undefined" && window.BroadcastChannel
    ? new BroadcastChannel("wiimerge-language")
    : null;

function applyLanguage(value) {
  if (!validLanguage(value)) return;
  current = value;
  document.documentElement.lang = value === "zh" ? "zh-CN" : "ja";
  document.title =
    value === "zh" ? "wiiMerge · 差异，一目了然" : "wiiMerge · 差分をひと目で";
  for (const listen of listeners) listen();
}

if (channel) channel.onmessage = (e) => applyLanguage(e.data);

// WebView2 changes its local port across launches. Store the language with
// the desktop profile, independently of comparison rules or input data.
export async function initializeLanguage() {
  let saved;
  try {
    saved = window.wiiMerge?.loadLanguage
      ? await window.wiiMerge.loadLanguage()
      : localStorage.getItem("wiimerge-language");
  } catch {
    // An unavailable desktop preference file should not prevent startup.
  }
  applyLanguage(validLanguage(saved) ? saved : DEFAULT_LANGUAGE);
}

export async function setLanguage(value) {
  if (!validLanguage(value) || current === value) return;
  applyLanguage(value);
  channel?.postMessage(value);
  try {
    if (window.wiiMerge?.saveLanguage)
      await window.wiiMerge.saveLanguage(value);
    else localStorage.setItem("wiimerge-language", value);
  } catch {
    window.alert(t("语言设置未能保存，本次切换仅在当前会话生效。"));
  }
}

function subscribe(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
const getLanguage = () => current;
export const useLanguage = () => useSyncExternalStore(subscribe, getLanguage);

// Only UI strings are translated. Substitution happens afterwards so file
// paths, user data and placeholder-like text remain byte-for-byte unchanged.
export function t(key, params) {
  if (typeof key !== "string") return key;
  const message =
    current === "ja"
      ? (dictionary[key] ?? translateMessage(key, dictionary))
      : key;
  return params
    ? message.replace(/\{(\w+)\}/g, (token, name) =>
        Object.hasOwn(params, name) ? params[name] : token,
      )
    : message;
}
