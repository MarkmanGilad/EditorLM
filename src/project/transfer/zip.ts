/** Minimal streaming ZIP writer/reader for project transfer packages.
 *
 * Only the subset EditorLM needs: deflate or stored entries, UTF-8 names,
 * ZIP64 when an entry or the archive exceeds the classic limits, explicit
 * directory entries for empty folders, and strict name validation on read.
 * No external dependency; archives stay readable by ordinary ZIP tools. */
import { createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createDeflateRaw, createInflateRaw } from "node:zlib";

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array, previous = 0): number {
  let c = ~previous >>> 0;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (~c) >>> 0;
}

const LIMIT32 = 0xFFFFFFFF, LIMIT16 = 0xFFFF;
const ZIP64_ENTRY_THRESHOLD = 0xFFFF0000; // deflate may expand slightly; keep headroom below 4 GiB.
const MAX_NAME_BYTES = 1024;
const MAX_CENTRAL_DIRECTORY_BYTES = 256 * 1024 * 1024;

export class ZipFormatError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/** Reject names that could escape the destination or confuse readers. */
export function checkEntryName(name: string): void {
  if (!name || name.length > MAX_NAME_BYTES || Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES
    || name.includes("\\") || name.startsWith("/") || /[\x00-\x1f\x7f]/.test(name) || /^[A-Za-z]:/.test(name)
    || name.split("/").some((part, index, parts) => part === "." || part === ".." || (!part && index !== parts.length - 1))) {
    throw new ZipFormatError("zip_entry_name_invalid", `Unsafe archive entry name: ${JSON.stringify(name)}`);
  }
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function fromDosDateTime(time: number, date: number): Date {
  return new Date(((date >> 9) & 0x7f) + 1980, ((date >> 5) & 0x0f) - 1, date & 0x1f, (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2);
}

interface WrittenEntry {
  name: Buffer; directory: boolean; method: 0 | 8; crc: number; compressed: number; uncompressed: number;
  offset: number; time: number; date: number; zip64: boolean;
}

export interface AddFileResult { crc: number; compressed: number; uncompressed: number }

export class ZipWriter {
  private offset = 0;
  private readonly entries: WrittenEntry[] = [];
  private finished = false;
  private constructor(private readonly handle: fs.FileHandle) {}

  static async create(file: string): Promise<ZipWriter> {
    return new ZipWriter(await fs.open(file, "w"));
  }

  private async write(buffer: Uint8Array): Promise<void> {
    let written = 0;
    while (written < buffer.length) {
      const result = await this.handle.write(buffer, written, buffer.length - written, this.offset);
      written += result.bytesWritten;
      this.offset += result.bytesWritten;
    }
  }

  private async patch(buffer: Uint8Array, position: number): Promise<void> {
    let written = 0;
    while (written < buffer.length) {
      written += (await this.handle.write(buffer, written, buffer.length - written, position + written)).bytesWritten;
    }
  }

  private localHeader(name: Buffer, method: 0 | 8, stamp: { time: number; date: number }, zip64: boolean): Buffer {
    const header = Buffer.alloc(30 + name.length + (zip64 ? 20 : 0));
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(zip64 ? 45 : 20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8 names
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(stamp.time, 10);
    header.writeUInt16LE(stamp.date, 12);
    header.writeUInt32LE(0, 14);
    header.writeUInt32LE(zip64 ? LIMIT32 : 0, 18);
    header.writeUInt32LE(zip64 ? LIMIT32 : 0, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(zip64 ? 20 : 0, 28);
    name.copy(header, 30);
    if (zip64) {
      header.writeUInt16LE(0x0001, 30 + name.length);
      header.writeUInt16LE(16, 32 + name.length);
    }
    return header;
  }

  async addDirectory(name: string, mtime: Date): Promise<void> {
    if (this.finished) throw new ZipFormatError("zip_closed", "Archive already finished.");
    const entryName = name.endsWith("/") ? name : `${name}/`;
    checkEntryName(entryName);
    const encoded = Buffer.from(entryName, "utf8");
    const stamp = dosDateTime(mtime);
    const offset = this.offset;
    await this.write(this.localHeader(encoded, 0, stamp, false));
    this.entries.push({ name: encoded, directory: true, method: 0, crc: 0, compressed: 0, uncompressed: 0, offset, ...stamp, zip64: false });
  }

  /** Stream one file. `onData` observes the uncompressed bytes (for content hashing). */
  /** `zip64` forces the ZIP64 layout for an entry (used by tests to exercise the large-file path). */
  async addFile(name: string, source: string, size: number, mtime: Date, options: { level?: number; onData?: (chunk: Buffer) => void; zip64?: boolean } = {}): Promise<AddFileResult> {
    if (this.finished) throw new ZipFormatError("zip_closed", "Archive already finished.");
    checkEntryName(name);
    if (name.endsWith("/")) throw new ZipFormatError("zip_entry_name_invalid", "File entries cannot end with a slash.");
    const encoded = Buffer.from(name, "utf8");
    const stamp = dosDateTime(mtime);
    const zip64 = options.zip64 === true || size >= ZIP64_ENTRY_THRESHOLD || this.offset >= LIMIT32;
    const headerOffset = this.offset;
    await this.write(this.localHeader(encoded, 8, stamp, zip64));
    const dataStart = this.offset;
    let crc = 0, uncompressed = 0;
    const counter = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        crc = crc32(chunk, crc); uncompressed += chunk.length; options.onData?.(chunk); callback(null, chunk);
      },
    });
    const sink = new Writable({ write: (chunk: Buffer, _encoding, callback) => { this.write(chunk).then(() => callback(), callback); } });
    await pipeline(createReadStream(source), counter, createDeflateRaw({ level: options.level ?? 6 }), sink);
    const compressed = this.offset - dataStart;
    if (uncompressed !== size) throw new ZipFormatError("zip_source_changed", `File changed while packing: ${name}`);
    if (!zip64 && (compressed >= LIMIT32 || uncompressed >= LIMIT32)) throw new ZipFormatError("zip_entry_too_large", `Entry exceeded the classic ZIP limit: ${name}`);
    const fixed = Buffer.alloc(12);
    fixed.writeUInt32LE(crc, 0);
    fixed.writeUInt32LE(zip64 ? LIMIT32 : compressed, 4);
    fixed.writeUInt32LE(zip64 ? LIMIT32 : uncompressed, 8);
    await this.patch(fixed, headerOffset + 14);
    if (zip64) {
      const extra = Buffer.alloc(16);
      extra.writeBigUInt64LE(BigInt(uncompressed), 0);
      extra.writeBigUInt64LE(BigInt(compressed), 8);
      await this.patch(extra, headerOffset + 30 + encoded.length + 4);
    }
    this.entries.push({ name: encoded, directory: false, method: 8, crc, compressed, uncompressed, offset: headerOffset, ...stamp, zip64 });
    return { crc, compressed, uncompressed };
  }

  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    try {
      const directoryStart = this.offset;
      for (const entry of this.entries) {
        const sizes64 = entry.zip64 || entry.compressed >= LIMIT32 || entry.uncompressed >= LIMIT32;
        const offset64 = entry.offset >= LIMIT32;
        const extraLength = sizes64 || offset64 ? 4 + (sizes64 ? 16 : 0) + (offset64 ? 8 : 0) : 0;
        const header = Buffer.alloc(46 + entry.name.length + extraLength);
        header.writeUInt32LE(0x02014b50, 0);
        header.writeUInt16LE(extraLength ? 45 : 20, 4);
        header.writeUInt16LE(extraLength ? 45 : 20, 6);
        header.writeUInt16LE(0x0800, 8);
        header.writeUInt16LE(entry.method, 10);
        header.writeUInt16LE(entry.time, 12);
        header.writeUInt16LE(entry.date, 14);
        header.writeUInt32LE(entry.crc, 16);
        header.writeUInt32LE(sizes64 ? LIMIT32 : entry.compressed, 20);
        header.writeUInt32LE(sizes64 ? LIMIT32 : entry.uncompressed, 24);
        header.writeUInt16LE(entry.name.length, 28);
        header.writeUInt16LE(extraLength, 30);
        header.writeUInt16LE(0, 32);
        header.writeUInt16LE(0, 34);
        header.writeUInt16LE(0, 36);
        header.writeUInt32LE(entry.directory ? 0x10 : 0, 38);
        header.writeUInt32LE(offset64 ? LIMIT32 : entry.offset, 42);
        entry.name.copy(header, 46);
        if (extraLength) {
          let position = 46 + entry.name.length;
          header.writeUInt16LE(0x0001, position); header.writeUInt16LE(extraLength - 4, position + 2); position += 4;
          if (sizes64) { header.writeBigUInt64LE(BigInt(entry.uncompressed), position); header.writeBigUInt64LE(BigInt(entry.compressed), position + 8); position += 16; }
          if (offset64) header.writeBigUInt64LE(BigInt(entry.offset), position);
        }
        await this.write(header);
      }
      const directorySize = this.offset - directoryStart;
      const count = this.entries.length;
      const needs64 = count >= LIMIT16 || directorySize >= LIMIT32 || directoryStart >= LIMIT32 || this.entries.some(entry => entry.zip64);
      if (needs64) {
        const record = Buffer.alloc(56 + 20);
        const zip64Offset = this.offset;
        record.writeUInt32LE(0x06064b50, 0);
        record.writeBigUInt64LE(44n, 4);
        record.writeUInt16LE(45, 12); record.writeUInt16LE(45, 14);
        record.writeUInt32LE(0, 16); record.writeUInt32LE(0, 20);
        record.writeBigUInt64LE(BigInt(count), 24); record.writeBigUInt64LE(BigInt(count), 32);
        record.writeBigUInt64LE(BigInt(directorySize), 40); record.writeBigUInt64LE(BigInt(directoryStart), 48);
        record.writeUInt32LE(0x07064b50, 56); record.writeUInt32LE(0, 60);
        record.writeBigUInt64LE(BigInt(zip64Offset), 64); record.writeUInt32LE(1, 72);
        await this.write(record);
      }
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
      end.writeUInt16LE(Math.min(count, LIMIT16), 8); end.writeUInt16LE(Math.min(count, LIMIT16), 10);
      end.writeUInt32LE(Math.min(directorySize, LIMIT32), 12); end.writeUInt32LE(Math.min(directoryStart, LIMIT32), 16);
      end.writeUInt16LE(0, 20);
      await this.write(end);
      await this.handle.sync();
    } finally {
      await this.handle.close();
    }
  }

  async abort(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    await this.handle.close();
  }
}

