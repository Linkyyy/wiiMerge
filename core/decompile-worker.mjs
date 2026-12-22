import { parentPort } from "node:worker_threads";
// The JS runtime works offline on Node 22+ and Electron, without WASM JSPI.
import { decompile } from "@run-slicer/vf/vf.runtime.js";

parentPort.on("message", async (bytes) => {
  try {
    let failed = false;
    // Only provide this class. Never resolve references on the host's file
    // system or execute the class, even if it declares a static initializer.
    const result = await decompile(["Input"], {
      source: async (name) => (name === "Input" ? bytes : null),
      logger: {
        writeMessage(level) {
          if (level === "error") failed = true;
        },
      },
    });
    const [source] = Object.values(result);
    if (
      failed ||
      !source?.trim() ||
      source.includes("// $VF: Couldn't be decompiled")
    )
      throw new Error();
    if (source.length > 2_000_000)
      parentPort.postMessage({ error: "生成的 Java 文本超过 200 万字符" });
    else parentPort.postMessage({ source });
  } catch {
    parentPort.postMessage({ error: "无法完整解析此 Class 文件" });
  }
});
