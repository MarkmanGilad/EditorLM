/** Account-service transfer API and direct Azure Blob upload/download.
 *
 * The extension talks only to the account website with its account session;
 * the website forwards to the cloud controller, which issues short-lived,
 * single-blob SAS links. Package bytes move straight between the workspace
 * and the transfer container; they never pass through the website. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { transferDeployment } from "./deployment.js";

export type TransferAction = "create" | "upload-link" | "complete" | "inbox" | "outbox" | "download" | "accept" | "cancel" | "limits";

export interface TransferLimits { expiryDays: number; maxBytes: number; maxOpenPerSender: number; maxTotalBytesPerAccount: number }

export interface TransferRecordView {
  id: string; projectName: string; status: string; bytes: number; createdAt: string;
  senderEmail?: string; recipientEmail?: string; contentSha256?: string; uploadedAt?: string; expiresAt?: string; message?: string;
}

export interface TransferLink { url: string; expiresAt?: string; blockSizeBytes?: number }

export class TransferRequestError extends Error {
  constructor(public readonly code: string, public readonly status?: number) { super(code); }
}

type FetchLike = typeof fetch;
interface TokenSource { getActiveAccessToken(forceRefresh?: boolean): Promise<string> }

const responseLimitBytes = 512 * 1024;
const idPattern = /^[a-f0-9]{32}$/;

async function boundedJson(response: Response, limit: number): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body?.getReader();
  if (reader) try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); throw new TransferRequestError("transfer_response_invalid", response.status); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const text = Buffer.concat(chunks).toString("utf8");
  try { return text ? JSON.parse(text) : null; }
  catch { throw new TransferRequestError("transfer_response_invalid", response.status); }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TransferRequestError("transfer_response_invalid");
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, max = 512): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > max) throw new TransferRequestError("transfer_response_invalid");
  return value;
}

function requiredString(value: unknown, max = 512): string {
  const result = optionalString(value, max);
  if (result === undefined) throw new TransferRequestError("transfer_response_invalid");
  return result;
}

function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new TransferRequestError("transfer_response_invalid");
  return value as number;
}

export function parseTransferRecord(value: unknown): TransferRecordView {
  const row = record(value);
  const id = requiredString(row.id, 64);
  if (!idPattern.test(id)) throw new TransferRequestError("transfer_response_invalid");
  return {
    id, projectName: requiredString(row.projectName, 200), status: requiredString(row.status, 32), bytes: count(row.bytes),
    createdAt: requiredString(row.createdAt, 64), senderEmail: optionalString(row.senderEmail, 254), recipientEmail: optionalString(row.recipientEmail, 254),
    contentSha256: optionalString(row.contentSha256, 64), uploadedAt: optionalString(row.uploadedAt, 64), expiresAt: optionalString(row.expiresAt, 64),
    message: optionalString(row.message, 500),
  };
}

export function parseTransferLimits(value: unknown): TransferLimits {
  const row = record(value);
  return { expiryDays: count(row.expiryDays), maxBytes: count(row.maxBytes), maxOpenPerSender: count(row.maxOpenPerSender), maxTotalBytesPerAccount: count(row.maxTotalBytesPerAccount) };
}

/** Only HTTPS Azure Blob endpoints; the SAS query is opaque to us. */
export function checkBlobUrl(value: unknown): string {
  const text = requiredString(value, 4096);
  let url: URL;
  try { url = new URL(text); } catch { throw new TransferRequestError("transfer_response_invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || !/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(url.hostname)
    || !url.searchParams.has("sig")) throw new TransferRequestError("transfer_response_invalid");
  return url.toString();
}

/** The controller returns `{transfer, uploadUrl, uploadUrlExpiresAt}` or the download equivalent. */
export function parseTransferLink(value: unknown, kind: "upload" | "download"): TransferLink {
  const row = record(value);
  const blockSize = row.blockSizeBytes;
  return { url: checkBlobUrl(row[`${kind}Url`]), expiresAt: optionalString(row[`${kind}UrlExpiresAt`], 64),
    ...(blockSize === undefined ? {} : { blockSizeBytes: count(blockSize) }) };
}

export class ProjectTransferClient {
  constructor(private readonly tokens: TokenSource, private readonly options: { origin?: string; fetchImpl?: FetchLike; timeoutMs?: number; apiPrefix?: string } = {}) {
    if (!options.origin) Object.assign(this.options, transferDeployment());
  }

  private get origin(): string { return this.options.origin ?? "https://app.editorlm.com"; }

  async call(action: TransferAction, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const send = async (refresh: boolean) => fetchImpl(`${this.origin}${this.options.apiPrefix ?? "/api/transfers"}/${action}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(this.options.timeoutMs ?? 45_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.tokens.getActiveAccessToken(refresh)}` },
      body: JSON.stringify(body),
    });
    let response: Response;
    try {
      response = await send(false);
      if (response.status === 401) response = await send(true);
    } catch (error) {
      if (error instanceof TransferRequestError) throw error;
      throw new TransferRequestError("transfer_service_unavailable");
    }
    const payload = await boundedJson(response, responseLimitBytes);
    if (!response.ok) {
      const code = payload && typeof payload === "object" && typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error : response.status >= 500 ? "transfer_service_unavailable" : "transfer_request_rejected";
      throw new TransferRequestError(/^[a-z0-9_]{1,64}$/.test(code) ? code : "transfer_request_rejected", response.status);
    }
    return record(payload);
  }

  async limits(): Promise<TransferLimits> { const result = await this.call("limits"); return parseTransferLimits(result.limits ?? result); }

  async inbox(): Promise<TransferRecordView[]> { return this.list("inbox"); }

  async outbox(): Promise<TransferRecordView[]> { return this.list("outbox"); }

  private async list(action: "inbox" | "outbox"): Promise<TransferRecordView[]> {
    const rows = (await this.call(action)).transfers;
    if (!Array.isArray(rows) || rows.length > 500) throw new TransferRequestError("transfer_response_invalid");
    return rows.map(parseTransferRecord);
  }

  async create(input: { projectName: string; bytes: number; recipientEmail: string; message?: string }): Promise<{ transfer: TransferRecordView; upload: TransferLink }> {
    const result = await this.call("create", { projectName: input.projectName, bytes: input.bytes, recipientEmail: input.recipientEmail,
      ...(input.message ? { message: input.message } : {}) });
    return { transfer: parseTransferRecord(result.transfer), upload: parseTransferLink(result, "upload") };
  }

  async uploadLink(id: string): Promise<TransferLink> { return parseTransferLink(await this.call("upload-link", { id }), "upload"); }

  async complete(id: string, bytes: number, contentSha256: string): Promise<TransferRecordView> {
    return parseTransferRecord((await this.call("complete", { id, bytes, contentSha256 })).transfer);
  }

  async download(id: string): Promise<{ transfer: TransferRecordView; download: TransferLink }> {
    const result = await this.call("download", { id });
    return { transfer: parseTransferRecord(result.transfer), download: parseTransferLink(result, "download") };
  }

  async accept(id: string): Promise<void> { await this.call("accept", { id }); }

  async cancel(id: string): Promise<void> { await this.call("cancel", { id }); }
}

