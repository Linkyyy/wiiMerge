import { createHash } from "node:crypto";
import { isWorkbook } from "./archive.mjs";
import {
  inspectFile,
  decode,
  safeRead,
  readSmallFile,
  SMALL_FILE,
} from "./io.mjs";
import { MAX_DIFF_ROWS } from "./text.mjs";
import { CLASS_LIMIT } from "./decompile.mjs";
import { VERSION_LABELS, isClassFile } from "./inputs.mjs";

const hash = (buffer) => createHash("sha256").update(buffer).digest("hex");

// Small files and archive entries are read and hashed once. Inspect larger
// files in chunks first so binary comparisons stay bounded in memory.
async function readInputs(entries, rules, excel) {
  const inputs = [];
  for (const entry of entries) {
    if (!entry) {
      inputs.push(null);
      continue;
    }
    const isClass = isClassFile(entry.path);
    if (
      entry.file &&
      !excel &&
      ((isClass &&
        entry.size > SMALL_FILE &&
        (!rules.decompileClass || entry.size > CLASS_LIMIT)) ||
        (!isClass && rules.encoding === "auto" && entry.size > SMALL_FILE))
    ) {
      const info = await inspectFile(entry.file);
      inputs.push({ ...info, isClass });
    } else {
      const buffer =
        entry.buffer ??
        (entry.size <= SMALL_FILE
          ? readSmallFile(entry.file)
          : await safeRead(entry.file));
      const first = inputs[0];
      // Compare the bytes already in memory. Equal sides share one fingerprint
      // and one snapshot. Size and timestamps are never evidence of equality.
      if (
        first?.buffer &&
        first.isClass === isClass &&
        first.buffer.equals(buffer)
      ) {
        inputs.push(first);
      } else
        inputs.push({
          buffer,
          hash: hash(buffer),
          size: buffer.length,
          isClass,
        });
    }
  }
  return inputs;
}

export async function compareContent(
  entries,
  { rules, decompiler, compareTexts, bulk },
) {
  if (entries.every((entry) => entry?.md5 && entry.md5 === entries[0].md5))
    return {
      type: "archive",
      sizes: entries.map((entry) => entry.size),
      hashes: [],
      details: {
        kind: "archive",
        equal: true,
        md5: entries[0].md5,
        note: "MD5 一致，未展开归档。",
      },
    };
  const present = entries.filter(Boolean);
  const excel = present.some((entry) => isWorkbook(entry.path));
  if (excel && !present.every((entry) => isWorkbook(entry.path)))
    throw new Error("Excel 必须与 Excel 文件比较");

  const inputs = await readInputs(entries, rules, excel);
  const sizes = inputs.map((input) => input?.size ?? null);
  const hashes = inputs.map((input) => input?.hash ?? null);
  const multiple = entries.length > 2;
  const binary = (note) => ({
    type: "binary",
    sizes,
    hashes,
    details: {
      kind: "binary",
      equal: hashes.every((value) => value === hashes[0]),
      ...(multiple
        ? { hashes }
        : { leftHash: hashes[0], rightHash: hashes[1] }),
      note,
    },
  });
  if (excel) {
    const { compareExcel, compareExcelVersions } = await import("./excel.mjs");
    const data = inputs.map((input) => input?.buffer ?? null);
    const details = multiple
      ? await compareExcelVersions(data, rules)
      : await compareExcel(data[0], data[1], rules);
    return { type: "excel", sizes, hashes, details };
  }

  const hasClass = inputs.some((input) => input?.isClass);
  if (hasClass && !rules.decompileClass)
    return binary("已关闭 Java 反编译，按原始文件 SHA-256 指纹比较。");
  if (inputs.some((input) => input?.isClass && input.size > CLASS_LIMIT))
    return binary("Class 文件超过 4 MiB，跳过反编译，改按 SHA-256 指纹比较。");
  if (inputs.some((input) => input?.binary && !input.isClass))
    return binary("流式读取并比较 SHA-256 指纹，无固定文件大小限制。");

  // For bulk exact matches retain one immutable source, not two arrays of
  // normalized lines plus a diff row per line. Detail views and HTML can
  // reconstruct context without rereading a file that may since have changed.
  const identical =
    bulk && inputs[0]?.buffer && inputs.every((input) => input === inputs[0]);
  if (
    identical &&
    hasClass &&
    inputs[0].buffer.length >= 24 &&
    inputs[0].buffer.readUInt32BE(0) === 0xcafebabe
  ) {
    return {
      type: "class",
      sizes,
      hashes,
      details: {
        kind: "text",
        equal: true,
        differences: 0,
        classBytes: Uint8Array.from(inputs[0].buffer),
        note: "Class 原始字节一致，查看源码时再反编译。",
      },
    };
  }
  const texts = [];
  for (const [i, input] of inputs.entries()) {
    if (!input) {
      texts.push(null);
      continue;
    }
    let buffer = input.buffer;
    if (!buffer) {
      buffer = await safeRead(entries[i].file);
      if (hash(buffer) !== input.hash)
        throw new Error("读取期间文件发生变化，请重新比较");
    }
    if (input.isClass) {
      try {
        texts.push(await decompiler.read(buffer, input.hash));
      } catch (error) {
        return binary(
          `版本 ${VERSION_LABELS[i]} 反编译失败（${error.message}），本项改按原始文件 SHA-256 指纹比较。`,
        );
      }
    } else {
      const text = decode(buffer, rules.encoding);
      if (text === null)
        return binary(
          "二进制或无法按所选编码解码的内容按原始字节比较；可在规则中指定文本编码。",
        );
      if (identical && text.length <= SMALL_FILE && !exceedsRowLimit(text))
        return {
          type: "text",
          sizes,
          hashes,
          details: {
            kind: "text",
            equal: true,
            differences: 0,
            sameText: text,
          },
        };
      texts.push(text);
    }
  }
  const details = compareTexts(texts);
  if (hasClass) {
    details.note =
      "Java 反编译 · Vineflower · 只读，行号对应生成的 Java 文本。";
    if (details.equal && new Set(hashes.filter(Boolean)).size > 1)
      details.note += "按当前规则文本一致，但原始字节不同。";
  }
  return { type: hasClass ? "class" : "text", sizes, hashes, details };
}

// A larger snapshot still needs the exact row and truncation counts after
// applying ignore rules, so leave it to the normal comparator.
function exceedsRowLimit(text) {
  if (text.length < MAX_DIFF_ROWS) return false;
  let count = 1;
  for (let i = 0; i < text.length; i++)
    if ((text[i] === "\n" || text[i] === "\r") && ++count > MAX_DIFF_ROWS)
      return true;
  return false;
}

// Called in a worker on opening one identical Class or exporting HTML.
// The payload comes from the comparison snapshot, never a renderer path.
export async function expandEqualClass(item, context) {
  const buffer = Buffer.from(item.details.classBytes);
  const entries = Array(item.versions?.length ?? 2).fill({
    path: item.path,
    buffer,
  });
  const { type, details } = await compareContent(entries, context);
  return { ...item, type, details };
}
