import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as net from "node:net";
import test from "node:test";
import { createBridgeEndpoint, unixBridgeSocketPath } from "../src/integrations/bridgeEndpoint.js";

test("Mac socket paths remain within the native byte limit even with long user storage paths", () => {
  const original = "/Users/gilad/Library/Application Support/Code/User/globalStorage/editorlm.editorlm/bridge-54647-82255df1b807c072.sock";
  assert.ok(Buffer.byteLength(original) > 103);
  assert.ok(Buffer.byteLength(unixBridgeSocketPath("/private/tmp/editorlm-bridge-ABCDEF")) <= 103);
  assert.throws(() => unixBridgeSocketPath("/tmp/" + "x".repeat(100)), /socket_path_too_long/);
  assert.throws(() => unixBridgeSocketPath("/tmp/" + "א".repeat(50)), /socket_path_too_long/);
});

test("Windows retains its named pipe endpoint", async () => {
  const endpoint = await createBridgeEndpoint("123-abc", "win32");
  assert.equal(endpoint.pipeName, String.raw`\\.\pipe\editorlm-123-abc`);
  await endpoint.cleanup();
});

test("Unix bridge directories are private, unique and cleaned after an actual connection", { skip: process.platform === "win32" }, async () => {
  const first = await createBridgeEndpoint("one", "darwin");
  const second = await createBridgeEndpoint("two", "darwin");
  const server = net.createServer(socket => socket.end("connected"));
  try {
    assert.notEqual(first.pipeName, second.pipeName);
    assert.equal((await fs.stat(path.dirname(first.pipeName))).mode & 0o777, 0o700);
    assert.ok(Buffer.byteLength(first.pipeName) <= 103);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(first.pipeName, resolve); });
    const response = await new Promise<string>((resolve, reject) => {
      let data = "";
      const socket = net.createConnection(first.pipeName);
      socket.on("data", value => data += value.toString());
      socket.once("error", reject);
      socket.once("end", () => resolve(data));
    });
    assert.equal(response, "connected");
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await first.cleanup();
    await second.cleanup();
  }
  await assert.rejects(fs.stat(path.dirname(first.pipeName)), { code: "ENOENT" });
});
