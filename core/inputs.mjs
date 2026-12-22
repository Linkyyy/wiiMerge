export const BULK_ITEMS = 128;
export const VERSION_LABELS = ["A", "B", "C", "D"];
export const MISSING_LABEL = "部分版本缺失";

export function comparisonPaths(request) {
  if (!["text", "files", "folders"].includes(request?.mode))
    throw new Error("无效的比较模式");
  if (request.mode === "text") return [];
  const paths =
    request.paths === undefined ? [request.left, request.right] : request.paths;
  if (
    !Array.isArray(paths) ||
    paths.length < 2 ||
    paths.length > VERSION_LABELS.length
  )
    throw new Error("请选择 2 至 4 个文件或文件夹");
  for (const filename of paths)
    if (typeof filename !== "string" || !filename || filename.length > 4096)
      throw new Error("请为每个版本选择路径");
  return [...paths];
}

export const isClassFile = (name) => /\.class$/i.test(name);
export const mixedClass = (item) =>
  !!item.leftPath &&
  !!item.rightPath &&
  isClassFile(item.leftPath) !== isClassFile(item.rightPath);
