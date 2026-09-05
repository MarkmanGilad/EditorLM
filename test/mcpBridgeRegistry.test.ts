import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { AccountAllowanceSnapshot } from "../src/embedding/models.js";
import { LocalExtensionBridgeClient } from "../src/mcp/bridgeClient.js";
import { EmbeddingBridgeError } from "../src/embedding/embeddingService.js";

test("MCP bridge registry routes concurrent VS Code windows to their own workspaces", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "editorlm-bridges-"));
  const registry = join(temporary, "registry");
  const workspaceA = join(temporary, "project-a");
  const workspaceB = join(temporary, "project-b");
  await mkdir(registry, { recursive: true });
  const bridgeA = await startFakeBridge(registry, workspaceA, 101, "a");
  const bridgeB = await startFakeBridge(registry, workspaceB, 202, "b");
  try {
    const client = new LocalExtensionBridgeClient(registry);
    assert.equal((await client.accountSnapshot(workspaceA)).allowanceTokens, 101);
    assert.equal((await client.accountSnapshot(workspaceB)).allowanceTokens, 202);

    await bridgeB.dispose();
    assert.equal((await client.accountSnapshot(workspaceA)).allowanceTokens, 101);
  } finally {
    await bridgeA.dispose();
    await bridgeB.dispose();
    await rm(temporary, { recursive: true, force: true });
  }
});

test("MCP bridge registry falls back from a stale window to a live matching window", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "editorlm-bridges-"));
  const registry = join(temporary, "registry");
  const workspace = join(temporary, "project");
  await mkdir(registry, { recursive: true });
  const live = await startFakeBridge(registry, workspace, 303, "live", "2026-08-22T20:00:00.000Z");
  const stalePipe = localPipeName(`stale-${randomBytes(6).toString("hex")}`, temporary);
  await writeDescriptor(registry, "stale", workspace, stalePipe, "stale-secret", "2026-08-22T21:00:00.000Z");
  try {
    const client = new LocalExtensionBridgeClient(registry);
    assert.equal((await client.accountSnapshot(workspace)).allowanceTokens, 303);
  } finally {
    await live.dispose();
    await rm(temporary, { recursive: true, force: true });
  }
});

async function startFakeBridge(
  registry: string,
  workspaceRoot: string,
  allowanceTokens: number,
  id: string,
  createdAt = new Date().toISOString(),
  behavior: "reply" | "close" | "error" = "reply",
  observed?: () => void,
): Promise<{ dispose(): Promise<void> }> {
  const secret = `${id}-secret`;
  const pipeName = localPipeName(`${id}-${randomBytes(6).toString("hex")}`, registry);
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (data: string) => {
      buffer += data;
      if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer.slice(0, buffer.indexOf("\n"))) as { secret?: string };
      if (request.secret !== secret) {
        socket.end(`${JSON.stringify({ ok: false, error: { code: "bridge_unauthorized", message: "Wrong secret" } })}\n`);
        return;
      }
      observed?.();
      if (behavior === "close") { socket.end(); return; }
      if (behavior === "error") { socket.end(`${JSON.stringify({ ok: false, error: { code: "extension_unavailable", message: "Synthetic extension failure." } })}\n`); return; }
      socket.end(`${JSON.stringify({ ok: true, result: allowanceSnapshot(allowanceTokens) })}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipeName, () => { server.off("error", reject); resolve(); });
  });
  const descriptorPath = await writeDescriptor(registry, id, workspaceRoot, pipeName, secret, createdAt);
  return {
    async dispose() {
      await new Promise<void>((resolve) => server.close(() => resolve())).catch(() => {});
      await rm(descriptorPath, { force: true });
      if (process.platform !== "win32") await rm(pipeName, { force: true });
    },
  };
}

test("a lost or rejected reply never repeats managed reads or embedding in another matching window", { timeout: 5000 }, async () => {
  for (const behavior of ["close", "error"] as const) {
    const temporary = await mkdtemp(join(tmpdir(), "editorlm-bridge-reply-"));
    const registry = join(temporary, "registry"), workspace = join(temporary, "project");
    await mkdir(registry);
    let fallbackCalls = 0, firstCalls = 0;
    const fallback = await startFakeBridge(registry, workspace, 1, "fallback", "2026-09-05T00:00:00Z", "reply", () => { fallbackCalls++; });
    const first = await startFakeBridge(registry, workspace, 2, "first", "2026-09-05T01:00:00Z", behavior, () => { firstCalls++; });
    try {
      const client = new LocalExtensionBridgeClient(registry);
      for (const action of [
        () => client.getSkill(workspace, { name: "editorlm-draft", requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff", clientVersion: "1.4.3" }),
        () => client.embed(workspace, { requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff", chunks: ["synthetic"] }),
      ]) await assert.rejects(action(), error => error instanceof EmbeddingBridgeError && error.code === "extension_unavailable");
      assert.equal(firstCalls, 2);
      assert.equal(fallbackCalls, 0);
    } finally {
      await first.dispose(); await fallback.dispose();
      await rm(temporary, { recursive: true, force: true });
    }
  }
});

async function writeDescriptor(registry: string, id: string, workspaceRoot: string, pipeName: string, secret: string, createdAt: string): Promise<string> {
  const descriptorPath = join(registry, `bridge-${id}.json`);
  await writeFile(descriptorPath, JSON.stringify({
    schemaVersion: 2,
    bridgeId: id,
    workspaceRoot,
    pipeName,
    secret,
    createdAt,
    expiresAt: "2099-01-01T00:00:00.000Z",
  }), "utf8");
  return descriptorPath;
}

function localPipeName(id: string, directory: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\editorlm-test-${id}` : join(directory, `${id}.sock`);
}

function allowanceSnapshot(allowanceTokens: number): AccountAllowanceSnapshot {
  return {
    schemaVersion: 1,
    fetchedAt: "2026-08-22T00:00:00.000Z",
    expiresAt: "2026-08-23T00:00:00.000Z",
    accountStatus: "active",
    allowanceTokens,
    usedTokens: 0,
    reservedTokens: 0,
    model: "text-embedding-3-large",
    pricingVersion: "test",
  };
}
