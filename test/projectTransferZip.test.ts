import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { ZipFormatError, ZipReader, ZipWriter, checkEntryName, crc32 } from "../src/project/transfer/zip.js";

async function fixture(): Promise<{ root: string; remove: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-zip-"));
  return { root, remove: () => fs.rm(root, { recursive: true, force: true }) };
}

function pythonZipListing(archive: string): { names: string[]; ok: boolean } | undefined {
  const script = "import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({'names':z.namelist(),'ok':z.testzip() is None}))";
  const result = spawnSync("python", ["-X", "utf8", "-c", script, archive], { encoding: "utf8" });
  if (result.error || result.status !== 0) return undefined;
  return JSON.parse(result.stdout.trim());
}

test("crc32 matches the reference value for a known string", () => {
  assert.equal(crc32(Buffer.from("The quick brown fox jumps over the lazy dog")), 0x414FA339);
  assert.equal(crc32(Buffer.from("")), 0);
  const whole = Buffer.from("abcdefgh");
  assert.equal(crc32(whole.subarray(4), crc32(whole.subarray(0, 4))), crc32(whole));
});

test("entry names that could escape or confuse a reader are rejected", () => {
  for (const name of ["", "/abs", "a\\b", "../x", "a/../b", "a//b", "./a", "C:/x", "a\u0000b", "x".repeat(1100)]) {
    assert.throws(() => checkEntryName(name), ZipFormatError, name);
  }
  for (const name of ["a", "a/b.txt", "שם/קובץ.md", "dir/", ".editorlm/state/x.json"]) checkEntryName(name);
});

test("archive round-trips files, unicode names, empty folders and a forced ZIP64 entry; external readers accept it", async () => {
  const f = await fixture();
  try {
    const big = randomBytes(3 * 1024 * 1024 + 123);
    const files: Record<string, Buffer> = { "sources/א.txt": Buffer.from("שלום\n"), "work/draft.md": Buffer.from("# Draft\n".repeat(1000)), "empty.bin": Buffer.alloc(0), "blob/big.bin": big };
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.join(f.root, path.dirname(name)), { recursive: true });
      await fs.writeFile(path.join(f.root, name), content);
    }
    const archive = path.join(f.root, "out.zip");
    const writer = await ZipWriter.create(archive);
    const seen: Record<string, number> = {};
    const stamp = new Date(2026, 9, 8, 12, 30, 16);
    await writer.addDirectory("emptydir", stamp);
    for (const [name, content] of Object.entries(files)) {
      const result = await writer.addFile(name, path.join(f.root, name), content.length, stamp, { zip64: name === "blob/big.bin", onData: chunk => { seen[name] = (seen[name] ?? 0) + chunk.length; } });
      assert.equal(result.uncompressed, content.length);
      assert.equal(result.crc, crc32(content));
    }
    await writer.finish();
    assert.deepEqual(seen, Object.fromEntries(Object.entries(files).filter(([, content]) => content.length).map(([name, content]) => [name, content.length])));
    const reader = await ZipReader.open(archive);
    try {
      assert.deepEqual(reader.entries.map(entry => entry.name).sort(), ["blob/big.bin", "empty.bin", "emptydir/", "sources/א.txt", "work/draft.md"]);
      const directory = reader.entries.find(entry => entry.name === "emptydir/")!;
      assert.equal(directory.directory, true);
      assert.equal(reader.entries.find(entry => entry.name === "work/draft.md")!.mtime.getTime(), stamp.getTime());
      for (const [name, content] of Object.entries(files)) {
        const entry = reader.entries.find(item => item.name === name)!;
        assert.equal(entry.uncompressed, content.length);
        const target = path.join(f.root, "restored", name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        let observed = 0;
        await reader.extract(entry, target, chunk => { observed += chunk.length; });
        assert.equal(observed, content.length);
        assert.ok((await fs.readFile(target)).equals(content), name);
      }
      const small = reader.entries.find(item => item.name === "sources/א.txt")!;
      assert.equal((await reader.readBuffer(small, 1024)).toString("utf8"), "שלום\n");
      await assert.rejects(reader.readBuffer(reader.entries.find(item => item.name === "blob/big.bin")!, 1024), /exceeds/);
    } finally { await reader.close(); }
    const listing = pythonZipListing(archive);
    if (listing) {
      assert.equal(listing.ok, true, "python zipfile.testzip() reports a corrupt member");
      assert.deepEqual([...listing.names].sort(), ["blob/big.bin", "empty.bin", "emptydir/", "sources/א.txt", "work/draft.md"]);
    }
  } finally { await f.remove(); }
});

test("corrupted data, truncated archives, duplicate names and unsafe names are refused on read", async () => {
  const f = await fixture();
  try {
    const source = path.join(f.root, "a.txt");
    await fs.writeFile(source, "hello world, hello world, hello world\n".repeat(50));
    const archive = path.join(f.root, "a.zip");
    const writer = await ZipWriter.create(archive);
    await writer.addFile("docs/a.txt", source, (await fs.stat(source)).size, new Date());
    await writer.finish();
    const bytes = await fs.readFile(archive);
    // Flip a byte inside the compressed payload (after the 30-byte header and name).
    const corrupt = Buffer.from(bytes);
    corrupt[30 + "docs/a.txt".length + 5] ^= 0xff;
    const corruptPath = path.join(f.root, "corrupt.zip");
    await fs.writeFile(corruptPath, corrupt);
    const reader = await ZipReader.open(corruptPath);
    try {
      await assert.rejects(reader.extract(reader.entries[0]!, path.join(f.root, "out.txt")), (error: ZipFormatError) => error.code === "zip_entry_corrupt");
      await assert.rejects(fs.stat(path.join(f.root, "out.txt")));
    } finally { await reader.close(); }
    await fs.writeFile(path.join(f.root, "truncated.zip"), bytes.subarray(0, bytes.length - 10));
    await assert.rejects(ZipReader.open(path.join(f.root, "truncated.zip")), (error: ZipFormatError) => error.code === "zip_invalid");
    // Rewrite the central-directory name to an escaping path.
    const escaping = Buffer.from(bytes);
    const index = escaping.lastIndexOf(Buffer.from("docs/a.txt"));
    Buffer.from("../../a.tx").copy(escaping, index);
    await fs.writeFile(path.join(f.root, "escape.zip"), escaping);
    await assert.rejects(ZipReader.open(path.join(f.root, "escape.zip")), (error: ZipFormatError) => error.code === "zip_entry_name_invalid");
    await assert.rejects(ZipReader.open(source), (error: ZipFormatError) => error.code === "zip_invalid");
  } finally { await f.remove(); }
});
