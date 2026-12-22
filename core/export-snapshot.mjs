import { summarize, updateFolderStatuses } from "./folders.mjs";

// Filter the draft-aware snapshot before crossing the worker boundary.
// Keep errors, one-sided items, missing versions and differences in empty folders.
function onlyDifferences(report) {
  const items = report.items.filter((item) => item.status !== "equal");
  const folders = report.folders
    .filter((folder) => folder.status !== "equal")
    .map((folder) => ({ ...folder }));
  const warnings = report.warnings ?? [];
  let filteredWarnings = warnings;
  if (warnings.length) {
    const paths = new Set();
    for (const item of [...items, ...folders]) {
      const sides = item.versions?.map((side) => side?.path) ?? [
        item.leftPath,
        item.rightPath,
      ];
      for (const side of sides)
        if (side) {
          paths.add(side);
          for (
            let end = side.indexOf("!/");
            end >= 0;
            end = side.indexOf("!/", end + 2)
          )
            paths.add(side.slice(0, end));
        }
    }
    filteredWarnings = warnings.filter((w) =>
      paths.has(w.path.replace(/\/$/, "")),
    );
  }
  return updateFolderStatuses({
    ...report,
    items,
    folders,
    warnings: filteredWarnings,
    summary: summarize(items, report.paths, report.summary.excluded),
    omittedEqual: (report.objectSummary ?? report.summary).equal,
  });
}

function textChanges(details) {
  const { sameText, classBytes, rows, ...info } = details;
  return {
    ...info,
    ...(classBytes ? { note: "Class 原始字节一致，已省略反编译源码。" } : {}),
    rows: details.equal
      ? []
      : (rows?.filter((row) => row.status !== "equal") ?? []),
  };
}

export function exportSnapshot(
  snapshot,
  {
    format,
    layout,
    excludeEqual,
    changesOnly,
    reviewColumns,
    summaryRow,
    language,
  },
) {
  const report = excludeEqual ? onlyDifferences(snapshot) : { ...snapshot };
  report.layout = layout;
  report.reviewColumns = reviewColumns;
  report.summaryRow = summaryRow;
  report.language = language;
  report.excludeEqual = excludeEqual;
  report.changesOnly =
    report.scope !== "overview" &&
    (changesOnly || (format === "xlsx" && layout === "combined"));
  // Fingerprints for overwrite checks, archive steps and UI keys are not
  // used for rendering. Required binary hashes remain in details.
  report.items = report.items.map((item) => {
    const {
      path,
      status,
      type,
      leftPath,
      rightPath,
      leftSize,
      rightSize,
      versions,
      warnings,
      error,
      details,
    } = item;
    return {
      path,
      status,
      type,
      leftPath,
      rightPath,
      leftSize,
      rightSize,
      versions,
      warnings,
      error,
      details:
        report.changesOnly && details?.kind === "text"
          ? textChanges(details)
          : details,
    };
  });
  return report;
}
