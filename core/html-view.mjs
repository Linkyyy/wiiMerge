import { createHash } from "node:crypto";
import { colors } from "./report-model.mjs";

// The report must work from a file: URL, including a single copied detail
// page. The same trusted script runs for every document. Keep it independent
// of application imports, build-time helpers and all compared data.
const script = `
"use strict";
function highlight(row) {
  const cells = [row.cells[1],row.cells[3]];
  const text = cells.map(cell => cell.textContent);
  if (text[0].length + text[1].length >= 4000) return;
  const [a,b] = text.map(value => Array.from(value));
  let start = 0, tail = 0;
  const min = Math.min(a.length,b.length);
  while (start < min && a[start] === b[start]) start++;
  while (tail < min-start && a[a.length-tail-1] === b[b.length-tail-1]) tail++;
  [a,b].forEach((chars,i) => {
    const end = chars.length-tail;
    if (end <= start) return;
    const mark = document.createElement("mark");
    mark.textContent = chars.slice(start,end).join("");
    cells[i].replaceChildren(chars.slice(0,start).join(""),mark,chars.slice(end).join(""));
  });
}
function setup(panel) {
  const box = panel.querySelector(".scroll");
  const rows = box.querySelectorAll("tbody tr");
  const n = rows.length;
  if (!n) return;
  panel.prepend(document.querySelector("template").content.cloneNode(true));
  const find = selector => panel.querySelector(selector);
  const map = find(".map"), count = find(".count"), label = find("output");
  const marks = find("canvas").getContext("2d");
  const height = marks.canvas.height;
  const changes = [];
  const pair = !!find(".lines.pair");
  rows.forEach((row,i) => {
    if (row.className === "equal") return;
    changes.push(i);
    if (pair && row.className === "changed") highlight(row);
    marks.fillStyle = row.className === "added" ? "#49a97e" : row.className === "removed" ? "#db6868" : "#d79a31";
    marks.fillRect(0, Math.min(height-4, i*height/n), 1, Math.max(4, height/n));
  });
  const total = changes.length;
  map.setAttribute("aria-valuemax",n);
  count.textContent = "0 / " + total;
  label.textContent = label.dataset.total + n + " 行";
  const prev = find(".prev"), next = find(".next");
  prev.disabled = next.disabled = !total;
  let selected = -1, index = -1, insertion = 0;
  function select(i) {
    i = Math.max(0, Math.min(i,n-1));
    if (selected !== i) {
      rows[selected]?.classList.remove("selected");
      selected = i;
      rows[i].classList.add("selected");
      let low = 0, high = total;
      while (low < high) {
        const mid = (low+high) >> 1;
        if (changes[mid] < i) low = mid+1;
        else high = mid;
      }
      insertion = low;
      index = changes[low] === i ? low : -1;
      count.textContent = (index+1) + " / " + total;
      label.textContent = label.dataset.row + (i+1) + " / " + n + " 行";
      map.setAttribute("aria-valuenow",i+1);
      map.style.setProperty("--at",(i+0.5)*100/n+"%");
    }
    const row = rows[i];
    const head = find("thead").offsetHeight;
    const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += top - head - Math.max(0,(box.clientHeight - head - row.offsetHeight)/2);
  }
  function step(d) {
    const nextIndex = index >= 0 ? index+d : insertion+(d<0 ? -1 : 0);
    if (total) select(changes[(nextIndex+total)%total]);
  }
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  function point(e) {
    const rect = map.getBoundingClientRect();
    const y = e.clientY-rect.top;
    select(y < 1 ? 0 : y >= rect.height-1 ? n-1 : Math.floor(y*n/rect.height));
  }
  map.onpointerdown = e => {
    if (e.button !== 0) return;
    map.focus({preventScroll:true});
    map.setPointerCapture(e.pointerId);
    point(e);
  };
  map.onpointermove = e => { if (map.hasPointerCapture(e.pointerId)) point(e); };
  map.onkeydown = e => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const d = e.key === "ArrowDown" ? 1 : -1;
      if (!e.shiftKey && total) step(d);
      else select(Math.max(0,selected)+d);
    } else if (e.key === "Home" || e.key === "End") {
      const end = e.key === "End";
      if (!e.shiftKey && total) select(changes[end ? total-1 : 0]);
      else select(end ? n-1 : 0);
    } else return;
    e.preventDefault();
  };
  const view = find(".viewport");
  function viewport() {
    const size = Math.min(1,box.clientHeight/box.scrollHeight);
    view.style.height = size*100+"%";
    view.style.top = box.scrollTop*100/box.scrollHeight+"%";
  }
  box.onscroll = viewport;
  if (window.ResizeObserver) new ResizeObserver(viewport).observe(box);
  viewport();
}
const panels = document.querySelectorAll(".diff");
if (window.IntersectionObserver) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      observer.unobserve(entry.target);
      setup(entry.target);
    }
  }, {rootMargin:"300px"});
  panels.forEach(panel => observer.observe(panel));
} else panels.forEach(setup);
document.addEventListener("keydown", e => {
  if (e.key !== "F7" || e.target.isContentEditable) return;
  const panel = e.target.closest(".diff") || document.elementFromPoint(innerWidth/2,innerHeight/2)?.closest(".diff");
  const button = panel?.querySelector(e.shiftKey ? ".prev" : ".next");
  if (button) { e.preventDefault(); button.click(); }
});
`
  .replace(/^ +/gm, "")
  .replace(/\r\n?/g, "\n");
