import iconv from "iconv-lite";
import fs from "node:fs/promises";
import {
  constants,
  openSync,
  fstatSync,
  lstatSync,
  readSync,
  closeSync,
} from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { comparisonPaths } from "./inputs.mjs";

export function authorizedComparison(request, allowedPaths) {
  const paths = comparisonPaths(request).map((filename) =>
    path.resolve(filename),
  );
  if (paths.some((filename) => !allowedPaths.has(filename)))
    throw new Error("请通过选择按钮或拖放授权读取每个版本的路径");
  if (!paths.length) return request;
  return { mode: request.mode, rules: request.rules, paths };
}

const readFlags =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);
export const SMALL_FILE = 1024 * 1024;

// Only the background comparison worker uses this path. Avoid scheduling one
// libuv round trip per syscall for small files. Always check the open handle,
// even when the directory scan already supplied the expected size.
export function readSmallFile(filename) {
  if (!constants.O_NOFOLLOW && lstatSync(filename).isSymbolicLink())
    throw new Error("不读取符号链接");
  const fd = openSync(filename, readFlags);
  try {
    const before = fstatSync(fd);
    if (!before.isFile())
      throw new Error("只支持普通文件，不读取设备或符号链接");
    if (before.size > SMALL_FILE)
      throw new Error("读取期间文件发生变化，请重新比较");
    // Some pseudo-files report a size of zero despite returning bytes.
    if (before.size === 0 && readSync(fd, Buffer.allocUnsafe(1), 0, 1, null))
      throw new Error("读取期间文件发生变化，请重新比较");
    const buffer = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < before.size) {
      const n = readSync(fd, buffer, offset, before.size - offset, null);
      if (!n) break;
      offset += n;
    }
    verifyRead(before, fstatSync(fd), offset);
    return buffer;
  } finally {
    closeSync(fd);
  }
}

function verifyRead(before, after, size) {
  if (
    size !== before.size ||
    after.size !== before.size ||
    after.mtimeMs !== before.mtimeMs
  )
    throw new Error("读取期间文件发生变化，请重新比较");
}

async function openFile(filename) {
  if ((await fs.lstat(filename)).isSymbolicLink())
    throw new Error("不读取符号链接");
  const handle = await fs.open(filename, readFlags);
  try {
    const before = await handle.stat();
    if (!before.isFile())
      throw new Error("只支持普通文件，不读取设备或符号链接");
    return { handle, before };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function safeRead(filename) {
  const { handle, before } = await openFile(filename);
  try {
    const buffer = await handle.readFile();
    verifyRead(before, await handle.stat(), buffer.length);
    return buffer;
  } finally {
    await handle.close();
  }
}

// Hash in fixed chunks and validate UTF-8 incrementally. Binary comparisons do
// not need to allocate a buffer proportional to the size of either input.
export async function inspectFile(filename, { archiveMD5 = false } = {}) {
  const { handle, before } = await openFile(filename);
  try {
    const hash = createHash(archiveMD5 ? "md5" : "sha256");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const chunk = Buffer.alloc(Math.max(1, Math.min(before.size, 1024 * 1024)));
    let size = 0,
      binary = archiveMD5,
      utf16 = false,
      first = !archiveMD5;
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      const bytes = chunk.subarray(0, bytesRead);
      hash.update(bytes);
      if (first) {
        utf16 =
          (bytes[0] === 255 && bytes[1] === 254) ||
          (bytes[0] === 254 && bytes[1] === 255);
        const sample = bytes.subarray(0, 8192);
        binary =
          !utf16 &&
          (sample.includes(0) ||
            [...sample].filter((c) => c < 32 && ![9, 10, 12, 13].includes(c))
              .length > 3);
        first = false;
      }
      if (!binary && !utf16) {
        try {
          decoder.decode(bytes, { stream: true });
        } catch {
          binary = true;
        }
      }
      size += bytesRead;
    }
    if (!binary && !utf16) {
      try {
        decoder.decode();
      } catch {
        binary = true;
      }
    }
    verifyRead(before, await handle.stat(), size);
    return { size, hash: hash.digest("hex"), binary };
  } finally {
    await handle.close();
  }
}

export function decode(buffer, encoding) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe)
    return iconv.decode(buffer.subarray(2), "utf16le");
  if (buffer[0] === 0xfe && buffer[1] === 0xff)
    return iconv.decode(buffer.subarray(2), "utf16be");
  if (encoding !== "auto") return iconv.decode(buffer, encoding);
  const sample = buffer.subarray(0, 8192);
  if (sample.includes(0)) return null;
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    const controls = value.slice(0, 8192).match(/[\x00-\x08\x0b\x0e-\x1f]/g);
    return controls?.length > 3 ? null : value.replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}
