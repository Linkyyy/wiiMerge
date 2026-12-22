import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PAIR_STATUSES,
  VERSION_STATUSES,
  TYPE_LABELS,
} from "../core/labels.mjs";
import { translateMessage as ja } from "../core/ja-core.mjs";
import { validateRules } from "../core/rules.mjs";

test("Japanese labels cover every comparison status and file type", () => {
  for (const label of Object.values({
    ...PAIR_STATUSES,
    ...VERSION_STATUSES,
    ...TYPE_LABELS,
  })) {
    if (label !== "一致" && label !== "Excel")
      assert.notEqual(ja(label), label);
  }
  assert.equal(ja(PAIR_STATUSES.changed), "差分あり");
  assert.equal(ja(TYPE_LABELS.class), "Java 逆コンパイル");
  assert.equal(ja("constructor"), "constructor");
});

test("localization preserves raw paths, invalid expressions and worksheet names", () => {
  const file = "左侧/文件夹/已比较 {n}；任务已取消 $&.class";
  for (const prefix of ["正在扫描 ", "已比较 ", "不支持加密归档："]) {
    const message = ja(prefix + file);
    assert.notEqual(message, prefix + file);
    assert.ok(message.endsWith(file));
  }
  const pattern = "正在扫描 {n}[";
  assert.throws(
    () => validateRules({ ignoreLines: [pattern] }),
    (error) => {
      assert.equal(ja(error.message), "正規表現が無効です：" + pattern);
      return true;
    },
  );
  const conflict = ja(
    "路径匹配冲突：「" + file + "」与「文件夹」；请调整匹配规则",
  );
  assert.ok(conflict.includes(file) && conflict.includes("「文件夹」"));
  assert.match(
    ja("工作表「任务已取消」第 21 行主键重复，无法唯一匹配"),
    /「任务已取消」.*21 行目.*重複/,
  );
});

test("transport wrappers, version errors and Class fallback keep all details", () => {
  assert.equal(
    ja("Error invoking remote method 'save': Error: 无效的保存方向"),
    ja("无效的保存方向。"),
  );
  const errors = ja("版本 A：归档包含不安全的路径；版本 C：不读取符号链接");
  assert.match(errors, /バージョン A.*安全.*バージョン C.*シンボリックリンク/);
  const fallback = ja(
    "版本 B 反编译失败（反编译超时（10 秒）），本项改按原始文件 SHA-256 指纹比较。",
  );
  assert.match(
    fallback,
    /バージョン B.*逆コンパイル.*タイムアウト.*10 秒.*SHA-256/,
  );
});

test("archive warnings preserve literal names and occurrence numbers", () => {
  const path = "目录/文件夹；版本 C：左侧/{n}.txt";
  const warning = ja(
    `版本 B：同名路径「${path}」共 7 项，当前为第 3 项；每份文件均按出现顺序分别比较`,
  );
  assert.ok(warning.includes(path));
  assert.match(warning, /バージョン B.*7 件中 3 件目/);
  const summary = ja(
    `左侧归档「文件夹.zip」：路径「${path}」出现 7 次；全部文件按出现顺序分别比较，带 ⟦同名#N⟧ 的是后续条目`,
  );
  assert.ok(summary.includes(path) && summary.includes("文件夹.zip"));
  assert.match(summary, /左側のアーカイブ.*7 件.*⟦同名#N⟧/);
});
