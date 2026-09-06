import { createHash } from "node:crypto";
import * as path from "node:path";

export type UsageAgent = "Codex" | "Claude" | "Embedding";
/** Disjoint buckets: input excludes both cache buckets; reasoning is already in output. */
export interface TokenCounts { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; total: number | null }
export interface UsageRecord extends TokenCounts { id: string; agent: UsageAgent; model: string; timestamp: string }
export interface UsageRow extends TokenCounts { agent: UsageAgent; model: string; day?: string; records: number }
export interface UsageSummary {
  project: string; projectId?: string; updatedAt: string; timeZone: string; first?: string; last?: string;
  totals: UsageRow[]; agentTotals: UsageRow[]; daily: UsageRow[]; warnings: string[];
}
export interface UsageWindow { from: string; until?: string }
export interface ParserState { scope?: boolean; windows?: UsageWindow[]; model?: string; previous?: number[]; session?: string; turn?: string; skippingLine?: boolean; hasProjectUsage?: boolean }
export const hash = (value: string): string => createHash("sha256").update(value).digest("hex");
const count = (v: unknown): number | null => Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : null;
const modelName = (v: unknown): string => typeof v === "string" && /^[a-zA-Z0-9._:/-]{1,120}$/.test(v) ? v : "unknown";
export function inProject(cwd: unknown, root: string): boolean {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return false;
  const relative = path.relative(root, cwd);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/** Never return or persist message/tool/source content. Unknown formats are not inferred. */
export function parseUsage(value: any, agent: UsageAgent, root: string, state: ParserState,
  warn: (message: string) => void, resolveWindows?: (cwd: unknown) => UsageWindow[]): UsageRecord | undefined {
  if (!value || typeof value !== "object") return;
  if (agent === "Embedding") {
    if (value.type !== "embedding-query-usage" || !/^[a-f0-9]{64}$/.test(value.request) || !validTime(value.timestamp)) {
      warn("Embedding: malformed query usage records were skipped."); return;
    }
    const tokens = count(value.tokens);
    if (tokens === null) warn("Embedding: some semantic queries have no measured token count.");
    return { id: hash(`embedding-query:${value.request}`), agent, model: modelName(value.model), timestamp: value.timestamp,
      input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, total: tokens };
  }
  if (agent === "Codex") {
    const p = value.payload;
    if (value.type === "session_meta" && p) {
      state.windows = resolveWindows?.(p.cwd);
      state.scope = state.windows ? state.windows.length > 0 : inProject(p.cwd, root);
      state.session = typeof p.id === "string" ? hash(p.id) : undefined;
    }
    if (value.type === "turn_context" && p) {
      if (typeof p.cwd === "string") {
        state.windows = resolveWindows?.(p.cwd);
        state.scope = state.windows ? state.windows.length > 0 : inProject(p.cwd, root);
      }
      state.model = modelName(p.model);
      state.turn = typeof p.turn_id === "string" ? hash(p.turn_id) : undefined;
    }
    if (value.type !== "event_msg" || p?.type !== "token_count" || !p.info?.total_token_usage) return;
    const u = p.info.total_token_usage;
    const current = [u.input_tokens, u.cached_input_tokens, u.output_tokens, u.total_tokens].map(count);
    if (current.some(n => n === null)) { if (state.scope) warn("Codex: unsupported token counters were skipped."); return; }
    const counters = current as number[];
    const previous = state.previous;
    state.previous = counters;
    if (previous && counters.every((n, i) => n === previous[i])) return;
    let delta = counters.map((n, i) => n - (previous?.[i] ?? 0));
    const last = p.info.last_token_usage;
    const lastCounts = last ? [last.input_tokens, last.cached_input_tokens, last.output_tokens, last.total_tokens].map(count) : [];
    if (!previous && lastCounts.length !== 4) { if (state.scope) warn("Codex: an initial counter without identifiable new usage was skipped."); return; }
    // A first snapshot can contain inherited/forked history; only count its reported last request.
    if ((!previous && lastCounts.length === 4 && lastCounts.some((n, i) => n !== delta[i])) || delta.some(n => n < 0)) {
      if (state.scope) warn("Codex: inherited history or reset counters; only identifiable new usage is included.");
      if (lastCounts.length !== 4 || lastCounts.some(n => n === null)) return;
      delta = lastCounts as number[];
    } else if (previous && lastCounts.length === 4 && lastCounts.some((n, i) => n !== delta[i])) {
      if (state.scope) warn("Codex: a counter gap cannot be assigned reliably to a day/model and was skipped.");
      return;
    }
    if (!state.scope) return;
    if (resolveWindows && !withinWindow(value.timestamp, state.windows)) { warn("Codex: ambiguous pre-identity or unobserved-location history was skipped."); return; }
    if (delta[1] > delta[0] || delta[0] + delta[2] !== delta[3]) { warn("Codex: inconsistent counters were skipped."); return; }
    if (!validTime(value.timestamp)) { warn("Codex: usage without a valid date was skipped."); return; }
    if (!state.session && !state.turn) { warn("Codex: usage without a session identifier was skipped."); return; }
    if (!state.model || state.model === "unknown") warn("Codex: some usage records do not identify the model.");
    // Copied turns retain their ID, while simultaneous independent sessions remain distinct.
    return { id: hash(`codex:${state.turn ?? state.session}:${value.timestamp}:${counters.join(":")}`), agent, model: state.model ?? "unknown",
      timestamp: value.timestamp, input: delta[0] - delta[1], cacheRead: delta[1], cacheWrite: null,
      output: delta[2], total: delta[3] };
  }
  if (value.type !== "assistant" || !value.message?.usage) return;
  const windows = resolveWindows?.(value.cwd);
  if (windows ? !windows.length : !inProject(value.cwd, root)) return;
  if (resolveWindows && !withinWindow(value.timestamp, windows)) { warn("Claude: ambiguous pre-identity or unobserved-location history was skipped."); return; }
  const m = value.message, u = m.usage;
  if (typeof m.id !== "string" || !validTime(value.timestamp)) { warn("Claude: usage without an ID or date was skipped."); return; }
  const input = count(u.input_tokens), output = count(u.output_tokens), cacheRead = count(u.cache_read_input_tokens), cacheWrite = count(u.cache_creation_input_tokens);
  if ([input, output, cacheRead, cacheWrite].some(n => n === null)) warn("Claude: some token categories are unavailable.");
  return { id: hash(`claude:${m.id}`), agent, model: modelName(m.model), timestamp: value.timestamp,
    input, output, cacheRead, cacheWrite,
    total: [input, output, cacheRead, cacheWrite].some(n => n === null) ? null : count(input! + output! + cacheRead! + cacheWrite!) };
}
function withinWindow(timestamp: unknown, windows: UsageWindow[] | undefined): boolean {
  if (!validTime(timestamp)) return false;
  const time = Date.parse(timestamp);
  return (windows ?? []).some(w => time >= Date.parse(w.from) && (!w.until || time <= Date.parse(w.until)));
}
export function validTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
}
export function summarize(records: UsageRecord[], project: string, timeZone: string, warnings: string[], updatedAt: string): UsageSummary {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const daily = new Map<string, UsageRow>(), totals = new Map<string, UsageRow>(), agents = new Map<string, UsageRow>();
  const fields = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
  let first: string | undefined, last: string | undefined;
  for (const event of records) {
    first = !first || event.timestamp < first ? event.timestamp : first;
    last = !last || event.timestamp > last ? event.timestamp : last;
    const day = format.format(new Date(event.timestamp));
    for (const [map, key, date] of [[daily, `${day}:${event.agent}:${event.model}`, day], [totals, `${event.agent}:${event.model}`, undefined], [agents, event.agent, undefined]] as const) {
      let row = map.get(key);
      if (!row) { row = { agent: event.agent, model: event.model, day: date, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, records: 0 }; map.set(key, row); }
      row.records++;
      for (const field of fields) row[field] = row[field] === null || event[field] === null ? null : count(row[field]! + event[field]!);
    }
  }
  return { project, updatedAt, timeZone, first, last, warnings,
    agentTotals: [...agents.values()].map(row => ({ ...row, model: "" })).sort((a, b) => a.agent.localeCompare(b.agent)),
    totals: [...totals.values()].sort((a, b) => a.agent.localeCompare(b.agent) || a.model.localeCompare(b.model)),
    daily: [...daily.values()].sort((a, b) => b.day!.localeCompare(a.day!) || a.agent.localeCompare(b.agent) || a.model.localeCompare(b.model)) };
}
