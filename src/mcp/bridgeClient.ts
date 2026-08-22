import * as fs from "node:fs/promises";
import * as net from "node:net";

import { EmbeddingBridgeError, type EmbeddingBridge } from "../embedding/embeddingService.js";
import type { AccountAllowanceSnapshot } from "../embedding/models.js";

interface BridgeDescriptor {
  schemaVersion: 1;
  pipeName: string;
  secret: string;
  expiresAt: string;
}

interface BridgeResponse {
  ok?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
}

export class LocalExtensionBridgeClient implements EmbeddingBridge {
  constructor(private readonly descriptorPath: string) {}

  async accountSnapshot(projectRoot: string): Promise<AccountAllowanceSnapshot> {
    return this.request(projectRoot, "account_snapshot", {}) as Promise<AccountAllowanceSnapshot>;
  }

  async embed(projectRoot: string, request: { requestId: string; chunks: string[]; recoveryOfRequestId?: string }): Promise<{ embeddings: number[][]; usage: { totalTokens: number } }> {
    return this.request(projectRoot, "embed", request) as Promise<{ embeddings: number[][]; usage: { totalTokens: number } }>;
  }

  private async request(projectRoot: string, method: string, params: unknown): Promise<unknown> {
    const descriptor = await this.readDescriptor();
    const payload = JSON.stringify({ secret: descriptor.secret, projectRoot, method, params });
    const response = await new Promise<BridgeResponse>((resolve, reject) => {
      const socket = net.createConnection(descriptor.pipeName);
      let buffer = "";
      const timer = setTimeout(() => socket.destroy(new Error("EditorLM extension bridge timed out.")), 30_000);
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write(`${payload}\n`));
      socket.on("data", (data: string) => {
        buffer += data;
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        clearTimeout(timer);
        socket.end();
        try { resolve(JSON.parse(buffer.slice(0, end)) as BridgeResponse); } catch { reject(new Error("EditorLM extension bridge returned invalid JSON.")); }
      });
      socket.on("error", (error) => { clearTimeout(timer); reject(error); });
    }).catch((error) => {
      throw new EmbeddingBridgeError("extension_unavailable", error instanceof Error ? error.message : "EditorLM extension bridge is unavailable.");
    });
    if (!response.ok) {
      throw new EmbeddingBridgeError(response.error?.code ?? "bridge_error", response.error?.message ?? "EditorLM extension bridge rejected the request.");
    }
    return response.result;
  }

  private async readDescriptor(): Promise<BridgeDescriptor> {
    try {
      const descriptor = JSON.parse(await fs.readFile(this.descriptorPath, "utf8")) as BridgeDescriptor;
      if (descriptor.schemaVersion !== 1 || !descriptor.pipeName || !descriptor.secret || Date.parse(descriptor.expiresAt) <= Date.now()) {
        throw new Error("Bridge descriptor is missing or expired.");
      }
      return descriptor;
    } catch (error) {
      throw new EmbeddingBridgeError("extension_unavailable", error instanceof Error ? error.message : "EditorLM extension bridge is unavailable.");
    }
  }
}
