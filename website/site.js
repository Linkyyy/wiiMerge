const $ = (selector) => document.querySelector(selector);
const menuToggle = $(".menu-toggle");
const navigation = $("#main-nav");
function closeMenu() {
  navigation.classList.remove("is-open");
  menuToggle.setAttribute("aria-expanded", "false");
  menuToggle.setAttribute("aria-label", "展开导航菜单");
}
menuToggle.addEventListener("click", () => {
  const open = !navigation.classList.contains("is-open");
  navigation.classList.toggle("is-open", open);
  menuToggle.setAttribute("aria-expanded", String(open));
  menuToggle.setAttribute("aria-label", open ? "收起导航菜单" : "展开导航菜单");
});
navigation.addEventListener("click", (event) => {
  if (event.target.closest("a")) closeMenu();
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".site-header")) closeMenu();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && navigation.classList.contains("is-open")) {
    closeMenu();
    menuToggle.focus();
  }
});
window.matchMedia("(min-width:681px)").addEventListener("change", (event) => {
  if (event.matches) closeMenu();
});

const before = [
  "app:",
  "  name: wiiMerge",
  "  version: 0.7.0",
  "compare:",
  "  type: text",
  "  trim: false",
  "export:",
  "  format: html",
];
const after = [
  "app:",
  "  name: wiiMerge",
  "  version: {{VERSION}}",
  "compare:",
  "  type: class",
  "  trim: true",
  "export:",
  "  format: html",
];
let left = [...before],
  right = [...after],
  selected = -1;
function drawDemo(message) {
  const lines = $("#demo-lines");
  lines.replaceChildren();
  let differences = 0;
  left.forEach((line, index) => {
    const row = document.createElement("div");
    const changed = line !== right[index];
    row.className = `demo-line${changed ? " is-different" : ""}${selected === index ? " is-selected" : ""}`;
    row.dataset.line = String(index);
    if (changed) differences++;
    [line, right[index]].forEach((value) => {
      const cell = document.createElement("div");
      cell.className = "demo-cell";
      const number = document.createElement("span");
      number.className = "demo-number";
      number.textContent = String(index + 1);
      const content = document.createElement("span");
      content.textContent = value;
      content.title = value;
      cell.append(number, content);
      row.append(cell);
    });
    lines.append(row);
  });
  const status = $("#demo-status");
  status.replaceChildren();
  status.classList.toggle("is-equal", differences === 0);
  if (differences) {
    const dot = document.createElement("i");
    dot.className = "change-dot";
    status.append(dot);
  }
  status.append(
    document.createTextNode(
      message || (differences ? `${differences} 处差异` : "两侧内容一致"),
    ),
  );
  document.querySelectorAll("[data-merge]").forEach((button) => {
    button.disabled = differences === 0;
  });
  markers.forEach((marker, index) => {
    const changed = left[index] !== right[index];
    marker.classList.toggle("has-change", changed);
    marker.setAttribute(
      "aria-label",
      (changed && jumpNames[index]) || `跳转到第 ${index + 1} 行`,
    );
    marker.setAttribute("aria-pressed", String(index === selected));
  });
}
document.querySelectorAll("[data-merge]").forEach((button) =>
  button.addEventListener("click", () => {
    if (button.dataset.merge === "left") {
      right = [...left];
      drawDemo("已采用左侧 · 内容一致");
    } else {
      left = [...right];
      drawDemo("已采用右侧 · 内容一致");
    }
  }),
);
$(".demo-reset").addEventListener("click", () => {
  left = [...before];
  right = [...after];
  selected = -1;
  drawDemo();
});
const minimap = $(".demo-minimap");
const jumpNames = {
  2: "跳转到版本差异",
  4: "跳转到文件类型差异",
  5: "跳转到空白规则差异",
};
function selectLine(index) {
  if (index === selected) return;
  selected = index;
  drawDemo();
}
const markers = before.map((_, index) => {
  const marker = document.createElement("button");
  marker.addEventListener("click", () => selectLine(index));
  minimap.append(marker);
  return marker;
});
minimap.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  minimap.setPointerCapture(event.pointerId);
  jumpAtPointer(event);
});
minimap.addEventListener("pointermove", (event) => {
  if (minimap.hasPointerCapture(event.pointerId)) jumpAtPointer(event);
});
function jumpAtPointer(event) {
  const { top, height } = minimap.getBoundingClientRect();
  const index = Math.floor(((event.clientY - top) / height) * markers.length);
  selectLine(Math.max(0, Math.min(markers.length - 1, index)));
}
drawDemo();

