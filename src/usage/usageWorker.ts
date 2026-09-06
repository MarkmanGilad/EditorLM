import { parentPort, workerData } from "node:worker_threads";
import { collectUsage, type CollectOptions } from "./usageCollector.js";

try { parentPort?.postMessage({ summary: collectUsage(workerData as CollectOptions) }); }
catch { parentPort?.postMessage({ error: "Project usage is unavailable. Your account and source processing are unaffected. Try refreshing later." }); }
