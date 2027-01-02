import { agentHosts } from "../core/agentHosts.js";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { CapabilityContractError, isCapabilityId, requireContract, type CapabilityRelease } from "./contracts.js";
import { stageCapabilityRelease } from "./download.js";
import type { ResolvedCapabilities } from "../gateway/capabilityGatewayClient.js";
import { cacheRelease, commitInstalledState, readInstalledState, repairCachedRelease } from "./state.js";
import type { EditorLmProjectSettings } from "../core/projectSettings.js";
import type { AgentHost, ProjectCapabilities } from "./projectState.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { installationFailure, knownInstallationError, type InstallationFailure } from "../shared/installationDiagnostics.js";

export interface CapabilitySetupSelection {
  hosts: AgentHost[];
  settings: Pick<EditorLmProjectSettings, "conversation" | "artifact" | "ocrLanguages">;
  /** Trusted settings UI only: optimistic snapshot bound into the approval digest. */
  replace?: { project: ProjectCapabilities; settingsSha256: string };
  /** Completing current-format settings-only setup; bound into plan approval. */
  partialSettingsSha256?: string;
}

export type SetupConfirmation = (plan: ResolvedCapabilities, setup?: CapabilitySetupSelection) => Promise<boolean>;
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
  /** Last five failures, retained after a successful retry; never raw exception text. */
  failures?: InstallationFailure[];
  pendingProviders?: AgentHost[];
  replacementOperationId?: string;
  retryOf?: string;
  externalEffects?: string[];
  setup?: CapabilitySetupSelection;
  applyingAt?: string;
  mode?: "repair" | "disable";
}

export interface CapabilityInstallHandler {
  /** Validate compatibility/configuration without changing the machine. */
  validate(release: CapabilityRelease): Promise<void>;
  apply(release: CapabilityRelease, stagedPath: string, operationId?: string, recordEffect?: (effect: string) => Promise<void>): Promise<{ restartRequired?: boolean; externalEffects?: string[]; pendingProvider?: AgentHost; failure?: InstallationFailure }>;
  rollback?(operationId: string): Promise<void>;
  commit?(operationId: string): Promise<void>;
}