const storageVersion = "2021-12-02";
const defaultBlockBytes = 8 * 1024 * 1024;
const maxBlocks = 50_000;

export interface BlobTransferOptions {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  progress?: (bytes: number) => void;
  /** Called when the SAS is rejected (403) so a fresh link can continue the same transfer. */
  renewUrl?: () => Promise<string>;
  blockBytes?: number;
  attempts?: number;
}

function withQuery(url: string, params: Record<string, string>): string {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.toString();
}

function blockId(index: number): string { return Buffer.from(String(index).padStart(8, "0"), "ascii").toString("base64"); }

async function retrying<T>(attempts: number, signal: AbortSignal | undefined, action: (attempt: number) => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal?.aborted) throw new TransferRequestError("transfer_cancelled");
    try { return await action(attempt); }
    catch (error) {
      lastError = error;
      if (error instanceof TransferRequestError && (error.code === "transfer_cancelled" || error.code === "transfer_link_rejected")) throw error;
      if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError instanceof TransferRequestError ? lastError : new TransferRequestError("transfer_upload_failed");
}

/** Block-blob upload through a SAS URL; retries blocks and renews an expired link. */
export async function uploadBlob(url: string, file: string, size: number, options: BlobTransferOptions = {}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const blockBytes = options.blockBytes ?? defaultBlockBytes;
  const total = Math.ceil(size / blockBytes);
  if (size > 0 && total > maxBlocks) throw new TransferRequestError("transfer_package_too_large");
  let current = checkBlobUrl(url);
  const attempts = options.attempts ?? 4;
  const handle = await fs.open(file, "r");
  try {
    const ids: string[] = [];
    let sent = 0;
    for (let index = 0; index < total; index++) {
      const length = Math.min(blockBytes, size - index * blockBytes);
      const chunk = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const result = await handle.read(chunk, read, length - read, index * blockBytes + read);
        if (result.bytesRead === 0) throw new TransferRequestError("transfer_package_changed");
        read += result.bytesRead;
      }
      const id = blockId(index);
      await retrying(attempts, options.signal, async () => {
        let response: Response;
        try {
          response = await fetchImpl(withQuery(current, { comp: "block", blockid: id }), {
            method: "PUT", body: new Uint8Array(chunk), redirect: "error", signal: options.signal,
            headers: { "x-ms-version": storageVersion, "Content-Length": String(length), "x-ms-blob-type": "BlockBlob" },
          });
        } catch (error) {
          if (options.signal?.aborted) throw new TransferRequestError("transfer_cancelled");
          throw error;
        }
        if (response.status === 403 && options.renewUrl) { current = checkBlobUrl(await options.renewUrl()); throw new TransferRequestError("transfer_link_renewed", 403); }
        if (response.status === 403) throw new TransferRequestError("transfer_link_rejected", 403);
        if (response.status !== 201) throw new TransferRequestError("transfer_upload_failed", response.status);
      });
      ids.push(id);
      sent += length;
      options.progress?.(sent);
    }
    const list = `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids.map(id => `<Latest>${id}</Latest>`).join("")}</BlockList>`;
    await retrying(attempts, options.signal, async () => {
      const response = await fetchImpl(withQuery(current, { comp: "blocklist" }), {
        method: "PUT", body: list, redirect: "error", signal: options.signal,
        headers: { "x-ms-version": storageVersion, "Content-Type": "application/xml", "x-ms-blob-content-type": "application/zip" },
      });
      if (response.status === 403 && options.renewUrl) { current = checkBlobUrl(await options.renewUrl()); throw new TransferRequestError("transfer_link_renewed", 403); }
      if (response.status === 403) throw new TransferRequestError("transfer_link_rejected", 403);
      if (response.status !== 201) throw new TransferRequestError("transfer_upload_failed", response.status);
    });
  } finally {
    await handle.close();
  }
}