export interface ZipEntry {
  name: string; directory: boolean; method: 0 | 8; crc: number; compressed: number; uncompressed: number; offset: number; mtime: Date;
}

export class ZipReader {
  private constructor(private readonly file: string, private readonly handle: fs.FileHandle, readonly entries: readonly ZipEntry[]) {}

  static async open(file: string): Promise<ZipReader> {
    const handle = await fs.open(file, "r");
    try {
      const size = (await handle.stat()).size;
      const tailLength = Math.min(size, 22 + LIMIT16);
      if (tailLength < 22) throw new ZipFormatError("zip_invalid", "File is too small to be a ZIP archive.");
      const tail = Buffer.alloc(tailLength);
      await readExactly(handle, tail, size - tailLength);
      let endPosition = -1;
      for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { endPosition = i; break; }
      }
      if (endPosition < 0) throw new ZipFormatError("zip_invalid", "End of central directory not found.");
      if (tail.readUInt16LE(endPosition + 4) !== 0 || tail.readUInt16LE(endPosition + 6) !== 0) throw new ZipFormatError("zip_unsupported", "Multi-disk archives are not supported.");
      let count = tail.readUInt16LE(endPosition + 10);
      let directorySize = tail.readUInt32LE(endPosition + 12);
      let directoryStart = tail.readUInt32LE(endPosition + 16);
      const absoluteEnd = size - tailLength + endPosition;
      if (endPosition >= 20 && tail.readUInt32LE(endPosition - 20) === 0x07064b50) {
        const zip64Offset = Number(tail.readBigUInt64LE(endPosition - 20 + 8));
        if (tail.readUInt32LE(endPosition - 20 + 4) !== 0 || tail.readUInt32LE(endPosition - 20 + 16) !== 1) throw new ZipFormatError("zip_unsupported", "Multi-disk archives are not supported.");
        if (!Number.isSafeInteger(zip64Offset) || zip64Offset + 56 > absoluteEnd - 20) throw new ZipFormatError("zip_invalid", "ZIP64 end record is out of range.");
        const record = Buffer.alloc(56);
        await readExactly(handle, record, zip64Offset);
        if (record.readUInt32LE(0) !== 0x06064b50) throw new ZipFormatError("zip_invalid", "ZIP64 end record signature mismatch.");
        count = safeNumber(record.readBigUInt64LE(32));
        directorySize = safeNumber(record.readBigUInt64LE(40));
        directoryStart = safeNumber(record.readBigUInt64LE(48));
      } else if (count === LIMIT16 || directorySize === LIMIT32 || directoryStart === LIMIT32) {
        throw new ZipFormatError("zip_invalid", "ZIP64 locator missing.");
      }
      if (directorySize > MAX_CENTRAL_DIRECTORY_BYTES || directoryStart + directorySize > absoluteEnd) throw new ZipFormatError("zip_invalid", "Central directory is out of range.");
      if (count > 100_001) throw new ZipFormatError("zip_entry_limit", "The archive has too many entries.");
      const directory = Buffer.alloc(directorySize);
      await readExactly(handle, directory, directoryStart);
      const entries: ZipEntry[] = [];
      const seen = new Set<string>();
      let position = 0;
      for (let index = 0; index < count; index++) {
        if (position + 46 > directory.length || directory.readUInt32LE(position) !== 0x02014b50) throw new ZipFormatError("zip_invalid", "Central directory entry is malformed.");
        const flags = directory.readUInt16LE(position + 8);
        const method = directory.readUInt16LE(position + 10);
        const time = directory.readUInt16LE(position + 12), date = directory.readUInt16LE(position + 14);
        const crc = directory.readUInt32LE(position + 16);
        let compressed: number = directory.readUInt32LE(position + 20);
        let uncompressed: number = directory.readUInt32LE(position + 24);
        const nameLength = directory.readUInt16LE(position + 28), extraLength = directory.readUInt16LE(position + 30), commentLength = directory.readUInt16LE(position + 32);
        let offset: number = directory.readUInt32LE(position + 42);
        const external = directory.readUInt32LE(position + 38);
        const unixType = (external >>> 16) & 0xf000;
        if (unixType && unixType !== 0x8000 && unixType !== 0x4000)
          throw new ZipFormatError("zip_unsupported", "Symbolic links and special files cannot be imported.");
        const nameStart = position + 46;
        if (nameStart + nameLength + extraLength + commentLength > directory.length) throw new ZipFormatError("zip_invalid", "Central directory entry is truncated.");
        if (flags & 0x0001) throw new ZipFormatError("zip_unsupported", "Encrypted entries are not supported.");
        if (method !== 0 && method !== 8) throw new ZipFormatError("zip_unsupported", `Unsupported compression method ${method}.`);
        const name = directory.toString("utf8", nameStart, nameStart + nameLength);
        checkEntryName(name);
        let extraPosition = nameStart + nameLength;
        const extraEnd = extraPosition + extraLength;
        while (extraPosition + 4 <= extraEnd) {
          const id = directory.readUInt16LE(extraPosition), length = directory.readUInt16LE(extraPosition + 2);
          if (extraPosition + 4 + length > extraEnd) throw new ZipFormatError("zip_invalid", "Extra field is truncated.");
          if (id === 0x0001) {
            let cursor = extraPosition + 4;
            const take = () => { if (cursor + 8 > extraPosition + 4 + length) throw new ZipFormatError("zip_invalid", "ZIP64 extra field is truncated."); const value = safeNumber(directory.readBigUInt64LE(cursor)); cursor += 8; return value; };
            if (uncompressed === LIMIT32) uncompressed = take();
            if (compressed === LIMIT32) compressed = take();
            if (offset === LIMIT32) offset = take();
          }
          extraPosition += 4 + length;
        }
        if (offset + 30 > directoryStart) throw new ZipFormatError("zip_invalid", "Local header offset is out of range.");
        const directoryEntry = name.endsWith("/") || Boolean(external & 0x10);
        if (directoryEntry && (uncompressed !== 0 || compressed !== 0 && method === 0)) throw new ZipFormatError("zip_invalid", "Directory entries must be empty.");
        if (seen.has(name)) throw new ZipFormatError("zip_invalid", `Duplicate entry: ${name}`);
        seen.add(name);
        entries.push({ name, directory: directoryEntry, method, crc, compressed, uncompressed, offset, mtime: fromDosDateTime(time, date) });
        position = nameStart + nameLength + extraLength + commentLength;
      }
      if (position !== directory.length) throw new ZipFormatError("zip_invalid", "Central directory size mismatch.");
      return new ZipReader(file, handle, entries);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  private async dataRange(entry: ZipEntry): Promise<{ start: number; end: number }> {
    const header = Buffer.alloc(30);
    await readExactly(this.handle, header, entry.offset);
    if (header.readUInt32LE(0) !== 0x04034b50) throw new ZipFormatError("zip_invalid", `Local header missing for ${entry.name}.`);
    const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    return { start, end: start + entry.compressed };
  }

  /** Extract to `destination`, verifying size and CRC. `onData` observes decompressed bytes. */
  async extract(entry: ZipEntry, destination: string, onData?: (chunk: Buffer) => void): Promise<void> {
    if (entry.directory) throw new ZipFormatError("zip_invalid", "Cannot extract a directory entry as a file.");
    const { start, end } = await this.dataRange(entry);
    let crc = 0, produced = 0;
    const verify = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        produced += chunk.length;
        if (produced > entry.uncompressed) { callback(new ZipFormatError("zip_entry_corrupt", `Entry is larger than declared: ${entry.name}`)); return; }
        crc = crc32(chunk, crc); onData?.(chunk); callback(null, chunk);
      },
    });
    const output = createWriteStream(destination, { flags: "wx" });
    try {
      if (entry.compressed === 0) {
        await pipeline(async function* () { /* empty entry */ }, verify, output);
      } else {
        const source = createReadStream(this.file, { start, end: end - 1 });
        await (entry.method === 8 ? pipeline(source, createInflateRaw(), verify, output) : pipeline(source, verify, output));
      }
      if (produced !== entry.uncompressed || crc !== entry.crc) throw new ZipFormatError("zip_entry_corrupt", `Entry failed verification: ${entry.name}`);
    } catch (error) {
      await fs.rm(destination, { force: true });
      throw corruptEntry(error, entry.name);
    }
  }

  /** Read a small entry fully (manifest-sized), bounded by `maxBytes`. */
  async readBuffer(entry: ZipEntry, maxBytes: number): Promise<Buffer> {
    if (entry.directory || entry.uncompressed > maxBytes) throw new ZipFormatError("zip_entry_too_large", `Entry exceeds ${maxBytes} bytes: ${entry.name}`);
    const { start, end } = await this.dataRange(entry);
    const chunks: Buffer[] = [];
    let crc = 0, produced = 0;
    const collect = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        produced += chunk.length;
        if (produced > entry.uncompressed) { callback(new ZipFormatError("zip_entry_corrupt", `Entry is larger than declared: ${entry.name}`)); return; }
        crc = crc32(chunk, crc); chunks.push(chunk); callback();
      },
    });
    if (entry.compressed > 0) {
      const source = createReadStream(this.file, { start, end: end - 1 });
      try { await (entry.method === 8 ? pipeline(source, createInflateRaw(), collect) : pipeline(source, collect)); }
      catch (error) { throw corruptEntry(error, entry.name); }
    }
    if (produced !== entry.uncompressed || crc !== entry.crc) throw new ZipFormatError("zip_entry_corrupt", `Entry failed verification: ${entry.name}`);
    return Buffer.concat(chunks);
  }

  async close(): Promise<void> { await this.handle.close(); }
}

/** zlib reports damaged streams as plain errors; file-system faults pass through. */
function corruptEntry(error: unknown, name: string): unknown {
  if (error instanceof ZipFormatError) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return error;
  return new ZipFormatError("zip_entry_corrupt", `Entry could not be decompressed: ${name}`);
}

async function readExactly(handle: fs.FileHandle, buffer: Buffer, position: number): Promise<void> {
  let read = 0;
  while (read < buffer.length) {
    const result = await handle.read(buffer, read, buffer.length - read, position + read);
    if (result.bytesRead === 0) throw new ZipFormatError("zip_invalid", "Unexpected end of archive.");
    read += result.bytesRead;
  }
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError("zip_invalid", "Archive field exceeds the supported range.");
  return Number(value);
}