const hash = createHash("sha256").update(script).digest("base64");
export const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'`;

// Only the surrounding markup changes by locale. Row labels, including
// their localized prefixes, are always written as text by the fixed script.
function navigationTemplate(ja) {
  const title = ja ? "差分ナビ" : "差分导航";
  const previous = ja ? "前の差分" : "上一处差异";
  const next = ja ? "次の差分" : "下一处差异";
  const hint = ja ? "クリックかドラッグで行に移動" : "点击或拖动定位任意行";
  const keys = ja
    ? "。↑ / ↓ で差分に移動、Shift + ↑ / ↓ で 1 行ずつ移動"
    : "，↑ / ↓ 跳转差异，按住 Shift 逐行移动";
  return `<template><aside aria-label="${title}">
<b>${title}</b>
<div class="steps"><button type="button" class="prev" title="${previous} (Shift + F7)" aria-label="${previous}">↑</button>
<span class="count" aria-live="polite"></span>
<button type="button" class="next" title="${next} (F7)" aria-label="${next}">↓</button></div>
<div class="map" role="slider" tabindex="0" aria-label="${ja ? "差分位置" : "差异位置"}" aria-orientation="vertical" aria-valuemin="1" aria-valuenow="1" title="${hint}${keys}">
<canvas width="1" height="900" aria-hidden="true"></canvas><i class="viewport"></i></div>
<output data-total="${ja ? "全 " : "共 "}" data-row="${ja ? "" : "第 "}"></output><small>${hint}</small>
<div class="legend"><span>${ja ? "削除" : "删除"}</span><span>${ja ? "追加" : "新增"}</span><span>${ja ? "変更" : "修改"}</span></div>
</aside></template><script type="text/javascript">${script}</script>`;
}
export const navigation = {
  ja: navigationTemplate(true),
  zh: navigationTemplate(false),
};

export const styles = `
*{box-sizing:border-box}
:root{--rule:#dfe6f3;--soft:#f7f9ff;--blue:#3457b0;background:white}
body{margin:0;font:14px/1.55 system-ui,sans-serif;color:#425676;background:white;overflow-wrap:anywhere}
h1{font-size:21px;margin:3px 0}
h2{font-size:16px;margin:0}
header,#folders,#files,#rules,footer{padding:12px clamp(12px,2vw,28px);border-bottom:1px solid var(--rule)}
header>b{color:var(--blue)}
nav,.counts,.back{display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center}
.counts b{font-size:13px;color:#495f90}
a{color:var(--blue);text-underline-offset:3px}
a:hover{color:#092660}
small,.meta,footer{font-size:12px;color:#63779a;font-weight:400}
.stats{background:#edf3ff;color:#365487;font-weight:600;padding:7px 14px}
.warning{color:#a54118}
pre{white-space:pre-wrap}
.scroll{overflow:auto;margin-top:9px}
table{border-collapse:separate;border-spacing:0;width:100%;font:13px/1.55 system-ui,sans-serif}
th,td{text-align:left;vertical-align:top;border:solid var(--rule);border-width:0 1px 1px 0;padding:5px 9px;white-space:pre-wrap;min-width:72px}
thead{position:sticky;top:0;z-index:1}
th{color:#435e99;font-weight:600;white-space:nowrap;background:#edf3ff}
#files td:first-child{min-width:168px}
#files td:nth-child(2){min-width:190px;overflow-wrap:anywhere}
#files td:nth-child(4){min-width:110px}
#files tr:target td{box-shadow:inset 0 2px #6283ce,inset 0 -2px #6283ce}
:target{scroll-margin:8px}
${Object.entries(colors)
  .map(([key, color]) => `tr.${key}{background:#${color}}`)
  .join("\n")}
