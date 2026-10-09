import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { ProjectTransferClient, TransferRequestError, checkBlobUrl, downloadBlob, parseTransferRecord, uploadBlob } from "../src/project/transfer/transferClient.js";

const sas = "https://editorlmtransfers.blob.core.windows.net/transfers/0123456789abcdef0123456789abcdef/project.zip?sv=2021-12-02&sp=cw&sig=abc";
const record = { id: "0123456789abcdef0123456789abcdef", projectName: "Case", status: "ready", bytes: 10, createdAt: "2026-10-08T10:00:00Z", senderEmail: "a@example.invalid" };

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

test("account API calls carry the session token, retry once after 401 and map error codes", async () => {
  const calls: { url: string; auth: string; body: unknown }[] = [];
  let tokens = 0;
  const responses: Response[] = [jsonResponse(401, { error: "browser_auth_required" }), jsonResponse(200, { transfers: [record] }), jsonResponse(404, { error: "transfer_recipient_unknown" }), new Response("<html>", { status: 502 }),
    jsonResponse(200, { transfer: { ...record, status: "awaiting_upload" }, uploadUrl: sas, uploadUrlExpiresAt: "2026-10-08T11:00:00Z" }), jsonResponse(200, { transfer: record, downloadUrl: sas.replace("sp=cw", "sp=r"), downloadUrlExpiresAt: "2026-10-08T11:00:00Z" }),
    jsonResponse(200, { expiryDays: 14, maxBytes: 2048, maxOpenPerSender: 5, maxTotalBytesPerAccount: 4096 })];
  const client = new ProjectTransferClient({ getActiveAccessToken: async refresh => `token-${refresh ? "fresh" : "cached"}-${tokens++}` }, {
    origin: "https://app.example.invalid",
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), auth: String((init?.headers as Record<string, string>).Authorization), body: JSON.parse(String(init?.body)) });
      return responses.shift()!;
    },
  });
  const inbox = await client.inbox();
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0]!.projectName, "Case");
  assert.deepEqual(calls.map(call => call.url), ["https://app.example.invalid/api/transfers/inbox", "https://app.example.invalid/api/transfers/inbox"]);
  assert.deepEqual(calls.map(call => call.auth), ["Bearer token-cached-0", "Bearer token-fresh-1"]);
  await assert.rejects(client.create({ projectName: "Case", bytes: 1, recipientEmail: "b@example.invalid" }), (error: TransferRequestError) => error.code === "transfer_recipient_unknown" && error.status === 404);
  assert.deepEqual(calls.at(-1)!.body, { projectName: "Case", bytes: 1, recipientEmail: "b@example.invalid" });
  await assert.rejects(client.limits(), (error: TransferRequestError) => error.code === "transfer_response_invalid");
  const created = await client.create({ projectName: "Case", bytes: 1, recipientEmail: "b@example.invalid" });
  assert.equal(created.upload.url, sas);
  assert.equal(created.transfer.status, "awaiting_upload");
  const download = await client.download(record.id);
  assert.equal(download.download.url, sas.replace("sp=cw", "sp=r"));
  assert.deepEqual(await client.limits(), { expiryDays: 14, maxBytes: 2048, maxOpenPerSender: 5, maxTotalBytesPerAccount: 4096 });
  await assert.rejects(new ProjectTransferClient({ getActiveAccessToken: async () => "t" }, { fetchImpl: async () => { throw new Error("offline"); } }).limits(),
    (error: TransferRequestError) => error.code === "transfer_service_unavailable");
});

test("service responses are validated before use", () => {
  assert.throws(() => parseTransferRecord({ ...record, id: "../x" }), TransferRequestError);
  assert.throws(() => parseTransferRecord({ ...record, bytes: -1 }), TransferRequestError);
  assert.throws(() => parseTransferRecord({ ...record, message: "x".repeat(501) }), TransferRequestError);
  assert.equal(parseTransferRecord(record).senderEmail, "a@example.invalid");
  assert.equal(checkBlobUrl(sas), sas);
  for (const bad of ["http://editorlmtransfers.blob.core.windows.net/x?sig=a", "https://evil.invalid/x?sig=a", "https://editorlmtransfers.blob.core.windows.net/x", "https://u:p@editorlmtransfers.blob.core.windows.net/x?sig=a"]) {
    assert.throws(() => checkBlobUrl(bad), TransferRequestError, bad);
  }
});

test("full Unicode transfer lists fit the shared budget and oversized streams are cancelled", async () => {
  const rows = Array.from({ length: 50 }, (_, index) => ({ ...record, id: index.toString(16).padStart(32, "0"), projectName: "א".repeat(200), message: "ב".repeat(500) }));
  const client = new ProjectTransferClient({ getActiveAccessToken: async () => "token" }, {
    fetchImpl: async () => new Response(JSON.stringify({ transfers: rows }), { status: 200 }),
  });
  assert.equal((await client.inbox()).length, 50);
  let cancelled = false;
  const large = new ProjectTransferClient({ getActiveAccessToken: async () => "token" }, {
    fetchImpl: async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(64 * 1024)); },
      cancel() { cancelled = true; },
    })),
  });
  await assert.rejects(large.inbox(), { code: "transfer_response_invalid" });
  assert.equal(cancelled, true);
});

