import type { AgentInstallation } from "./agentInstallation.js";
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

let current = agents.map(({name}): AgentInstallation => ({name, phase: "queued"}));
export const desktopAgentInstallation = (): AgentInstallation[] => current;
let running: Promise<void> | undefined;
type Report = (rows: AgentInstallation[]) => void;
function update(name: string, state: Omit<AgentInstallation, "name">, report: Report): void {
  current = current.map(row => row.name === name ? {name, ...state} : row);
  report(current);
}

const installed = (agent: typeof agents[number]) => vscode.extensions.getExtension(agent.id)?.packageJSON.version === agent.version;

async function waitForRegistration(agent: typeof agents[number]): Promise<void> {
  if (installed(agent)) return;
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      if (!installed(agent)) return;
      clearTimeout(timeout);
      change.dispose();
      resolve();
    };
    const change = vscode.extensions.onDidChange(finish);
    const timeout = setTimeout(() => {
      change.dispose();
      if (installed(agent)) resolve();
      else reject(new Error("agent_registration"));
    }, 30000);
    finish();
  });
}

async function install(agent: typeof agents[number], platform: "windows" | "macos", report: Report) {
  if (installed(agent)) return;
  update(agent.name, {phase: "connecting"}, report);
  const target = platform === "windows" ? "win32-x64" : "darwin-arm64";
  const [namespace, name] = agent.id.split(".");
  const url = `https://open-vsx.org/api/${namespace}/${name}/${target}/${agent.version}/file/${agent.id}-${agent.version}@${target}.vsix`;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "EditorLM · " + agent.name }, async progress => {
    const temp = await mkdtemp(join(tmpdir(), "editorlm-extension-"));
    const file = join(temp, agent.id + ".vsix");
    try {
      progress.report({ message: "מתחבר לחנות ההרחבות…" });
      const response = await fetch(url, { signal: AbortSignal.timeout(20 * 60_000) });
      if (!response.ok || !response.body) throw Error("agent_store");
      const hash = createHash("sha256"), total = Number(response.headers.get("content-length"));
      let received = 0, last = 0;
      const counter = new Transform({ transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > 1024 ** 3) return callback(Error("Invalid extension size"));
        hash.update(chunk);
        if (received - last >= 4 * 1024 ** 2) {
          update(agent.name, {phase: "downloading", received, total}, report);
          progress.report({ message: total ? `${Math.floor(received / 1048576)} / ${Math.ceil(total / 1048576)} MB` : `${Math.floor(received / 1048576)} MB`,
            increment: total ? (received - last) / total * 100 : undefined });
          last = received;
        }
        callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), counter, createWriteStream(file, { flags: "wx" }));
      if (hash.digest("hex") !== agent[platform]) throw Error("agent_checksum");
      update(agent.name, {phase: "installing"}, report);
      progress.report({ message: "מתקין ובודק את ההרחבה…" });
      await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
      await waitForRegistration(agent);
    } finally {
      // Windows may briefly retain a handle after VSIX extraction.
      await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(() => undefined);
    }
  });
}

export function prepareDesktopAgents(report: Report = () => {}): Promise<void> {
  if (running) return running;
  running = prepare(report).catch(() => {
    for (const row of current) {
      if (row.phase !== "ready") update(row.name, {phase: "failed", reason: "setup"}, report);
    }
  }).finally(() => { running = undefined; });
  return running;
}

async function prepare(report: Report): Promise<void> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return;
  const platform = process.platform === "win32" && process.arch === "x64" ? "windows"
    : process.platform === "darwin" && process.arch === "arm64" ? "macos" : undefined;
  if (!platform) throw Error("Unsupported desktop platform");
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
  for (const agent of pending) update(agent.name, {phase: "queued"}, report);
  for (const agent of pending) {
    try {
      await install(agent, platform, report);
      const extension = vscode.extensions.getExtension(agent.id);
      if (!extension || !installed(agent)) throw Error("agent_registration");
      await extension.activate();
      if (!extension.isActive) throw Error("agent_activation");
      update(agent.name, {phase: "ready"}, report);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const reason = message === "agent_registration" ? "registration" : message === "agent_checksum" ? "checksum"
        : message === "agent_store" || error instanceof TypeError ? "store" : "setup";
      update(agent.name, {phase: "failed", reason}, report);
    }
  }
  if (current.some(row => row.phase === "failed")) await desktopSession("agent-failed").catch(() => undefined);
}