th.review{color:#226345;background:#def5e8}
td.review{background:white;min-width:84px;font:13px/1.6 system-ui,sans-serif;cursor:text}
td.review:last-child{min-width:158px}
td.review:focus{outline:2px solid #53a684;outline-offset:-2px}
.detail{content-visibility:auto;contain-intrinsic-block-size:auto 300px;border-bottom:1px solid var(--rule)}
.detail h2,.detail p,.detail details,.back{padding:7px 14px;margin:0}
.back{font-size:13px;background:var(--soft);border-block:1px solid var(--rule)}
.diff{display:flex}
.diff .scroll{margin:0;flex:1;min-width:0;max-height:max(230px,74vh);position:relative;scrollbar-color:#dce4f2 white;scrollbar-width:thin}
.lines{table-layout:fixed;font:12px/22px "Cascadia Code",Consolas,monospace;tab-size:4}
.lines th{font:600 12px/24px system-ui,sans-serif;white-space:normal}
.lines col.ln{width:46px}
.lines th.notice{font-weight:400;color:#426757;background:#f9fcfb}
.lines mark{border-radius:2px;background:#f5d5c8;color:#a75f51}
.lines td:nth-child(4) mark{background:#c5ebd6;color:#407e5a}
.lines td:not(.review){border-bottom:0;padding:2px 10px 2px 18px;position:relative;color:#53688c}
.lines td:nth-child(odd):not(.review){padding:2px 9px 2px 3px;border-right:0;text-align:right;color:#8193b1;background:#fbfcfe;user-select:none;font-size:11px}
.lines.pair tr:not(.equal) td:nth-child(-n+2){background:#fff2ed}
.lines.pair tr:not(.equal) td:is(:nth-child(3),:nth-child(4)){background:#edfaf3}
.lines.pair tr:not(.equal) td:nth-child(2):before,.lines.pair tr:not(.equal) td:nth-child(4):before{content:"−";color:#b56956;position:absolute;left:5px}
.lines.pair tr:not(.equal) td:nth-child(4):before{content:"+";color:#429865}
.lines tr td.gap{background:repeating-linear-gradient(-45deg,#f8f9fc,#f8f9fc 3px,#eff2f7 3px,#eff2f7 4px)!important}
.lines td.gap:before{display:none}
.selected td{box-shadow:inset 0 2px #91a5ef,inset 0 -2px #91a5ef}
aside{flex:0 0 160px;display:flex;flex-direction:column;align-items:stretch;text-align:center;padding:10px;gap:5px;background:#fafbfe;color:#54709f;border-right:1px solid var(--rule);font-size:12px}
.steps,.legend{display:flex;justify-content:space-between;align-items:center;gap:3px}
button{border:0;background:#e9effc;border-radius:4px;width:28px;color:var(--blue);font:16px/26px system-ui;cursor:pointer}
button:disabled{opacity:.45;cursor:default}
button:enabled:hover{background:#dce7ff}
aside small,.legend{font-size:10px}
.legend span:before{content:"";display:inline-block;width:6px;height:6px;margin-right:3px;background:#db6868}
.legend span:nth-child(2):before{background:#49a97e}
.legend span:last-child:before{background:#d79a31}
.map{flex:1;min-height:88px;background:#e8edf5;position:relative;cursor:crosshair;touch-action:none;user-select:none;border-radius:4px;overflow:hidden}
.map canvas,.viewport,.map:after{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.map canvas{image-rendering:pixelated}
.viewport{background:#3f64c51a;border:1px solid #6b82bb;min-height:5px}
.map:after{content:"";height:2px;background:#385ed0;top:var(--at,-3px)}
.map:focus-visible{outline:2px solid var(--blue)}
@media(max-width:720px){aside{flex-basis:84px;padding:5px}aside small,.legend,aside b{display:none}.steps{flex-wrap:wrap;justify-content:center}.count{width:100%;order:1}}
@media print{nav,aside{display:none}.detail{content-visibility:visible}.scroll,.diff .scroll{overflow:visible;max-height:none}.diff{display:block}table.lines{min-width:0!important}thead{position:static}th,td,#files td:first-child,#files td:nth-child(2),#files td:nth-child(4),td.review,td.review:last-child,.lines td:not(.review){min-width:0;padding:3px;font-size:10px;white-space:pre-wrap}tr{break-inside:avoid}}
`;
