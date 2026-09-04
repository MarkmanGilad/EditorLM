import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { CapabilityContractError, isCapabilityId, requireContract, type CapabilityRelease } from "./contracts.js";
import { stageCapabilityRelease } from "./download.js";
import type { ResolvedCapabilities } from "../gateway/capabilityGatewayClient.js";
import { cacheRelease, commitInstalledState, readInstalledState, repairCachedRelease } from "./state.js";
import type { EditorLmProjectSettings } from "../core/projectSettings.js";
import type { AgentHost } from "./projectState.js";
import { atomicReplace } from "../shared/atomicReplace.js";

export interface CapabilitySetupSelection {
  hosts: AgentHost[];
  settings: Pick<EditorLmProjectSettings, "conversation" | "artifact" | "ocrLanguages">;
}

export type OperationState = "awaiting_confirmation" | "downloading" | "verifying" | "applying" | "awaiting_host_reload" | "completed" | "cancelled" | "failed";
export interface CapabilityOperation {
  schemaVersion: 1;
  operationId: string;
  scope: string;
  requestDigest: string;
  state: OperationState;
  requested: { id: string; version?: string }[];
  approvalDigest?: string;
  releases?: { id: string; version: string }[];
  error?: string;
  externalEffects?: string[];
  setup?: CapabilitySetupSelection;
  applyingAt?: string;
  mode?: "repair" | "disable";
}

export interface CapabilityInstallHandler {
  /** Validate compatibility/configuration without changing the machine. */
  validate(release: CapabilityRelease): Promise<void>;
  apply(release: CapabilityRelease, stagedPath: string, operationId?: string, recordEffect?: (effect: string) => Promise<void>): Promise<{ restartRequired?: boolean; externalEffects?: string[] }>;
  rollback?(operationId: string): Promise<void>;
}

/** Profile-local orchestration. Not exposed to agents directly: confirmation must
 * be supplied by the trusted onboarding/extension UI, never request JSON. */
export class CapabilityManager {
  private readonly running = new Map<string, Promise<void>>();
  constructor(private readonly options: {
    root: string;
    scope: string; // authenticated profile/account/project binding, owned by caller
    gateway: {
      resolve(requests: { id: string; version?: string }[]): Promise<ResolvedCapabilities>;
      authorize(releases: CapabilityRelease[]): Promise<void>;
      asset(release: CapabilityRelease, asset: CapabilityRelease["assets"][number]): Promise<Response>;
    };
    handlers: ReadonlyMap<string, CapabilityInstallHandler>;
    confirm(plan: ResolvedCapabilities): Promise<boolean>;
    beforeApply?(plan: ResolvedCapabilities, operation: CapabilityOperation): Promise<void>;
    disable?(operation: CapabilityOperation, applying: () => Promise<void>): Promise<{ cancelled?: boolean; externalEffects?: string[] }>;
  }) {}

  async install(requested: { id: string; version?: string }[], idempotencyKey: string, setup?: CapabilitySetupSelection, mode?: "repair" | "disable"): Promise<CapabilityOperation> {
    requireContract(/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey), "capability_request_invalid");
    requireContract(requested.length > 0 && requested.length <= 100 && requested.every(item => isCapabilityId(item.id)), "capability_request_invalid");
    const safe = requested.map(({ id, version }) => ({ id, ...(version ? { version } : {}) }));
    const requestDigest = digest({ requested: safe, setup, mode });
    const operationId = digest({ scope: this.options.scope, idempotencyKey });
    const directory = join(this.options.root, "transactions");
    await mkdir(directory, { recursive: true });
    const operation: CapabilityOperation = { schemaVersion: 1, operationId, scope: this.options.scope, requestDigest, state: "awaiting_confirmation", requested: safe, ...(setup ? { setup: structuredClone(setup) } : {}), ...(mode ? { mode } : {}) };
    try {
      await writeFile(join(directory, `${operationId}.json`), JSON.stringify(operation), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await this.status(operationId);
      requireContract(existing.requestDigest === requestDigest, "capability_idempotency_conflict");
      return existing;
    }
    const running = this.execute(operation).finally(() => this.running.delete(operationId));
    this.running.set(operationId, running);
    // A journal/storage failure is observable through settled/status; it must not
    // terminate the extension host as an unhandled background rejection.
    void running.catch(() => {});
    // Do not await UI confirmation or downloads through the 30-second MCP bridge.
    return operation;
  }

  async status(operationId: string): Promise<CapabilityOperation> {
    requireContract(/^[a-f0-9]{64}$/.test(operationId), "capability_operation_invalid");
    const operation = JSON.parse(await readFile(join(this.options.root, "transactions", `${operationId}.json`), "utf8")) as CapabilityOperation;
    requireContract(operation.schemaVersion === 1 && operation.operationId === operationId && operation.scope === this.options.scope, "capability_operation_scope_mismatch");
    requireContract(Array.isArray(operation.requested) && operation.requested.length > 0 && operation.requested.length <= 100 && operation.requested.every(item => isCapabilityId(item.id)), "capability_operation_invalid");
    requireContract(operation.mode === undefined || operation.mode === "repair" || operation.mode === "disable", "capability_operation_invalid");
    requireContract(operation.requestDigest === digest({ requested: operation.requested, setup: operation.setup, mode: operation.mode }), "capability_operation_invalid");
    return operation;
  }

