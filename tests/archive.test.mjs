import { test } from "node:test";
import assert from "node:assert/strict";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import { readArchive, readArchiveMember } from "../core/archive.mjs";

async function archive(members) {
  const zip = new yazl.ZipFile();
  const output = buffer(zip.outputStream);
  for (const [name, data, compress] of members)
    zip.addBuffer(data, name, { compress });
  zip.end();
  return output;
}

test("stored and deflated members preserve bytes across the small-entry threshold", async () => {
  const members = [];
  for (const compress of [true, false])
    for (const size of [0, 1, 64, 65536, 65537]) {
      const bytes = Buffer.alloc(size, 0xa5);
      if (size) bytes[size - 1] = 0x5a;
      members.push([`数据/${compress}-${size}.bin`, bytes, compress]);
    }
  const data = await archive(members);
  assert.deepEqual(await readArchive(data, { collect: false }), []);
  const results = await readArchive(data);
  data.fill(0); // Returned buffers must be independent of the archive.
  assert.equal(results.length, members.length);
  for (const [index, [name, bytes]] of members.entries()) {
    assert.equal(results[index].name, name);
    assert.equal(results[index].size, bytes.length);
    assert.deepEqual(results[index].buffer, bytes);
  }
});

test("both extraction and validation-only reads enforce sizes and local bounds", async () => {
  for (const compress of [true, false]) {
    const data = await archive([["x", Buffer.from("content"), compress]]);
    const central = data.readUInt32LE(data.length - 6);
    const corruptions = [
      (b) => b.writeUInt32LE(0, 0), // local signature
      (b) => b.writeUInt16LE(65535, 28), // local extra field beyond EOF
      (b) => b.writeUInt32LE(0, central + 24), // declared empty
      (b) => b.writeUInt32LE(3, central + 24), // output too large
      (b) => b.writeUInt32LE(9, central + 24), // output too small
      (b) => b.writeUInt16LE(99, central + 10), // unsupported encoding
      (b) => b.writeUInt16LE(1, central + 8), // encrypted
      (b) => b.writeUInt16LE(0o120777, central + 40), // symlink
    ];
    for (const corrupt of corruptions) {
      const bad = Buffer.from(data);
      corrupt(bad);
      for (const collect of [true, false])
        await assert.rejects(readArchive(bad, { collect }), String(corrupt));
      await assert.rejects(
        readArchiveMember(bad, { name: "x", occurrence: 1 }),
        String(corrupt),
      );
    }
  }
});

test("reopening a duplicate extracts only its requested occurrence", async () => {
  const name = "config.txt";
  const data = await archive([
    [name, Buffer.from("first"), true],
    [name, Buffer.from("second"), true],
    [name, Buffer.from("third"), false],
  ]);
  const entries = await readArchive(data);
  const get = (occurrence) => readArchiveMember(data, { name, occurrence });
  assert.deepEqual(await get(1), entries[0]);
  assert.equal(await get(4), undefined);
  // An invalid DEFLATE block in the first member proves the second read
  // does not decompress earlier entries with the same name.
  const start = 30 + data.readUInt16LE(26) + data.readUInt16LE(28);
  data[start] = 0xff;
  await assert.rejects(get(1));
  await assert.rejects(readArchive(data));
  assert.deepEqual(await get(2), entries[1]);
  assert.deepEqual(await get(3), entries[2]);
});

test("member lookup still validates unrelated headers after finding its target", async () => {
  const data = await archive([
    ["target", Buffer.from("read"), false],
    ["other", Buffer.from("skip"), false],
  ]);
  const last = data.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  const get = () => readArchiveMember(data, { name: "target", occurrence: 1 });
  const local = data.readUInt32LE(last + 42);
  const unsafe = Buffer.from(data);
  unsafe.writeUInt16LE(0o120777, last + 40);
  await assert.rejects(
    readArchiveMember(unsafe, { name: "target", occurrence: 1 }),
    /符号链接/,
  );
  data.writeUInt32LE(0, local);
  await assert.rejects(get(), /local file header/);
});
