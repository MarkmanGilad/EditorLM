import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as path from "node:path";
import * as vscode from "vscode";

import { EditorLmAccountService } from "../gateway/accountService.js";
import { EditorLmEmbeddingGatewayClient } from "../gateway/embeddingGatewayClient.js";
import { secureSecretMatch } from "./bridgeSecurity.js";

interface BridgeRequest {
  secret?: string;
  projectRoot?: string;
  method?: string;
  params?: Record<string, unknown>;
}

export interface EditorLmBridgeHandle extends vscode.Disposable {
  descriptorPath: string;
}

export async function startEditorLmBridge(
  context: vscode.ExtensionContext,
  accountService: EditorLmAccountService,
): Promise<EditorLmBridgeHandle> {
  await fs.mkdir(context.globalStorageUri.fsPath, { recursive: true });
  const secret = randomBytes(32).toString("hex");
  const pipeName = process.platform === "win32"
    ? `\\\\.\\pipe\\editorlm-${process.pid}-${randomBytes(8).toString("hex")}`
    : path.join(context.globalStorageUri.fsPath, `bridge-${process.pid}.sock`);
  const descriptorPath = path.join(context.globalStorageUri.fsPath, "mcp-bridge.json");
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (data: string) => {
      buffer += data;
      if (buffer.length > 20_000_000) {
        socket.destroy();
        return;
      }
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = "";
      void handleBridgeLine(line, secret, accountService).then(
        (result) => socket.end(`${JSON.stringify({ ok: true, result })}\n`),
        (error) => socket.end(`${JSON.stringify({ ok: false, error: bridgeError(error) })}\n`),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipeName, () => { server.off("error", reject); resolve(); });
  });
  await fs.writeFile(descriptorPath, `${JSON.stringify({
    schemaVersion: 1,
    pipeName,
    secret,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
  }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });

  return {
    descriptorPath,
    dispose: () => {
      server.close();
      void fs.unlink(descriptorPath).catch(() => {});
      if (process.platform !== "win32") void fs.unlink(pipeName).catch(() => {});
    },
  };
}

async function handleBridgeLine(line: string, secret: string, accountService: EditorLmAccountService): Promise<unknown> {
  const request = JSON.parse(line) as BridgeRequest;
  if (!secureSecretMatch(request.secret, secret)) throw codedError("bridge_unauthorized", "EditorLM bridge authentication failed.");
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!workspace || !request.projectRoot || path.resolve(request.projectRoot).toLowerCase() !== path.resolve(workspace).toLowerCase()) {
    throw codedError("workspace_mismatch", "The MCP request does not match the active VS Code workspace.");
  }
  if (request.method === "account_snapshot") return accountService.getAllowanceSnapshot();
  if (request.method === "embed") {
    const params = request.params ?? {};
    const configuration = vscode.workspace.getConfiguration("editorlm");
    const gatewayUrl = configuration.get<string>("supabaseUrl", "").replace(/\/$/, "");
    const publishableKey = configuration.get<string>("supabasePublishableKey", "");
    const client = new EditorLmEmbeddingGatewayClient({ gatewayUrl, publishableKey, sessionProvider: accountService });
    return client.embed({
      requestId: params.requestId,
      model: "text-embedding-3-large",
      chunks: params.chunks,
      ...(params.recoveryOfRequestId ? { recoveryOfRequestId: params.recoveryOfRequestId } : {}),
    });
  }
  throw codedError("unknown_bridge_method", "Unknown EditorLM bridge method.");
}

function codedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function bridgeError(error: unknown): { code: string; message: string } {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "bridge_error";
  return { code, message: error instanceof Error ? error.message : "EditorLM bridge request failed." };
}
