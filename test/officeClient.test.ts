import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { OfficeClient, officeMaxBytes, officeMicrosoftUrl, officeSnapshot } from "../src/gateway/officeClient.js";

test("Office snapshots read work files without modifying them; reject protected paths and hard links", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-office-"));
  try {
    const root = path.join(directory, "project");
    const work = path.join(root, "work");
    await fs.mkdir(work, { recursive: true });
    await fs.mkdir(path.join(root, "sources"));
    const file = path.join(work, "מסמך.DOCX");
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 10, 20]);
    await fs.writeFile(file, bytes);
    const snapshot = await officeSnapshot(root, file, directory);
    assert.deepEqual(snapshot.bytes, bytes);
    assert.equal(snapshot.extension, ".docx");
    assert.match(snapshot.source, /^[a-f0-9]{64}$/);
    assert.deepEqual(await fs.readFile(file), bytes);
    const source = path.join(root, "sources", "source.docx");
    await fs.writeFile(source, bytes);
    await assert.rejects(officeSnapshot(root, source, directory), /office_work_file_required/);
    await assert.rejects(officeSnapshot(root, file, path.join(directory, "another")), /office_work_file_required/);
    const link = path.join(work, "linked.docx");
    await fs.link(source, link);
    await assert.rejects(officeSnapshot(root, link, directory), /office_file_size_or_type/);
    const linkedFolder = path.join(work, "linked");
    await fs.symlink(path.join(root, "sources"), linkedFolder, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(officeSnapshot(root, path.join(linkedFolder, "source.docx"), directory), /office_work_file_required/);
    await fs.writeFile(file, "not an Office ZIP container");
    await assert.rejects(officeSnapshot(root, file, directory), /office_file_size_or_type/);
    await fs.writeFile(file, Buffer.alloc(officeMaxBytes + 1));
    await assert.rejects(officeSnapshot(root, file, directory), /office_file_size_or_type/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("Office rejects untrusted upload and document URL destinations", () => {
  for (const url of ["https://evil.test/upload", "https://tenant.sharepoint.com.evil.test/a", "https://user@tenant.sharepoint.com/a",
    "https://tenant.sharepoint.com:444/a", "http://tenant.sharepoint.com/a", "https://tenant.sharepoint.com/a#fragment", "https://tenant.sharepoint.com/\\evil.test"]) {
    assert.throws(() => officeMicrosoftUrl(url, true), /office_response_invalid/);
  }
  assert.throws(() => officeMicrosoftUrl("https://onedrive.live.com/a", true), /office_response_invalid/);
  assert.equal(officeMicrosoftUrl("https://tenant.sharepoint.com/a", true), "https://tenant.sharepoint.com/a");
  assert.equal(officeMicrosoftUrl("https://onedrive.live.com/a"), "https://onedrive.live.com/a");
});

test("Office bytes go directly to Microsoft in aligned chunks with no account credentials", async () => {
  const calls: { url: URL; init: RequestInit }[] = [];
  const bytes = Buffer.alloc(10 * 320 * 1024 + 17, 42);
  const source = "a".repeat(64);
  const revision = "d".repeat(64);
  const send: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/office/status") return Response.json({ connected: true, label: "user@example.test", connectionId: "e".repeat(32) });
    calls.push({ url, init });
    if (url.pathname === "/api/office/copies") {
      const data = JSON.parse(String(init.body));
      assert.deepEqual(Object.keys(data).sort(), ["connectionId", "extension", "operation", "revision", "size", "source"]);
      assert.equal(data.source, source);
      assert.equal(data.size, bytes.length);
      return Response.json({ copyId: data.operation, uploadUrl: "https://sn3302.up.1drv.com/upload?secret=capability" });
    }
    if (url.pathname === "/api/office/open") return Response.json({ webUrl: "https://onedrive.live.com/edit" });
    const range = new Headers(init.headers).get("content-range");
    return Response.json({}, { status: range?.startsWith("bytes 0-") ? 202 : 201 });
  };
  const client = new OfficeClient(async () => "editorlm-token", send);
  await client.status();
  assert.equal(await client.copy({ bytes, source, revision, extension: ".docx" }), "https://onedrive.live.com/edit");
  assert.equal(calls.length, 4);
  const chunks = calls.filter(call => call.url.hostname !== "app.editorlm.com");
  assert.deepEqual(Buffer.concat(chunks.map(call => Buffer.from(call.init.body as Uint8Array))), bytes);
  for (const call of calls) {
    assert.equal(call.init.redirect, "error");
    assert.equal(call.init.credentials, "omit");
    assert.equal(new Headers(call.init.headers).get("authorization"), call.url.hostname === "app.editorlm.com" ? "Bearer editorlm-token" : null);
  }
  assert.equal(new Headers(chunks[1]!.init.headers).get("content-range"), `bytes 3276800-3276816/${bytes.length}`);
});

test("an uncertain upload never retries or reports project save success", async () => {
  let uploads = 0;
  const client = new OfficeClient(async () => "token", async (input, init) => {
    if (String(input).includes("/api/office/status")) return Response.json({ connected: true, label: "account", connectionId: "e".repeat(32) });
    if (String(input).includes("/api/office/copies")) return Response.json({
      copyId: JSON.parse(String(init?.body)).operation, uploadUrl: "https://sn3302.up.1drv.com/upload",
    });
    uploads++;
    throw Error("secret upload URL network failure");
  });
  await client.status();
  await assert.rejects(client.copy({ bytes: Buffer.alloc(100), source: "a".repeat(64), revision: "d".repeat(64), extension: ".pptx" }), /^Error: office_copy_uncertain$/);
  assert.equal(uploads, 1);
});

test("metadata failures are sanitized and disabled deployment is explicit", async () => {
  const client = new OfficeClient(async () => "token", async () => new Response("secret server diagnostic", { status: 503 }));
  await assert.rejects(client.status(), /^Error: office_unavailable$/);
  const disabled = new OfficeClient(async () => "token", async () => new Response("not found", { status: 404 }));
  await assert.rejects(disabled.status(), /office_not_enabled/);
  const invalid = new OfficeClient(async () => "token", async () => Response.json({ copyId: "../someone-else" }));
  await assert.rejects(invalid.lookup("a".repeat(64)), /office_response_invalid/);
});

test("reopening a OneDrive copy does not upload the workspace file again", async () => {
  const endpoints: string[] = [];
  const client = new OfficeClient(async () => "token", async (input) => {
    endpoints.push(new URL(String(input)).pathname);
    return Response.json(endpoints.length === 1 ? { copyId: "c".repeat(64), revision: "d".repeat(64) } : { webUrl: "https://onedrive.live.com/edit" });
  });
  const existing = await client.lookup("a".repeat(64));
  assert.equal(await client.open(existing!.copyId), "https://onedrive.live.com/edit");
  assert.deepEqual(endpoints, ["/api/office/lookup", "/api/office/open"]);
});
