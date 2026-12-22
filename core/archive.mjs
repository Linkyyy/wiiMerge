import yauzl from "yauzl";
import path from "node:path";
import { constants, inflateRawSync } from "node:zlib";

export const LIMITS = Object.freeze({
  depth: 3,
});
export const isArchive = (name) => /\.(zip|war|jar)$/i.test(name);
export const isWorkbook = (name) => /\.(xls|xlsx|xlsm)$/i.test(name);

export const archiveDisplayPath = (name) =>
  name.replaceAll("⟦", "⟦⟦").replaceAll("⟧", "⟧⟧");
export function archiveDisplayName(name, occurrence = 1) {
  const escaped = archiveDisplayPath(name);
  if (occurrence === 1) return escaped;
  const ext = path.posix.extname(escaped);
  return (
    escaped.slice(0, escaped.length - ext.length) + `⟦同名#${occurrence}⟧` + ext
  );
}

// Bound both input and output of the synchronous path. Larger entries use
// yauzl's validating stream, including when checking workbooks without collecting.
const SMALL_ENTRY = 64 * 1024;
async function readMember(zip, buffer, entry, collect) {
  const { compressedSize, uncompressedSize } = entry;
  if (
    compressedSize <= SMALL_ENTRY &&
    uncompressedSize <= SMALL_ENTRY &&
    entry.canDecodeFileData()
  ) {
    // Use the same signature and bounds checks as yauzl.openReadStream().
    const { fileDataStart } = await zip.readLocalFileHeaderPromise(entry, {
      minimal: true,
    });
    const raw = buffer.subarray(fileDataStart, fileDataStart + compressedSize);
    if (!entry.isCompressed()) return collect ? Buffer.from(raw) : null;
    const bytes = inflateRawSync(raw, {
      // Avoid retaining a 16 KiB zlib buffer for each tiny file.
      chunkSize: Math.max(constants.Z_MIN_CHUNK, uncompressedSize + 1),
      maxOutputLength: Math.max(1, uncompressedSize),
    });
    if (bytes.length !== uncompressedSize)
      throw new Error("归档解压尺寸与声明不符");
    return collect ? bytes : null;
  }

  const stream = await zip.openReadStreamPromise(entry);
  const chunks = [];
  let actual = 0;
  for await (const chunk of stream) {
    actual += chunk.length;
    if (actual > uncompressedSize) throw new Error("归档解压尺寸超出声明");
    if (collect) chunks.push(chunk);
  }
  if (actual !== uncompressedSize) throw new Error("归档解压尺寸与声明不符");
  return collect ? Buffer.concat(chunks, actual) : null;
}

export function readArchive(buffer, options) {
  return readEntries(buffer, options);
}

export async function readArchiveMember(buffer, { name, occurrence }) {
  const [entry] = await readEntries(buffer, {}, { name, occurrence });
  return entry;
}

async function readEntries(
  buffer,
  { collect = true, rejectDuplicates = false } = {},
  target,
) {
  const zip = await yauzl.fromBufferPromise(buffer, {
    decodeStrings: true,
    validateEntrySizes: true,
    strictFileNames: true,
  });
  const entries = [],
    names = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (
        name.includes("\0") ||
        /(^|\/)\.\.(\/|$)/.test(name) ||
        /^[A-Za-z]:/.test(name) ||
        name.startsWith("/") ||
        name.includes("\\")
      )
        throw new Error("归档包含不安全的路径");
      if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000)
        throw new Error(`归档含有符号链接：${name}`);
      const matchingName = !target || name === target.name;
      const occurrence = (names.get(name) || 0) + 1;
      if (rejectDuplicates && occurrence > 1)
        throw new Error(`Excel 工作簿包包含重复路径：${name}`);
      if (matchingName) names.set(name, occurrence);
      if (entry.isEncrypted()) throw new Error(`不支持加密归档：${name}`);
      const selected =
        matchingName && (!target || occurrence === target.occurrence);
      if (name.endsWith("/")) {
        if (selected && collect && occurrence === 1)
          entries.push({ name, directory: true, size: 0, occurrence });
        continue;
      }
      // Keep checking headers and counting duplicates after a match, but
      // don't inflate unrelated members when reopening a single document.
      if (!selected) {
        if (!entry.canDecodeFileData())
          throw new Error(`不支持的归档压缩方式：${entry.compressionMethod}`);
        await zip.readLocalFileHeaderPromise(entry, { minimal: true });
        continue;
      }
      const bytes = await readMember(zip, buffer, entry, collect);
      if (collect)
        entries.push({ name, buffer: bytes, size: bytes.length, occurrence });
    }
  } finally {
    zip.close();
  }
  for (const entry of entries) {
    entry.duplicateCount = names.get(entry.name);
    entry.displayName = archiveDisplayName(entry.name, entry.occurrence);
  }
  return entries;
}
