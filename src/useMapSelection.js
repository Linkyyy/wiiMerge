import { useLayoutEffect, useState } from "react";
import { adjacentChange, selectionAt } from "../core/navigation.mjs";

export function useMapSelection(navigation, initial = -1) {
  const { ranges, empty } = navigation;
  const [cursor, setCursor] = useState({ index: initial });
  const target = cursor.navigation === navigation ? cursor : null;
  const current = Math.min(cursor.index, ranges.length - 1);
  function jump(index) {
    const range = ranges[index];
    if (range) setCursor({ navigation, index, position: range.mapStart });
  }
  function locate(position) {
    if (!empty) setCursor({ navigation, ...selectionAt(ranges, position) });
  }
  function step(direction) {
    jump(
      adjacentChange(ranges.length, target ?? { index: current }, direction),
    );
  }
  return {
    current,
    target,
    locate,
    jump,
    step,
    reset: () => setCursor({ index: initial }),
  };
}

// A long jump mounts only the surrounding rows, not every row preceding it.
// Keep additional blocks available in both directions for manual scrolling.
export function useRowWindow(
  ref,
  attribute,
  target,
  row,
  length,
  batch,
  editing = false,
) {
  const [extra, setExtra] = useState({ before: 0, after: 0 });
  const group = Math.floor((row ?? 0) / (batch / 2));
  const base = Math.max(
    0,
    Math.min(length - batch, group * (batch / 2) - batch / 4),
  );
  const start = Math.max(0, base - extra.before);
  const end = base + batch + extra.after;
  useLayoutEffect(() => {
    if (!target || editing) return;
    ref.current
      ?.querySelector(`[${attribute}="${row}"]`)
      ?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [ref, attribute, target, row, editing]);
  return {
    start,
    end,
    previous: () => setExtra((v) => ({ ...v, before: v.before + batch })),
    more: () => setExtra((v) => ({ ...v, after: v.after + batch })),
  };
}
