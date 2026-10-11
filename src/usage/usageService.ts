import { projectMigrationReady } from "../project/projectMigrationGate.js";
import { Worker } from "node:worker_threads";
import * as path from "node:path";
import * as fs from "node:fs";
import { homedir } from "node:os";
import type * as vscode from "vscode";
import type { UsageSummary } from "./usageRecords.js";
import { accountStorageData } from "../ui/accountStorage.js";

type Result = { summary?: UsageSummary; error?: string };
const running = new Map<string, Promise<Result>>();
const workers = new Set<Worker>();
const cached = new Map<string, { at: number; result: Result }>();
const unavailable = { error: "Project usage is unavailable. Your account and source processing are unaffected. Try refreshing later." };

/** Only these new observation files are excluded from the existing source/UI watcher. */
export function isUsageStoragePath(relativePath: string): boolean {
  return /^\.editorlm\/(?:usage\.sqlite(?:-wal|-shm|-journal)?|query-usage\.jsonl|project-identity\.json)$/.test(relativePath.replace(/\\/g, "/"));
}

/** Invalidate path-keyed UI caching when a project is recreated in the same folder. */
export function usageCacheKey(root: string): string {
  const generation = projectDirectoryKey(root);
  try {
    const identity = fs.lstatSync(path.join(root, ".editorlm", "project-identity.json"));
    return `${generation}:${identity.ino}:${identity.birthtimeMs}:${identity.mtimeMs}`;
  } catch { return `${generation}:unidentified`; }
}
function projectDirectoryKey(root: string): string {
  const resolved = path.resolve(root);
  try {
    const stat = fs.lstatSync(path.join(resolved, ".editorlm"));
    return `${resolved}:${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
  } catch { return `${resolved}:unavailable`; }
}

/** Independent worker, shared by background and account-page refreshes; no account/network dependency. */
export function refreshProjectUsage(root: string): Promise<Result> {
  const key = usageCacheKey(root);
  const generation = projectDirectoryKey(root);
  // First collection creates the identity file; that must not launch a second worker.
  const pending = running.get(generation);
  if (pending) return pending;
  const previous = cached.get(key);
  if (previous && Date.now() - previous.at < 15_000) return Promise.resolve(previous.result);
  const promise = projectMigrationReady(root).then(ready => {
    if (!ready) return unavailable;
    return new Promise<Result>(resolve => {
    let worker: Worker;
    try {
      const codex = process.env.CODEX_HOME || path.join(homedir(), ".codex");
      const claude = process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude");
      worker = new Worker(path.join(__dirname, "usageWorker.js"), { workerData: {
        projectRoot: path.resolve(root), codexRoots: [path.join(codex, "sessions"), path.join(codex, "archived_sessions")],
        claudeRoots: [path.join(claude, "projects")], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }, resourceLimits: { maxOldGenerationSizeMb: 192 } });
    } catch { resolve(unavailable); return; }
    workers.add(worker);
    let settled = false;
    const finish = (result: Result) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); workers.delete(worker); resolve(result);
    };
    const timeout = setTimeout(() => { finish(unavailable); void worker.terminate(); }, 45_000);
    timeout.unref();
    worker.once("message", (result: Result) => finish(result));
    worker.once("error", () => finish(unavailable));
    worker.once("exit", () => finish(unavailable));
    });
  }).then(result => {
    if (generation !== projectDirectoryKey(root)) return unavailable;
    cached.set(key, { at: Date.now(), result }); return result;
  }).finally(() => running.delete(generation));
  running.set(generation, promise);
  return promise;
}

export function startUsageBackground(getRoot: () => string | undefined): { dispose(): void } {
  const tick = () => { const root = getRoot(); if (root) void refreshProjectUsage(root); };
  const first = setTimeout(tick, 15_000), interval = setInterval(tick, 120_000);
  first.unref(); interval.unref();
  return { dispose() { clearTimeout(first); clearInterval(interval); for (const worker of workers) void worker.terminate(); workers.clear(); cached.clear(); } };
}

/** Uses its own message handler/busy flag. Account actions never wait for usage scanning. */
export function attachAccountUsage(page: vscode.WebviewPanel, getRoot: () => string | undefined): { dispose(): void } {
  let disposed = false, busy = false, ready = false;
  let storageReady = false;
  const updateStorage = () => {
    if (!disposed && storageReady) void page.webview.postMessage({ type: "cloud-storage", storage: accountStorageData() });
  };
  const update = async () => {
    if (disposed || busy || !ready) return;
    busy = true;
    const root = getRoot();
    const result = root ? await refreshProjectUsage(root) : { error: "Open one trusted, initialized EditorLM project to view its usage." };
    if (!disposed && root === getRoot()) void page.webview.postMessage({ type: "project-usage", ...result });
    busy = false;
  };
  const listener = page.webview.onDidReceiveMessage(message => {
    if (message?.command === "storage-ready" || message?.command === "refresh-storage") { storageReady = true; updateStorage(); }
    if (message?.command === "usage-ready" || message?.command === "refresh-usage") { ready = true; void update(); }
  });
  const timer = setInterval(() => { if (page.visible) { updateStorage(); void update(); } }, 120_000);
  timer.unref();
  return { dispose() { disposed = true; listener.dispose(); clearInterval(timer); } };
}
