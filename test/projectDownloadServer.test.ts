import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { createProjectDownloadServer } from "../src/project/transfer/downloadServer.js";

test("download streams only its generated archive, supports retry and cleans up on disposal", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-download-test-"));
  const file = path.join(folder, "project.zip"), bytes = Buffer.from("PK fixture ".repeat(100_000));
  await fs.writeFile(file, bytes);
  let cleaned = false;
  const server = await createProjectDownloadServer(file, "תיק מסמכים.zip", { onDispose: async () => { cleaned = true; await fs.rm(file); } });
  try {
    const origin = new URL(server.url).origin;
    for (const invalid of [origin + "/", origin + "/project.zip", server.url + "?file=/etc/passwd"])
      assert.equal((await fetch(invalid)).status, 404);
    assert.equal((await fetch(server.url, { method: "POST" })).status, 404);
    const head = await fetch(server.url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(bytes.length));
    assert.match(head.headers.get("content-disposition")!, /attachment;.*filename\*=UTF-8''%/);
    assert.equal(head.headers.get("cache-control"), "no-store");
    for (let retry = 0; retry < 2; retry++) {
      const response = await fetch(server.url);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    }
    assert.equal(cleaned, false, "archive remains available for browser retries until expiry");
    await server.dispose(); await server.dispose();
    assert.equal(cleaned, true);
    await assert.rejects(fs.stat(file));
    await assert.rejects(fetch(server.url));
  } finally { await server.dispose(); await fs.rm(folder, { recursive: true, force: true }); }
});

test("download expiry closes the endpoint and removes the temporary archive", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "editorlm-download-test-"));
  const file = path.join(folder, "project.zip");
  await fs.writeFile(file, "PK fixture");
  let finish!: () => void;
  const cleaned = new Promise<void>(resolve => { finish = resolve; });
  const server = await createProjectDownloadServer(file, "case.zip", { lifetimeMs: 30, onDispose: async () => { await fs.rm(file); finish(); } });
  try {
    await cleaned;
    await assert.rejects(fs.stat(file));
    await assert.rejects(fetch(server.url));
  } finally { await server.dispose(); await fs.rm(folder, { recursive: true, force: true }); }
});