const OWNERLESS_LOCK_GRACE_MS = 2_000;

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
    confirm(plan: ResolvedCapabilities, setup?: CapabilitySetupSelection): Promise<boolean>;
    /** Saved plan approval cannot replace missing current host acknowledgements. */
    requiresConfirmation?(plan: ResolvedCapabilities): Promise<boolean>;
    validateBeforeApply?(plan: ResolvedCapabilities, operation: CapabilityOperation): Promise<void>;
    beforeApply?(plan: ResolvedCapabilities, operation: CapabilityOperation): Promise<void>;
    afterApply?(plan: ResolvedCapabilities, operation: CapabilityOperation): Promise<void>;
    disable?(operation: CapabilityOperation, applying: () => Promise<void>): Promise<{ cancelled?: boolean; externalEffects?: string[] }>;
  }) {}

  async install(requested: { id: string; version?: string }[], idempotencyKey: string, setup?: CapabilitySetupSelection, mode?: "repair" | "disable", retryOf?: string,
    confirmSetup?: SetupConfirmation, recoverInterrupted = false): Promise<CapabilityOperation> {
    requireContract(/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey), "capability_request_invalid");
    requireContract(requested.length > 0 && requested.length <= 100 && requested.every(item => isCapabilityId(item.id)), "capability_request_invalid");
    const safe = requested.map(({ id, version }) => ({ id, ...(version ? { version } : {}) }));
    const requestDigest = digest({ requested: safe, setup, mode, retryOf });
    const operationId = digest({ scope: this.options.scope, idempotencyKey });
    const directory = join(this.options.root, "transactions");
    await mkdir(directory, { recursive: true });
    const operation: CapabilityOperation = { schemaVersion: 1, operationId, scope: this.options.scope, requestDigest, state: "awaiting_confirmation", requested: safe, ...(setup ? { setup: structuredClone(setup) } : {}), ...(mode ? { mode } : {}), ...(retryOf ? { retryOf } : {}) };
    try {
      await writeFile(join(directory, `${operationId}.json`), JSON.stringify(operation), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await this.status(operationId);
      requireContract(existing.requestDigest === requestDigest, "capability_idempotency_conflict");
      return recoverInterrupted ? this.resume(operationId, confirmSetup) : existing;
    }
    const running = this.execute(operation, undefined, confirmSetup).finally(() => this.running.delete(operationId));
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
    requireContract(operation.retryOf === undefined || /^[a-f0-9]{64}$/.test(operation.retryOf), "capability_operation_invalid");
    requireContract(operation.replacementOperationId === undefined || /^[a-f0-9]{64}$/.test(operation.replacementOperationId) && operation.replacementOperationId !== operationId, "capability_operation_invalid");
    requireContract(operation.requestDigest === digest({ requested: operation.requested, setup: operation.setup, mode: operation.mode, retryOf: operation.retryOf }), "capability_operation_invalid");
    return operation;
  }

  /** Recover only the original language defaults of a matching failed or interrupted first setup.
   * install() still compares the full request and verifies the plan separately. */
  async failedSetupSettings(operationId: string, idempotencyKey: string, ids: string[],
    hosts: AgentHost[]): Promise<CapabilitySetupSelection["settings"] | undefined> {
    if (operationId !== digest({ scope: this.options.scope, idempotencyKey })) return;
    const operation = await this.status(operationId);
    const setup = operation.setup;
    if (!["failed", "awaiting_confirmation", "downloading", "verifying", "applying"].includes(operation.state)
        || !setup || setup.replace || setup.partialSettingsSha256 || operation.mode ||
        operation.pendingProviders?.length || operation.replacementOperationId || operation.retryOf ||
        operation.requested.length !== ids.length || operation.requested.some((item, i) => item.id !== ids[i] || item.version) ||
        setup.hosts.length !== hosts.length || setup.hosts.some((host, i) => host !== hosts[i])) return;
    return structuredClone(setup.settings);
  }

  async settled(operationId: string): Promise<CapabilityOperation> {
    await this.running.get(operationId);
    return this.status(operationId);
  }

  /** Trusted UI readiness completion. Serializes with installs across profiles. */
  async completeReload(operationId: string, verify: (operation: CapabilityOperation) => Promise<void>): Promise<void> {
    // The terminal journal entry can be visible before execute's finally releases
    // our lock. Readiness completion must wait for that local cleanup as well.
    await this.running.get(operationId);
    const operation = await this.status(operationId);
    requireContract(operation.state === "awaiting_host_reload" || operation.state === "completed", "capability_not_ready");
    const lock = join(this.options.root, "installation.lock");
    await mkdir(lock);
    try {
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, operationId }), { flag: "wx", mode: 0o600 });
      const currentProfile = (await readInstalledState(this.options.root)).profiles[digestString(this.options.scope)];
      requireContract(!currentProfile?.pendingProviders?.length, "provider_installation_pending");
      await verify(operation);
      const state = await readInstalledState(this.options.root);
      const profile = state.profiles[digestString(this.options.scope)];
      if (profile) profile.pendingReload = false;
      await atomicReplace(join(this.options.root, "installed.json"), JSON.stringify(state));
      operation.state = "completed";
      await this.save(operation);
    } finally { await rm(lock, { recursive: true, force: true }); }
  }

  /** Verify committed hosts without completing a setup that still has pending providers. */
  async checkPendingHosts(operationId: string, verify: (pending: AgentHost[]) => Promise<void>): Promise<void> {
    await this.running.get(operationId);
    const operation = await this.status(operationId);
    requireContract(operation.state === "failed" && Boolean(operation.pendingProviders?.length), "capability_not_ready");
    const lock = join(this.options.root, "installation.lock");
    await mkdir(lock);
    try {
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, operationId }), { flag: "wx", mode: 0o600 });
      const profile = (await readInstalledState(this.options.root)).profiles[digestString(this.options.scope)];
      requireContract(profile?.lastOperationId === operationId && Boolean(profile.pendingProviders?.length), "capability_project_changed");
      await verify(profile.pendingProviders!);
    } finally { await rm(lock, { recursive: true, force: true }); }
  }

  async resume(operationId: string, confirmSetup?: SetupConfirmation): Promise<CapabilityOperation> {
    const operation = await this.status(operationId);
    if (operation.replacementOperationId) return this.resume(operation.replacementOperationId, confirmSetup);
    const active = this.running.get(operationId);
    if (active && operation.state === "failed") {
      // The failed journal can be visible while execute is still releasing its lock.
      // Preserve the requested retry, then re-read state after cleanup completes.
      await active;
      return this.resume(operationId, confirmSetup);
    }
    if (active || ["completed", "cancelled", "awaiting_host_reload"].includes(operation.state)) return operation;
    // A partial commit is durable. Retry in a NEW transaction so rollback can
    // never restore the pre-install baseline over the successful first host.
    const profile = (await readInstalledState(this.options.root)).profiles[digestString(this.options.scope)];
    const pending = profile?.lastOperationId === operationId ? profile.pendingProviders : undefined;
    // Settings replacement is atomic: a pending provider is rolled back, not
    // partially committed. Resume that same transaction (also after a crash).
    requireContract(!operation.pendingProviders?.length || pending?.length
      || Boolean(operation.setup?.replace && profile?.lastOperationId !== operationId), "capability_project_changed");
    const lock = join(this.options.root, "installation.lock");
    const recoveryLock = join(this.options.root, "installation-recovery.lock");
    // Serialize inspection/removal across recovery callers. Without this guard,
    // two callers can both read a dead owner and the second can delete the first
    // caller's newly acquired installation lock.
    const recovery = await acquireOwnedFileLock(recoveryLock, `capability-recovery:${operationId}`);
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
        // mkdir may have succeeded immediately before a crash that prevented
        // owner.json publication. A fresh directory can still belong to a live
        // publisher in that small gap, so only reclaim an older ownerless lock.
        const lockStat = await stat(lock).catch(statError => {
          if ((statError as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw statError;
        });
        if (lockStat) {
          requireContract(Date.now() - lockStat.mtimeMs >= OWNERLESS_LOCK_GRACE_MS, "capability_installation_busy");
          await rm(lock, { recursive: true });
        }
      }
    } finally { await recovery.release(); }
    if (pending?.length) {
      const retryKey = digest({ operationId, pending: [...pending].sort() });
      const retry = await this.install(pending.map(host => ({ id: agentHosts[host].providerId })), retryKey, undefined, undefined, operationId, confirmSetup);
      operation.replacementOperationId = retry.operationId;
      await this.save(operation);
      return retry;
    }
    // Do not return the previous failed journal while the retry is starting:
    // polling clients would interpret it as a new terminal failure and stop.
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const running = this.execute(operation, markStarted, confirmSetup).finally(() => {
      this.running.delete(operationId);
      markStarted(); // Includes lock/recovery failures before active publication.
    });
    this.running.set(operationId, running);
    void running.catch(() => {});
    await started;
    return this.status(operationId);
  }

  private async save(operation: CapabilityOperation): Promise<void> {
    const target = join(this.options.root, "transactions", `${operation.operationId}.json`);
    await atomicReplace(target, JSON.stringify(operation));
  }

  /** Trusted UI only: dismiss a failed, not-enabled provider under the install lock. */
  async deselectPending(operationId: string, host: AgentHost, verifyAndRemove: () => Promise<void>): Promise<void> {
    const lock = join(this.options.root, "installation.lock");
    try { await mkdir(lock); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new CapabilityContractError("capability_installation_busy"); throw error; }
    try {
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, operationId }), { flag: "wx", mode: 0o600 });
      const operation = await this.status(operationId);
      const state = await readInstalledState(this.options.root);
      const profile = state.profiles[digestString(this.options.scope)];
      requireContract(profile?.lastOperationId === operationId && profile.pendingProviders?.includes(host), "capability_project_changed");
      await verifyAndRemove();
      profile.pendingProviders = profile.pendingProviders!.filter(item => item !== host);
      await atomicReplace(join(this.options.root, "installed.json"), JSON.stringify(state));
      operation.pendingProviders = profile.pendingProviders;
      delete operation.replacementOperationId;
      operation.state = profile.pendingProviders.length ? "failed" : "awaiting_host_reload";
      if (!profile.pendingProviders.length) delete operation.error;
      await this.save(operation);
    } finally { await rm(lock, { recursive: true, force: true }); }
  }

  private async execute(original: CapabilityOperation, onStarted?: () => void, confirmSetup?: SetupConfirmation): Promise<void> {
    // One exclusive profile lock across windows/processes. A crash leaves it intact;
    // recovery must inspect ownership rather than silently steal an active lock.
    const operation = { ...original };
    const lock = join(this.options.root, "installation.lock");
    let locked = false;
    let recovering = false;
    const staged: string[] = [];
    try {
      await mkdir(lock);
      locked = true;
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, operationId: operation.operationId }), { flag: "wx", mode: 0o600 });
      // installed.json is the commit point. A crash before the final journal save
      // must not roll back an already committed operation or repeat host effects.
      const committed = (await readInstalledState(this.options.root)).profiles[digestString(this.options.scope)];
      if (committed?.lastOperationId === operation.operationId) {
        operation.pendingProviders = committed.pendingProviders;
        operation.state = committed.pendingProviders?.length ? "failed" : committed.pendingReload ? "awaiting_host_reload" : "completed";
        if (committed.pendingProviders?.length) operation.error = "provider_installation_pending";
        else delete operation.error;
        await this.save(operation);
        return;
      }
      if (operation.retryOf) requireContract(committed?.lastOperationId === operation.retryOf && Boolean(committed.pendingProviders?.length), "capability_project_changed");
      if (committed?.pendingProviders?.length) {
        // Do not let an unrelated package change silently discard an unresolved
        // selected provider. Resolve it through retry or explicit deselection.
        requireContract(operation.mode === "disable"
          ? operation.requested.every(item => committed.pendingProviders!.some(host => item.id === agentHosts[host].providerId))
          : operation.requested.length === committed.pendingProviders.length && committed.pendingProviders.every(host => operation.requested.some(item => item.id === agentHosts[host].providerId)), "provider_installation_pending");
      }
      // Recovery itself changes state, so it must hold the same installation lock.
      if (operation.state === "applying" || operation.externalEffects?.includes("managed-rollback-requires-repair")) {
        recovering = true;
        for (const handler of new Set(this.options.handlers.values())) await handler.rollback?.(operation.operationId);
        operation.externalEffects = operation.externalEffects?.filter(effect => effect !== "managed-rollback-requires-repair");
        recovering = false;
      }
      // Unknown/newer state must fail before confirmation or any machine change.
      await readInstalledState(this.options.root);
      if (onStarted) {
        // Publish only after required rollback succeeds, preserving crash
        // recovery evidence until then, and before a confirmation can wait.
        operation.state = "awaiting_confirmation";
        delete operation.error;
        await this.save(operation);
        onStarted();
      }
      if (operation.mode === "disable") {
        requireContract(this.options.disable, "capability_action_unsupported");
        const result = await this.options.disable(operation, async () => {
          operation.state = "applying";
          operation.applyingAt = new Date().toISOString();
          await this.save(operation);
        });
        operation.externalEffects = result.externalEffects;
        operation.pendingProviders = committed?.pendingProviders?.filter(host => !operation.requested.some(item => item.id === agentHosts[host].providerId));
        if (!result.cancelled) await commitInstalledState(this.options.root, this.options.scope, [], true, operation.operationId, operation.pendingProviders);
        operation.state = result.cancelled ? "cancelled" : operation.pendingProviders?.length ? "failed" : "awaiting_host_reload";
        if (!result.cancelled && operation.pendingProviders?.length) operation.error = "provider_installation_pending";
        else delete operation.error;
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
      const confirm = confirmSetup ?? this.options.confirm;
      if ((operation.approvalDigest !== approvalDigest || await this.options.requiresConfirmation?.(plan)) && !await confirm(plan, operation.setup)) {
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
      await this.options.validateBeforeApply?.(plan, operation);
      operation.state = "applying";
      operation.applyingAt = new Date().toISOString();
      await this.save(operation);
      await this.options.beforeApply?.(plan, operation);
      let reload = false;
      const successful: CapabilityRelease[] = [];
      operation.pendingProviders = [];
      for (let index = 0; index < plan.releases.length; index++) {
        const release = plan.releases[index];
        // Verified, already installed dependencies need no new host-side effects.
        // In particular, adding only OCR data must not reapply core and require reload.
        if (!operation.requested.some(item => item.id === release.id) && committed?.releases.some(item => item.id === release.id && item.version === release.version)) continue;
        const applied = new Set<CapabilityInstallHandler>();
        let pending = false;
        for (const component of release.components) {
          const handler = this.options.handlers.get(`${component.type}@${component.handlerVersion}`)!;
          if (applied.has(handler)) continue;
          applied.add(handler);
          const result = await handler.apply(release, cached[index], operation.operationId, async effect => {
            operation.externalEffects = [...(operation.externalEffects ?? []), effect];
            await this.save(operation);
          });
          reload ||= result.restartRequired === true;
          if (result.failure) operation.failures = [...(operation.failures ?? []), result.failure].slice(-5);
          if (result.pendingProvider) { pending = true; operation.pendingProviders.push(result.pendingProvider); }
          operation.externalEffects = [...(operation.externalEffects ?? []), ...(result.externalEffects ?? [])];
          await this.save(operation);
        }
        if (!pending) successful.push(release);
      }
      await this.options.afterApply?.(plan, operation);
      await commitInstalledState(this.options.root, this.options.scope, successful, reload, operation.operationId, operation.pendingProviders);
      for (const handler of new Set(this.options.handlers.values())) {
        try { await handler.commit?.(operation.operationId); }
        catch { operation.externalEffects = [...(operation.externalEffects ?? []), "managed-asset-cleanup-pending"]; }
      }
      operation.state = operation.pendingProviders.length ? "failed" : reload ? "awaiting_host_reload" : "completed";
      if (operation.pendingProviders.length) operation.error = "provider_installation_pending";
      else delete operation.error;
      await this.save(operation);
    } catch (error) {
      if (locked) {
        const committed = (await readInstalledState(this.options.root).catch(() => undefined))?.profiles[digestString(this.options.scope)];
        if (committed?.lastOperationId === operation.operationId) {
          operation.pendingProviders = committed.pendingProviders;
          operation.state = committed.pendingProviders?.length ? "failed" : committed.pendingReload ? "awaiting_host_reload" : "completed";
          if (committed.pendingProviders?.length) operation.error = "provider_installation_pending";
          await this.save(operation);
          return;
        }
      }
      if (!locked && (error as NodeJS.ErrnoException)?.code === "EEXIST") {
        const owner = JSON.parse(await readFile(join(lock, "owner.json"), "utf8").catch(() => "{}"));
        // A concurrent execution of this operation, or a publisher still in the
        // mkdir-to-owner publication gap, must not overwrite the shared journal.
        if (owner.operationId === operation.operationId || typeof owner.operationId !== "string") return;
      }
      // Persist the original failure before rollback can fail or the process closes.
      operation.failures = [...(operation.failures ?? []), installationFailure(error, recovering ? "recovery" : operation.state)].slice(-5);
      await this.save(operation).catch(() => {}); // Diagnostic I/O must not prevent rollback.
      if (operation.state === "applying") {
        for (const handler of new Set(this.options.handlers.values())) {
          try { await handler.rollback?.(operation.operationId); }
          catch { operation.externalEffects = [...(operation.externalEffects ?? []), "managed-rollback-requires-repair"]; }
        }
      }
      operation.state = "failed";
      operation.error = recovering && original.error ? original.error : knownInstallationError(error) ?? (error instanceof CapabilityContractError ? error.code
        : (error as NodeJS.ErrnoException)?.code === "EEXIST" && !locked ? "capability_installation_busy" : "capability_installation_failed");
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
