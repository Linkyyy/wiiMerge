import React from "react";
import { t } from "./i18n.js";

function formatWarning(warning) {
  if (typeof warning === "string") return t(warning);
  const { side, archive, path, count, directory } = warning;
  if (!side || !archive || !path) return t(warning.message);
  return t("{side}归档「{archive}」：路径「{path}」出现 {n} 次；{note}", {
    side: side.startsWith("版本 ")
      ? t("版本 {version}", { version: side.slice(3) })
      : t(side),
    archive,
    path,
    n: count,
    note: directory
      ? t("重复目录已合并")
      : t("全部文件按出现顺序分别比较，带 ⟦同名#N⟧ 的是后续条目"),
  });
}

export default function ArchiveWarnings({ warnings, entry = false }) {
  if (!warnings?.length) return null;
  return (
    <details className="archive-warnings">
      <summary>
        {entry
          ? t("同名归档条目：查看当前版本与配对信息")
          : t("归档中有 {n} 组同名路径，已保留并分别比较", {
              n: warnings.length,
            })}
      </summary>
      <p>
        {t(
          "同名文件按归档中的出现序号配对，带 ⟦同名#N⟧ 的为后续条目；虚拟标签不会改动原归档。",
        )}
      </p>
      <ul>
        {warnings.map((warning, index) => (
          <li key={index}>{formatWarning(warning)}</li>
        ))}
      </ul>
    </details>
  );
}