test("block upload sends ordered blocks, commits the block list and renews a rejected link", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-upload-"));
  try {
    const content = randomBytes(2 * 1024 + 100);
    const file = path.join(root, "package.zip");
    await fs.writeFile(file, content);
    const requests: { url: URL; method: string; body: Buffer | string; headers: Record<string, string> }[] = [];
    let rejectOnce = true;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body instanceof Uint8Array ? Buffer.from(init.body) : String(init?.body ?? "");
      requests.push({ url, method: init?.method ?? "GET", body, headers: init?.headers as Record<string, string> });
      if (url.searchParams.get("sig") === "abc" && rejectOnce) { rejectOnce = false; return new Response("", { status: 403 }); }
      return new Response("", { status: 201 });
    };
    const progress: number[] = [];
    await uploadBlob(sas, file, content.length, { fetchImpl, blockBytes: 1024, renewUrl: async () => sas.replace("sig=abc", "sig=renewed"), progress: sent => progress.push(sent), attempts: 3 });
    const blocks = requests.filter(request => request.url.searchParams.get("comp") === "block");
    assert.equal(requests[0]!.url.searchParams.get("sig"), "abc");
    assert.ok(requests.slice(1).every(request => request.url.searchParams.get("sig") === "renewed"), "later requests use the renewed link");
    const committed = blocks.filter((_, index) => index !== 0);
    assert.deepEqual(committed.map(request => request.body.length), [1024, 1024, 100]);
    assert.ok(Buffer.concat(committed.map(request => request.body as Buffer)).equals(content));
    assert.ok(committed.every(request => request.headers["x-ms-version"] === "2021-12-02" && request.method === "PUT"));
    const ids = committed.map(request => request.url.searchParams.get("blockid"));
    assert.deepEqual(ids.map(id => Buffer.from(id!, "base64").toString("ascii")), ["00000000", "00000001", "00000002"]);
    const list = requests.at(-1)!;
    assert.equal(list.url.searchParams.get("comp"), "blocklist");
    assert.equal(list.body, `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids.map(id => `<Latest>${id}</Latest>`).join("")}</BlockList>`);
    assert.deepEqual(progress, [1024, 2048, 2148]);
    await assert.rejects(uploadBlob(sas, file, content.length, { fetchImpl: async () => new Response("", { status: 403 }), attempts: 2 }), (error: TransferRequestError) => error.code === "transfer_link_rejected");
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(uploadBlob(sas, file, content.length, { fetchImpl, signal: controller.signal }), (error: TransferRequestError) => error.code === "transfer_cancelled");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("download resumes with a Range request after an interrupted body and verifies the hash", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-download-"));
  try {
    const content = randomBytes(5000);
    const sha256 = createHash("sha256").update(content).digest("hex");
    const ranges: (string | undefined)[] = [];
    let interrupted = false;
    const fetchImpl: typeof fetch = async (_input, init) => {
      const range = (init?.headers as Record<string, string>).Range;
      ranges.push(range);
      const start = range ? Number(range.replace("bytes=", "").replace("-", "")) : 0;
      const slice = content.subarray(start);
      if (!interrupted) {
        interrupted = true;
        const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(slice.subarray(0, 1500))); setTimeout(() => controller.error(new Error("connection reset")), 20); } });
        return new Response(stream, { status: 200 });
      }
      return new Response(new Uint8Array(slice), { status: range ? 206 : 200 });
    };
    const destination = path.join(root, "package.zip");
    const progress: number[] = [];
    await downloadBlob(sas, destination, { bytes: content.length, sha256 }, { fetchImpl, progress: received => progress.push(received) });
    assert.equal(ranges[0], undefined);
    assert.equal(ranges.length, 2);
    assert.match(ranges[1]!, /^bytes=\d+-$/);
    assert.ok(Number(ranges[1]!.slice(6, -1)) <= 1500, "resume offset never exceeds the bytes that were received");
    assert.ok((await fs.readFile(destination)).equals(content));
    assert.equal(progress.at(-1), content.length);
    await assert.rejects(downloadBlob(sas, destination, { bytes: content.length, sha256: "0".repeat(64) }, { fetchImpl: async () => new Response(new Uint8Array(content), { status: 200 }) }),
      (error: TransferRequestError) => error.code === "transfer_download_corrupt");
    await assert.rejects(fs.stat(destination), "corrupt download must be removed");
    await assert.rejects(downloadBlob(sas, destination, { bytes: 10, sha256 }, { fetchImpl: async () => new Response(new Uint8Array(content), { status: 200 }), attempts: 1 }),
      (error: TransferRequestError) => error.code === "transfer_download_failed");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