/** Download to `destination`, resuming with Range on interruption, then verify size and SHA-256. */
export async function downloadBlob(url: string, destination: string, expected: { bytes: number; sha256: string }, options: BlobTransferOptions = {}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let current = checkBlobUrl(url);
  const attempts = options.attempts ?? 4;
  await fs.rm(destination, { force: true });
  let received = 0;
  await retrying(attempts, options.signal, async () => {
    // Resume from what actually reached the disk, not from what was counted in flight.
    received = await fs.stat(destination).then(stat => stat.size, () => 0);
    const response = await fetchImpl(current, {
      method: "GET", redirect: "error", signal: options.signal,
      headers: { "x-ms-version": storageVersion, ...(received > 0 ? { Range: `bytes=${received}-` } : {}) },
    });
    if (response.status === 403 && options.renewUrl) { current = checkBlobUrl(await options.renewUrl()); throw new TransferRequestError("transfer_link_renewed", 403); }
    if (response.status === 403) throw new TransferRequestError("transfer_link_rejected", 403);
    if (received > 0 && response.status === 200) { received = 0; await fs.rm(destination, { force: true }); }
    else if (response.status !== (received > 0 ? 206 : 200)) throw new TransferRequestError("transfer_download_failed", response.status);
    if (!response.body) throw new TransferRequestError("transfer_download_failed", response.status);
    const output = createWriteStream(destination, { flags: received > 0 ? "a" : "w" });
    const counter = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        received += chunk.length;
        if (received > expected.bytes) { callback(new TransferRequestError("transfer_download_failed")); return; }
        options.progress?.(received); callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), counter, output);
    received = (await fs.stat(destination)).size;
    if (received !== expected.bytes) throw new TransferRequestError("transfer_download_incomplete");
  });
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(destination)) hash.update(chunk as Buffer);
  if (hash.digest("hex") !== expected.sha256) {
    await fs.rm(destination, { force: true });
    throw new TransferRequestError("transfer_download_corrupt");
  }
}

/** SHA-256 of a finished package file, reported to the service on completion. */
export async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