const screens = {
  multi: {
    src: "assets/workspace-multi.png",
    width: 1440,
    height: 940,
    alt: "wiiMerge 并排比较开发、测试、预发布和生产环境的四份订单服务配置",
    caption:
      "四份配置按内容对齐，保留各自的原始行号。条纹表示该版本缺少这一行。",
  },
  tree: {
    src: "assets/workspace-tree.png",
    width: 1080,
    height: 830,
    alt: "WAR 差分树中展开了变更的 JAR，并标出了两个 MD5 一致的 JAR",
    caption:
      "展开 orders.war，找到有差异的 Price.class。两个 MD5 一致的 JAR 保留为归档条目。",
  },
  text: {
    src: "assets/workspace-text.png",
    width: 1100,
    height: 780,
    alt: "两个环境的配置差异、左侧位置图和左右双向合并按钮",
    caption:
      "沿着左侧位置图查看五处配置差异。用中间的箭头逐块采用左侧或右侧内容。",
  },
  excel: {
    src: "assets/workspace-excel.png",
    width: 1050,
    height: 720,
    alt: "XLS 和 XLSX 商品清单按商品编号匹配，显示单元格位置和修改前后的值",
    caption:
      "按商品编号核对两份清单。SKU-002 的单价从 249 调整到 229，库存从 50 变为 86。",
  },
  java: {
    src: "assets/workspace-java.png",
    width: 1050,
    height: 720,
    alt: "Price.class 反编译后并排显示两版 Java 代码，第 5 行的乘数从 1 变成了 2",
    caption:
      "第 5 行的乘数从 1 改为 2。上方说明标明代码由 Vineflower 反编译生成，行号对应生成的代码。",
  },
  html: {
    src: "assets/report-html.png",
    width: 1520,
    height: 478,
    alt: "日语 HTML 报告的 SQL 差分明细，左侧为导航图，右侧为三列确认栏",
    caption:
      "HTML 报告可用侧栏逐行跳转。确认意见不会自动保存，请在离开页面前打印或另存为 PDF。",
  },
  workbook: {
    src: "assets/report-excel.png",
    width: 1540,
    height: 285,
    alt: "Excel 明细表并排显示两版 SQL 和原始行号，右侧是确认人、结果和意见，文件信息位于正文下方",
    caption:
      "两版 SQL 有三处变化。黄色标出差异，灰色表示该侧缺少这一行。点击左上角的链接可返回文件清单。",
  },
  options: {
    src: "assets/excel-sheet-options.png",
    width: 550,
    height: 668,
    alt: "Excel 导出设置选中每个文件一个工作表，并勾选一致文件也单独建表、包含一致行和添加确认列",
    caption:
      "勾选「一致文件也单独建表」为一致文件生成工作表。选择「包含一致行」可查看一致的文本或 Java 代码。",
  },
  ja: {
    src: "assets/workspace-ja.png",
    width: 1440,
    height: 940,
    alt: "首次启动的日语主窗口，右上角有日本語语言选择器",
    caption:
      "点击右上角「日本語」切换到简体中文。设置保存在本机，下次启动沿用上次选择。",
  },
};
const screenTabs = [...document.querySelectorAll("[data-screen]")];
function chooseScreen(tab) {
  const screen = screens[tab.dataset.screen],
    image = $("#workspace-image");
  screenTabs.forEach((button) => {
    const active = button === tab;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  image.src = screen.src;
  image.alt = screen.alt;
  image.width = screen.width;
  image.height = screen.height;
  $("#workspace-caption").textContent = screen.caption;
  $("#workspace-panel").setAttribute("aria-labelledby", tab.id);
}
screenTabs.forEach((tab, index) => {
  tab.addEventListener("click", () => chooseScreen(tab));
  tab.addEventListener("keydown", (event) => {
    let next;
    if (event.key === "ArrowRight") next = (index + 1) % screenTabs.length;
    else if (event.key === "ArrowLeft")
      next = (index - 1 + screenTabs.length) % screenTabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = screenTabs.length - 1;
    else return;
    event.preventDefault();
    chooseScreen(screenTabs[next]);
    screenTabs[next].focus();
  });
});
document.querySelectorAll("[data-preview]").forEach((link) => {
  link.addEventListener("click", () => {
    const tab = $("#tab-" + link.dataset.preview);
    chooseScreen(tab);
    tab.focus({ preventScroll: true });
  });
});
const dialog = $("#screenshot-dialog");
$("#open-screenshot").addEventListener("click", () => {
  const source = $("#workspace-image"),
    image = $("#dialog-image");
  image.src = source.src;
  image.alt = source.alt;
  image.width = source.width;
  image.height = source.height;
  const tab = $(".workspace-tabs [aria-selected=true]");
  dialog.dataset.previewType = tab.dataset.screen;
  $("#screenshot-dialog-title").textContent =
    "wiiMerge · " + tab.textContent.trim().replace(/\s+/g, " ");
  dialog.showModal();
  $(".dialog-canvas").scrollTo(0, 0);
  document.body.classList.add("dialog-open");
});
$("#close-screenshot").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) {
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      dialog.close();
  }
});
dialog.addEventListener("close", () => {
  document.body.classList.remove("dialog-open");
  $("#open-screenshot").focus();
});
$("#copy-package").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText("wiiMerge-WebView2-Windows-x64");
    $("#copy-status").textContent = "包名已复制";
  } catch {
    $("#copy-status").textContent = "请选择并复制左侧包名";
  }
});
