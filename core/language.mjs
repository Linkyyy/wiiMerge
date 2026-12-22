export const DEFAULT_LANGUAGE = "ja";
export const validLanguage = (value) => value === "ja" || value === "zh";

export function decompileNotice(language = DEFAULT_LANGUAGE) {
  return language === "zh"
    ? "// 以下 Java 代码由 Vineflower 从 Class 文件反编译生成，可能与原始源码不同。行号对应反编译结果。"
    : "// 以下の Java コードは Vineflower で Class ファイルを逆コンパイルしたものです。元のソースと異なる場合があります。行番号は逆コンパイル後のものです。";
}
