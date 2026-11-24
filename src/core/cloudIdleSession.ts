/** Native editor evidence only. The root guard must also verify every other
 * session, process and native agent before disconnecting or stopping compute. */
export type IdleWorkState = "idle" | "busy" | "unknown";
export type IdleAgentProvider = "claude" | "codex";
export type IdleAgentProcess = ({ provider: "claude"; version: "2.1.294" | "2.1.331" }
  | { provider: "codex"; version: "26.1002.51308" | "26.1117.41037" }) & { pid: number; start: string };
export interface IdlePolicy { revision: number; warningMs: number; disconnectMs: number }
export interface IdleEnvironment {
  now(): number;
  /** Protected local funding metadata, never a caller-supplied balance. */
  funding?(): { state: string };
  /** Root-owned consent for this exact owner request and VM incarnation. */
  ownerStop?(requestId: string): boolean;
  background(): Promise<IdleWorkState>;
  agents?(holdId?: string): Promise<{ state: IdleWorkState; processes: IdleAgentProcess[]; fenceProviders: IdleAgentProvider[] }>;
  dirty(): boolean;
  save(): Promise<boolean>;
  acquireInput(holdId: string): Promise<number>;
  releaseInput(holdId: string): Promise<void>;
  disconnect(holdId: string): Promise<boolean>;
  warn(remainingMs: number, continueWorking: () => void): void;
  warnUsage?(idleMinutes: number, continueWorking: () => void): void;
}
type Request = { challenge: string; policy: IdlePolicy; holdId?: string; reason?: "funding" | "owner"; ownerRequest?: string };
const holdMs = 15_000; // Technical handshake lifetime, not the commercial idle policy.

