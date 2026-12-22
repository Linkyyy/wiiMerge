import { MISSING_LABEL } from "./inputs.mjs";

export const PAIR_STATUSES = {
  changed: "有差异",
  equal: "一致",
  added: "仅右侧",
  removed: "仅左侧",
  error: "未能比较",
};
export const VERSION_STATUSES = {
  changed: PAIR_STATUSES.changed,
  equal: PAIR_STATUSES.equal,
  missing: MISSING_LABEL,
  error: PAIR_STATUSES.error,
};
export const TYPE_LABELS = {
  directory: "文件夹",
  archive: "归档",
  text: "文本",
  class: "Java 反编译",
  excel: "Excel",
  binary: "二进制",
  file: "文件",
};
