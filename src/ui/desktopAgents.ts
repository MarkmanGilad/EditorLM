import { desktopSession } from "../gateway/desktopSession.js";
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const agents = [
  { name: "Codex", id: "openai.chatgpt", version: "26.51120.50957",
    windows: "0db55dc03979c76aa1cafd3cf0f5d4fb857315e31e68b7350e24b290ec790721", macos: "784eb3762a0485faee4a170bee78dab9cbc34c60b51d9e7240631bc5516d897d" },
  { name: "Claude Code", id: "anthropic.claude-code", version: "2.1.332",
    windows: "9be0f41520019070abce65dec956716b4ed8e6b2f86cfc07b60734a48c45a2a3", macos: "645e165b192893f507215cb9a5bfbd628162f28bbdfcc94e483f2a0c5535e9a5" }
];

async function install(agent: typeof agents[number], platform: "windows" | "macos") {
  if (vscode.extensions.getExtension(agent.id)?.packageJSON.version === agent.version) return;
  const target = platform === "windows" ? "win32-x64" : "darwin-arm64";
  const [namespace, name] = agent.id.split(".");
  const url = `https://open-vsx.org/api/${namespace}/${name}/${target}/${agent.version}/file/${agent.id}-${agent.version}@${target}.vsix`;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "EditorLM · " + agent.name }, async progress => {
    const temp = await mkdtemp(join(tmpdir(), "editorlm-extension-"));
    const file = join(temp, agent.id + ".vsix");
    try {
      progress.report({ message: "מתחבר לחנות ההרחבות…" });
      const response = await fetch(url, { signal: AbortSignal.timeout(20 * 60_000) });
      if (!response.ok || !response.body) throw Error("Extension store unavailable");
      const hash = createHash("sha256"), total = Number(response.headers.get("content-length"));
      let received = 0, last = 0;
      const counter = new Transform({ transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > 1024 ** 3) return callback(Error("Invalid extension size"));
        hash.update(chunk);
        if (received - last >= 1024 ** 2) {
          progress.report({ message: total ? `${Math.floor(received / 1048576)} / ${Math.ceil(total / 1048576)} MB` : `${Math.floor(received / 1048576)} MB`,
            increment: total ? (received - last) / total * 100 : undefined });
          last = received;
        }
        callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), counter, createWriteStream(file, { flags: "wx" }));
      if (hash.digest("hex") !== agent[platform]) throw Error("Extension checksum mismatch");
      progress.report({ message: "מתקין ובודק את ההרחבה…" });
      await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
      if (vscode.extensions.getExtension(agent.id)?.packageJSON.version !== agent.version) throw Error("Extension not available");
    } finally { await rm(temp, { recursive: true, force: true }); }
  });
}

export async function prepareDesktopAgents(): Promise<void> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return;
  const platform = process.platform === "win32" && process.arch === "x64" ? "windows"
    : process.platform === "darwin" && process.arch === "arm64" ? "macos" : undefined;
  if (!platform) return;
  const settings = vscode.workspace.getConfiguration("extensions");
  if (settings.get("autoUpdate") !== false) await settings.update("autoUpdate", false, vscode.ConfigurationTarget.Global);
  let pending = [...agents];
  if (process.env.EDITORLM_AGENT_CATALOG) {
    const rows = JSON.parse(await readFile(process.env.EDITORLM_AGENT_CATALOG, "utf8")) as typeof agents;
    if (!Array.isArray(rows) || rows.length !== agents.length) throw Error("Invalid component agent catalog");
    pending = agents.map(agent => {
      const row = rows.find(value => value.id === agent.id);
      if (!row || !/^\d+\.\d+\.\d+$/.test(row.version) || ![row.windows, row.macos].every(hash => /^[a-f0-9]{64}$/.test(hash)))
        throw Error("Invalid component agent identity");
      return { ...row, name: agent.name };
    });
  }
  while (pending.length) {
    const failed: typeof agents = [];
    for (const agent of pending) {
      try { await install(agent, platform); } catch { failed.push(agent); }
    }
    if (!failed.length) return;
    await desktopSession("agent-failed").catch(() => undefined);
    const retry = "נסה שוב";
    const choice = await vscode.window.showWarningMessage("הכנת " + failed.map(agent => agent.name).join(", ") +
      " לא הושלמה. בדוק את החיבור לחנות ההרחבות. אפשר להמשיך עם סוכן שכבר מוכן.", retry);
    if (choice !== retry) return;
    pending = failed;
  }
}