  async settled(operationId: string): Promise<CapabilityOperation> {
    await this.running.get(operationId);
    return this.status(operationId);
  }

  /** Trusted UI readiness completion. Serializes with installs across profiles. */
  async completeReload(operationId: string, verify: (operation: CapabilityOperation) => Promise<void>): Promise<void> {
    const operation = await this.status(operationId);
    requireContract(operation.state === "awaiting_host_reload" || operation.state === "completed", "capability_not_ready");
    const lock = join(this.options.root, "installation.lock");
    await mkdir(lock);
    try {
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, operationId }), { flag: "wx", mode: 0o600 });
      await verify(operation);
      const state = await readInstalledState(this.options.root);
      const profile = state.profiles[digestString(this.options.scope)];
      if (profile) profile.pendingReload = false;
      await atomicReplace(join(this.options.root, "installed.json"), JSON.stringify(state));
      operation.state = "completed";
      await this.save(operation);
    } finally { await rm(lock, { recursive: true, force: true }); }
  }

  async resume(operationId: string): Promise<CapabilityOperation> {
    const operation = await this.status(operationId);
    if (this.running.has(operationId) || ["completed", "cancelled", "awaiting_host_reload"].includes(operation.state)) return operation;
    const lock = join(this.options.root, "installation.lock");
    const recoveryLock = join(this.options.root, "installation-recovery.lock");
    // Serialize inspection/removal across recovery callers. Without this guard,
    // two callers can both read a dead owner and the second can delete the first
    // caller's newly acquired installation lock.
    try { await mkdir(recoveryLock); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") requireContract(false, "capability_recovery_busy");
      throw error;
    }
    try {
      try {
        const owner = JSON.parse(await readFile(join(lock, "owner.json"), "utf8"));
        requireContract(owner.operationId === operationId && Number.isInteger(owner.pid) && owner.pid > 0, "capability_recovery_conflict");
        let alive = true;
        try { process.kill(owner.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") alive = false; }
        requireContract(!alive, "capability_installation_busy");
        // Only an exact dead owner's lock may be reclaimed; unknown ownership fails closed.
        await rm(lock, { recursive: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    } finally { await rm(recoveryLock, { recursive: true }); }
    const running = this.execute(operation).finally(() => this.running.delete(operationId));
    this.running.set(operationId, running);
    void running.catch(() => {});
    return operation;
  }

  private async save(operation: CapabilityOperation): Promise<void> {
    const target = join(this.options.root, "transactions", `${operation.operationId}.json`);
    await atomicReplace(target, JSON.stringify(operation));
  }

  private async execute(original: CapabilityOperation): Promise<void> {
    // One exclusive profile lock across windows/processes. A crash leaves it intact;
    // recovery must inspect ownership rather than silently steal an active lock.
    const operation = { ...original };
    const lock = join(this.options.root, "installation.lock");
    let locked = false;
    const staged: string[] = [];
    try {
      await mkdir(lock);
      locked = true;
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, operationId: operation.operationId }), { flag: "wx", mode: 0o600 });
      // installed.json is the commit point. A crash before the final journal save
      // must not roll back an already committed operation or repeat host effects.
      const committed = (await readInstalledState(this.options.root)).profiles[digestString(this.options.scope)];
      if (committed?.lastOperationId === operation.operationId) {
        operation.state = committed.pendingReload ? "awaiting_host_reload" : "completed";
        delete operation.error;
        await this.save(operation);
        return;
      }
      // Recovery itself changes state, so it must hold the same installation lock.
      if (operation.state === "applying" || operation.externalEffects?.includes("managed-rollback-requires-repair")) {
        for (const handler of new Set(this.options.handlers.values())) await handler.rollback?.(operation.operationId);
        operation.externalEffects = operation.externalEffects?.filter(effect => effect !== "managed-rollback-requires-repair");
      }
      // Unknown/newer state must fail before confirmation or any machine change.
      await readInstalledState(this.options.root);
      if (operation.mode === "disable") {
        requireContract(this.options.disable, "capability_action_unsupported");
        const result = await this.options.disable(operation, async () => {
          operation.state = "applying";
          operation.applyingAt = new Date().toISOString();
          await this.save(operation);
        });
        operation.externalEffects = result.externalEffects;
        operation.state = result.cancelled ? "cancelled" : "awaiting_host_reload";
        await this.save(operation);
        return;
      }
      const plan = await this.options.gateway.resolve(operation.requested);
      for (const release of plan.releases) {
        for (const component of release.components) {
          const handler = this.options.handlers.get(`${component.type}@${component.handlerVersion}`);
          requireContract(handler, "capability_handler_unsupported");
          await handler.validate(release);
        }
      }
      const approvalDigest = digest({ plan, setup: operation.setup, mode: operation.mode });
      if (operation.approvalDigest !== approvalDigest && !await this.options.confirm(plan)) {
        operation.state = "cancelled";
        await this.save(operation);
        return;
      }
      operation.approvalDigest = approvalDigest;
      operation.releases = plan.releases.map(({ id, version }) => ({ id, version }));
      await this.save(operation);
      await this.options.gateway.authorize(plan.releases);
      operation.state = "downloading";
      await this.save(operation);
      for (const release of plan.releases) {
        try {
          staged.push(await cacheRelease(this.options.root, release, join(this.options.root, release.id, release.version)));
        } catch (error) {
          const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
          const damaged = error instanceof CapabilityContractError && error.code === "capability_cache_integrity_invalid";
          if (!missing && !(operation.mode === "repair" && damaged)) throw error;
          staged.push(await stageCapabilityRelease(join(this.options.root, "staging"), release, asset => this.options.gateway.asset(release, asset)));
        }
      }
      // All bytes passed streaming hash validation before any handler runs.
      operation.state = "verifying";
      await this.save(operation);
      await this.options.gateway.authorize(plan.releases);
      const cached: string[] = [];
      for (let index = 0; index < plan.releases.length; index++) {
        try { cached.push(await cacheRelease(this.options.root, plan.releases[index], staged[index])); }
        catch (error) {
          const damaged = (error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof CapabilityContractError && error.code === "capability_cache_integrity_invalid";
          if (operation.mode !== "repair" || !damaged) throw error;
          cached.push(await repairCachedRelease(this.options.root, plan.releases[index], staged[index]));
        }
        if (plan.envelopes) {
          const directory = join(this.options.root, "envelopes");
          await mkdir(directory, { recursive: true });
          await atomicReplace(join(directory, `${plan.releases[index].id}@${plan.releases[index].version}.json`), JSON.stringify(plan.envelopes[index]));
        }
      }
      operation.state = "applying";
      operation.applyingAt = new Date().toISOString();
      await this.save(operation);
      await this.options.beforeApply?.(plan, operation);
      let reload = false;
      for (let index = 0; index < plan.releases.length; index++) {
        const release = plan.releases[index];
        // Verified, already installed dependencies need no new host-side effects.
        // In particular, adding only OCR data must not reapply core and require reload.
        if (!operation.requested.some(item => item.id === release.id) && committed?.releases.some(item => item.id === release.id && item.version === release.version)) continue;
        const applied = new Set<CapabilityInstallHandler>();
        for (const component of release.components) {
          const handler = this.options.handlers.get(`${component.type}@${component.handlerVersion}`)!;
          if (applied.has(handler)) continue;
          applied.add(handler);
          const result = await handler.apply(release, cached[index], operation.operationId, async effect => {
            operation.externalEffects = [...(operation.externalEffects ?? []), effect];
            await this.save(operation);
          });
          reload ||= result.restartRequired === true;
          operation.externalEffects = [...(operation.externalEffects ?? []), ...(result.externalEffects ?? [])];
          await this.save(operation);
        }
      }
      await commitInstalledState(this.options.root, this.options.scope, plan.releases, reload, operation.operationId);
      operation.state = reload ? "awaiting_host_reload" : "completed";
      await this.save(operation);
    } catch (error) {
      if (locked) {
        const committed = (await readInstalledState(this.options.root).catch(() => undefined))?.profiles[digestString(this.options.scope)];
        if (committed?.lastOperationId === operation.operationId) {
          operation.state = committed.pendingReload ? "awaiting_host_reload" : "completed";
          await this.save(operation);
          return;
        }
      }
      if (!locked && (error as NodeJS.ErrnoException).code === "EEXIST") {
        const owner = JSON.parse(await readFile(join(lock, "owner.json"), "utf8").catch(() => "{}"));
        // A concurrent resume of this exact operation must not overwrite its journal.
        if (owner.operationId === operation.operationId) return;
      }
      if (operation.state === "applying") {
        for (const handler of new Set(this.options.handlers.values())) {
          try { await handler.rollback?.(operation.operationId); }
          catch { operation.externalEffects = [...(operation.externalEffects ?? []), "managed-rollback-requires-repair"]; }
        }
      }
      operation.state = "failed";
      operation.error = error instanceof CapabilityContractError ? error.code
        : (error as NodeJS.ErrnoException).code === "EEXIST" && !locked ? "capability_installation_busy" : "capability_installation_failed";
      // Handler effects are retained in the journal; never claim external rollback.
      await this.save(operation);
    } finally {
      for (const path of staged) {
        if (path.startsWith(join(this.options.root, "staging") + sep)) await rm(path, { recursive: true, force: true });
      }
      if (locked) await rm(lock, { recursive: true, force: true });
    }
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function digestString(value: string): string { return createHash("sha256").update(value).digest("hex"); }
