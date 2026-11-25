import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import * as path from "node:path";
import { boundedJson, transportOptions, trustedServiceUrl } from "./transportPolicy.js";

export const officeMaxBytes = 20 * 1024 * 1024;
export class OfficeError extends Error { constructor(readonly code: string) { super(code); } }

function inside(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Accept ordinary Office documents only inside the selected project's editable tree. */
export async function officeWorkFile(root: string, file: string): Promise<{file: string; extension: string}> {
  root = path.resolve(root); file = path.resolve(file);
  const work = path.join(root, "work");
  const extension = path.extname(file).toLowerCase();
  if (!inside(work, file) || ![".docx", ".xlsx", ".pptx"].includes(extension)) {
    throw new OfficeError("office_work_file_required");
  }
  // Check every component, including Documents and project/work directories.
  let part = path.parse(file).root;
  for (const component of file.slice(part.length).split(path.sep)) {
    part = path.join(part, component);
    const stat = await fs.lstat(part);
    if (part === file && !stat.isSymbolicLink() && (!stat.isFile() || stat.nlink !== 1)) throw new OfficeError("office_file_size_or_type");
    if (stat.isSymbolicLink() || (part !== file && !stat.isDirectory())) throw new OfficeError("office_work_file_required");
  }
  return {file, extension};
}

/** Read one immutable snapshot. Never write the source or follow a protected-file link. */
export async function officeSnapshot(root: string, file: string, documents: string): Promise<{ bytes: Buffer; source: string; extension: string; revision: string }> {
  root = path.resolve(root); file = path.resolve(file); documents = path.resolve(documents);
  if (!inside(documents, root)) throw new OfficeError("office_work_file_required");
  const {extension} = await officeWorkFile(root, file);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > officeMaxBytes) {
      throw new OfficeError("office_file_size_or_type");
    }
    // In the supported Linux workspace verify the opened inode's actual location,
    // closing the ancestor-rename/symlink race between lstat and open.
    if (process.platform === "linux" && await fs.realpath(`/proc/self/fd/${handle.fd}`) !== file) {
      throw new OfficeError("office_work_file_required");
    }
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (read.bytesRead === 0) throw new OfficeError("office_file_changed");
      offset += read.bytesRead;
    }
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.nlink !== 1) {
      throw new OfficeError("office_file_changed");
    }
    if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) throw new OfficeError("office_file_size_or_type");
    return { bytes, source: createHash("sha256").update(file).digest("hex"), extension, revision: createHash("sha256").update(bytes).digest("hex") };
  } finally { await handle.close(); }
}

export function officeMicrosoftUrl(value: unknown, upload = false): string {
  if (typeof value !== "string" || value.length > 8192 || /[\\\x00-\x20]/.test(value)) throw new OfficeError("office_response_invalid");
  let url: URL;
  try { url = new URL(value); } catch { throw new OfficeError("office_response_invalid"); }
  const host = url.hostname;
  const allowed = host.endsWith(".sharepoint.com") || (upload ? host.endsWith(".up.1drv.com") : ["onedrive.live.com", "1drv.ms"].includes(host));
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port || !allowed) throw new OfficeError("office_response_invalid");
  return value;
}

export class OfficeClient {
  private connectionId?: string;
  constructor(private readonly accessToken: () => Promise<string>, private readonly send: typeof fetch = fetch) {}

  private async request(endpoint: string, data?: unknown): Promise<Record<string, unknown>> {
    const base = trustedServiceUrl("https://app.editorlm.com", "account-web");
    const response = await this.send(new URL(`/api/office/${endpoint}`, base), {
      ...transportOptions(60_000), method: data === undefined ? "GET" : "POST", credentials: "omit",
      headers: { Authorization: `Bearer ${await this.accessToken()}`, ...(data === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    if (response.status === 404) { await response.body?.cancel(); throw new OfficeError("office_not_enabled"); }
    let body: Record<string, unknown>;
    try { body = await boundedJson(response, 65536) as Record<string, unknown>; }
    catch { throw new OfficeError("office_unavailable"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new OfficeError("office_response_invalid");
    if (!response.ok) throw new OfficeError(typeof body.error === "string" && /^office_[a-z_]+$/.test(body.error) ? body.error : "office_unavailable");
    return body;
  }

  async status(): Promise<{ connected: boolean; label: string }> {
    const body = await this.request("status");
    if (typeof body.connected !== "boolean" || typeof body.label !== "string" || body.label.length > 254
      || (body.connected && (typeof body.connectionId !== "string" || !/^[a-f0-9]{32}$/.test(body.connectionId)))) throw new OfficeError("office_response_invalid");
    this.connectionId = body.connected ? body.connectionId as string : undefined;
    return { connected: body.connected, label: body.label };
  }

  async lookup(source: string): Promise<{ copyId: string; revision: string } | undefined> {
    const body = await this.request("lookup", { source });
    if (body.copyId === null) return;
    if (typeof body.copyId !== "string" || !/^[a-f0-9]{64}$/.test(body.copyId)
      || typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision)) throw new OfficeError("office_response_invalid");
    return { copyId: body.copyId, revision: body.revision };
  }

  async open(copyId: string): Promise<string> {
    return officeMicrosoftUrl((await this.request("open", { copyId })).webUrl);
  }

  async copy(snapshot: Awaited<ReturnType<typeof officeSnapshot>>): Promise<string> {
    if (!this.connectionId) throw new OfficeError("office_reconnect_required");
    const operation = randomBytes(32).toString("hex");
    const copy = await this.request("copies", { source: snapshot.source, operation, extension: snapshot.extension, size: snapshot.bytes.length,
      revision: snapshot.revision, connectionId: this.connectionId });
    if (copy.copyId !== operation) throw new OfficeError("office_response_invalid");
    const upload = officeMicrosoftUrl(copy.uploadUrl, true);
    // Pre-authenticated, file-scoped Microsoft URL. No EditorLM or Graph bearer goes here.
    const chunkSize = 10 * 320 * 1024;
    for (let offset = 0; offset < snapshot.bytes.length; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, snapshot.bytes.length);
      let response: Response;
      try {
        response = await this.send(upload, { ...transportOptions(120_000), method: "PUT", credentials: "omit",
          headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes ${offset}-${end - 1}/${snapshot.bytes.length}` },
          body: new Uint8Array(snapshot.bytes.subarray(offset, end)),
        });
      } catch { throw new OfficeError("office_copy_uncertain"); }
      await response.body?.cancel();
      const final = end === snapshot.bytes.length;
      if (final ? ![200, 201].includes(response.status) : response.status !== 202) throw new OfficeError("office_copy_uncertain");
    }
    return this.open(operation);
  }
}