function invalid(): never { throw new Error("cloud_idle_request_invalid"); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function request(value: unknown, held: boolean): Request {
  const v = object(value), p = object(v.policy);
  const fields = ["challenge", "policy", ...(held ? ["holdId"] : []),
    ...(v.reason === "funding" ? ["reason"] : v.reason === "owner" ? ["reason", "ownerRequest"] : [])];
  if (Object.keys(v).sort().join() !== fields.sort().join()
    || v.reason === "owner" && (typeof v.ownerRequest !== "string" || !/^[a-f0-9]{64}$/.test(v.ownerRequest))
    || typeof v.challenge !== "string" || !/^[a-f0-9]{64}$/.test(v.challenge)
    || held && (typeof v.holdId !== "string" || !/^[a-f0-9]{64}$/.test(v.holdId))
    || Object.keys(p).sort().join() !== "disconnectMs,revision,warningMs"
    || ![p.revision, p.warningMs, p.disconnectMs].every(n => Number.isSafeInteger(n) && Number(n) > 0)
    || Number(p.disconnectMs) <= Number(p.warningMs)) invalid();
  return { challenge: v.challenge, policy: { revision: Number(p.revision), warningMs: Number(p.warningMs), disconnectMs: Number(p.disconnectMs) },
    ...(held ? { holdId: v.holdId as string } : {}), ...(v.reason === "funding" ? { reason: "funding" as const }
      : v.reason === "owner" ? { reason: "owner" as const, ownerRequest: v.ownerRequest as string } : {}) };
}

export class CloudIdleSession {
  private lastTime: number;
  private lastActivity: number;
  private sequence = 0;
  private work = 0;
  private saving = false;
  private disposed = false;
  private warned?: { sequence: number; policy: string };
  private observedPolicy?: string;
  private usageWarned?: { episode: string; revision: number; bucket: number; sequence: number };
  private hold?: { id: string; sequence: number; expires: number; policy: string; saved: boolean };
  constructor(readonly deploymentId: string, private readonly env: IdleEnvironment) {
    this.lastTime = this.lastActivity = env.now();
    if (!deploymentId || !Number.isFinite(this.lastTime) || this.lastTime < 0) invalid();
  }
  private now(): number {
    const now = this.env.now();
    if (!Number.isFinite(now) || now < this.lastTime) throw new Error("cloud_idle_clock_invalid");
    this.lastTime = now;
    if (this.hold && now >= this.hold.expires) this.activityAt(now);
    return now;
  }
  private activityAt(now: number): void {
    const held = this.hold;
    this.lastActivity = now; this.sequence++; this.warned = undefined; this.hold = undefined;
    this.usageWarned = undefined;
    if (held) void this.env.releaseInput(held.id).catch(() => { /* Native leases expire independently. */ });
  }
  activity(): void { this.activityAt(this.now()); }
  /** Existing bridge work is fenced only during the short save handshake. */
  beginWork(): () => void {
    this.now();
    if (this.disposed || this.hold) throw new Error("cloud_idle_preparing");
    this.activity(); this.work++;
    let finished = false;
    return () => { if (!finished) { finished = true; this.work--; this.activity(); } };
  }
  dispose(): void { this.disposed = true; this.activity(); }
  private async inspect() {
    this.now();
    const sequence = this.sequence;
    let background: IdleWorkState = "unknown";
    try {
      const observed = await this.env.background();
      if (["idle", "busy", "unknown"].includes(observed)) background = observed;
    } catch { /* Failed metadata reads cannot authorize a stop. */ }
    const now = this.now();
    if (this.disposed) background = "unknown";
    if (background !== "unknown" && (this.work || this.saving || sequence !== this.sequence)) background = "busy";
    if (background !== "idle") this.activityAt(now);
    return { now, background, idleForMs: Math.floor(now - this.lastActivity), sequence: this.sequence };
  }
  async dispatch(method: string, params: unknown): Promise<Record<string, unknown>> {
    if (method === "cloud_idle_usage_warning") return this.usageWarning(params);
    if (!["cloud_idle_status", "cloud_idle_warn", "cloud_idle_prepare", "cloud_idle_cancel", "cloud_idle_disconnect", "cloud_idle_agents"].includes(method)) invalid();
    const r = request(params, ["cloud_idle_prepare", "cloud_idle_cancel", "cloud_idle_disconnect"].includes(method)
      || method === "cloud_idle_agents" && object(params).holdId !== undefined);
    const draining = r.reason === "funding";
    const ownerStop = r.reason === "owner", immediate = draining || ownerStop;
    const reason = draining ? { reason: "funding" } : ownerStop ? { reason: "owner", ownerRequest: r.ownerRequest } : {};
    const policy = JSON.stringify(immediate ? { policy: r.policy, ...reason } : r.policy);
    if (!immediate) {
      // Administrator changes apply forward. Old inactivity cannot shorten
      // the warning window of a newly observed policy.
      if (this.observedPolicy !== undefined && this.observedPolicy !== policy) this.activity();
      this.observedPolicy = policy;
    }
    const immediateAllowed = () => {
      try { return ownerStop ? this.env.ownerStop?.(r.ownerRequest!) === true : this.env.funding?.().state === "draining"; }
      catch { return false; }
    };
    if (immediate && !immediateAllowed()) {
      if (this.hold?.policy === policy) this.activity();
      throw new Error(ownerStop ? "cloud_owner_stop_unavailable" : "cloud_funding_drain_unavailable");
    }
    if (method === "cloud_idle_cancel" && this.hold?.id === r.holdId) this.activity();
    const state = await this.inspect();
    const result = () => {
      if (immediate && !immediateAllowed()) {
        if (this.hold?.policy === policy) this.activity();
        state.background = "unknown";
      }
      const now = this.now(); // Expire first, before reading any receipt fields.
      return { schemaVersion: 1, scope: "editor", deploymentId: this.deploymentId,
      challenge: r.challenge, policy: r.policy, ...reason,
      sequence: this.sequence, idleForMs: Math.floor(now - this.lastActivity),
      background: state.background, dirty: this.env.dirty(), warningShown: this.warned?.sequence === this.sequence && this.warned?.policy === policy,
      prepared: this.hold?.saved === true && this.hold.sequence === this.sequence && this.hold.policy === policy
        && (!r.holdId || this.hold.id === r.holdId),
      holdId: this.hold?.id ?? null, holdRemainingMs: this.hold ? Math.max(0, Math.floor(this.hold.expires - now)) : 0 };
    };
    if (method === "cloud_idle_agents") {
      const before = result();
      let agents: { state: IdleWorkState; processes: IdleAgentProcess[]; fenceProviders: IdleAgentProvider[] } = { state: "unknown", processes: [], fenceProviders: [] };
      if (state.background === "idle" && (!r.holdId || before.prepared)) {
        try { agents = await this.env.agents?.(r.holdId) ?? agents; }
        catch { /* An unavailable native adapter cannot attribute a process. */ }
      }
      const after = result(), seen = new Set<number>();
      const valid = agents?.state === "idle" && Array.isArray(agents.fenceProviders) && agents.fenceProviders.length <= 2
        && agents.fenceProviders.every(provider => provider === "claude" || provider === "codex")
        && new Set(agents.fenceProviders).size === agents.fenceProviders.length
        && (!!r.holdId || agents.fenceProviders.length === 0)
        && Array.isArray(agents.processes) && agents.processes.length <= 64
        && agents.processes.every(p => p && Object.keys(p).sort().join() === "pid,provider,start,version"
          && (p.provider === "claude" && ["2.1.294", "2.1.331"].includes(p.version)
            || p.provider === "codex" && ["26.1002.51308", "26.1117.41037"].includes(p.version))
          && (!r.holdId || agents.fenceProviders.includes(p.provider)) && Number.isSafeInteger(p.pid) && p.pid > 1 && p.pid <= 2147483647
          && typeof p.start === "string" && /^[0-9]{1,32}$/.test(p.start) && !seen.has(p.pid) && !!seen.add(p.pid))
        && state.background === "idle" && before.sequence === after.sequence && !this.disposed
        && (!r.holdId || after.prepared);
      return { schemaVersion: 2, scope: "editor-agents", deploymentId: this.deploymentId,
        challenge: r.challenge, policy: r.policy, ...reason, sequence: after.sequence,
        state: valid ? "idle" : "unknown", processes: valid ? agents.processes : [],
        fenceProviders: valid && r.holdId ? agents.fenceProviders : [],
        holdId: r.holdId && valid ? r.holdId : null,
        holdRemainingMs: r.holdId && valid ? after.holdRemainingMs : 0 };
    }
    if (method === "cloud_idle_disconnect") {
      const ready = result(), held = this.hold;
      let requested = false;
      if (state.background === "idle" && ready.prepared && !ready.dirty && held) {
        try { requested = await this.env.disconnect(held.id) === true; }
        catch { /* A lost reply is not evidence that a connection closed. */ }
      }
      if (immediate && !immediateAllowed()) requested = false;
      if (!requested && held?.id === r.holdId && this.hold === held) this.activity();
      // This acknowledges a navigation request only. The root guard must
      // independently observe closed connections and quiescent processes.
      return { schemaVersion: 1, scope: "editor-disconnect", deploymentId: this.deploymentId,
        challenge: r.challenge, policy: r.policy, ...reason, holdId: r.holdId, requested };
    }
    result(); // Recheck authority after the asynchronous background inspection.
    if (state.background !== "idle") return result();
    const warned = this.warned?.sequence === state.sequence && this.warned.policy === policy;
    if (!immediate && method === "cloud_idle_warn" && state.idleForMs >= r.policy.warningMs && !warned) {
      // A guard which missed the whole warning window cannot give zero notice
      // and disconnect immediately. Start a new observable idle interval.
      if (state.idleForMs >= r.policy.disconnectMs) { this.activity(); return result(); }
      // Showing the warning is not activity and does not start another timer.
      const sequence = this.sequence;
      this.env.warn(Math.max(0, r.policy.disconnectMs - state.idleForMs), () => this.activity());
      if (sequence === this.sequence) this.warned = { sequence, policy };
    }
    if (method !== "cloud_idle_prepare" || !immediate && (state.idleForMs < r.policy.disconnectMs || !warned)) return result();
    if (this.hold) return result();
    const hold = { id: r.holdId!, sequence: this.sequence, expires: state.now + holdMs, policy, saved: false };
    this.hold = hold; this.saving = true;
    let saved = false;
    try {
      const remaining = await this.env.acquireInput(hold.id);
      const now = this.now();
      if (this.hold === hold && this.sequence === hold.sequence
        && (!immediate || immediateAllowed())
        && Number.isSafeInteger(remaining) && remaining > 0 && remaining <= holdMs) {
        hold.expires = Math.min(hold.expires, now + remaining);
        saved = await this.env.save() === true;
      }
    }
    catch { /* Saving failure preserves the editor and unsaved documents. */ }
    finally { this.saving = false; }
    this.now();
    if (!saved || this.hold !== hold || this.sequence !== hold.sequence || this.env.dirty()) {
      if (this.hold === hold) this.activity();
      // Cancellation may precede a delayed acquire reply. Release again after
      // it settles, even if another observation already cleared our hold.
      await this.env.releaseInput(hold.id).catch(() => {});
      return result();
    }
    // Recheck queued work after save providers/formatters have completed.
    const after = await this.inspect();
    state.background = after.background;
    if (after.background === "idle" && this.hold === hold && !this.env.dirty()) hold.saved = true;
    else if (this.hold === hold) this.activity();
    return result();
  }

  private async usageWarning(params: unknown): Promise<Record<string, unknown>> {
    const value = object(params), usage = object(value.usage);
    if (Object.keys(value).sort().join() !== "challenge,policy,usage"
      || Object.keys(usage).sort().join() !== "bucket,episode,idleForMs,intervalMs,revision"
      || typeof usage.episode !== "string" || !/^[a-f0-9]{64}$/.test(usage.episode)
      || ![usage.bucket, usage.idleForMs, usage.intervalMs, usage.revision].every(n => Number.isSafeInteger(n) && Number(n) > 0)
      || Number(usage.revision) > 2147483647
      || Math.floor(Number(usage.idleForMs) / Number(usage.intervalMs)) !== usage.bucket) invalid();
    const r = request({ challenge: value.challenge, policy: value.policy }, false);
    const state = await this.inspect();
    let accepted = false;
    if (!this.disposed && state.background === "idle" && !this.hold && this.env.warnUsage
      && this.observedPolicy === JSON.stringify(r.policy) && state.idleForMs >= Number(usage.idleForMs)) {
      const prior = this.usageWarned;
      if (prior && prior.sequence === state.sequence && prior.episode === usage.episode
        && prior.revision === usage.revision && prior.bucket >= Number(usage.bucket)) accepted = true;
      else {
        this.env.warnUsage(Math.floor(Number(usage.idleForMs) / 60000), () => this.activity());
        if (this.sequence === state.sequence && !this.disposed) {
          this.usageWarned = { episode: usage.episode as string, revision: Number(usage.revision),
            bucket: Number(usage.bucket), sequence: state.sequence };
          accepted = true;
        }
      }
    }
    return { schemaVersion: 1, scope: "editor-usage-warning", deploymentId: this.deploymentId,
      challenge: r.challenge, policy: r.policy, usage: { ...usage }, accepted };
  }
}
