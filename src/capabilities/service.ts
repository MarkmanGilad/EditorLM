import { agentHosts, agentHostIds, isAgentHostList, isAgentHost, hostAvailableOnPlatform } from "../core/agentHosts.js";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join, dirname } from "node:path";
import { CapabilityManager, type CapabilityInstallHandler, type CapabilitySetupSelection, type CapabilityOperation, type SetupConfirmation } from "./manager.js";
import { readInstalledState } from "./state.js";
import { readPartialSetup } from "./partialSetup.js";
import { readProjectCapabilities, readProjectCapabilitiesOptional, writeProjectCapabilities, type AgentHost } from "./projectState.js";
import { requireContract, isCapabilityId, CapabilityContractError, compareVersions, type CapabilityRelease } from "./contracts.js";
import { CapabilityCacheMissingError, verifyCachedRelease } from "./trust.js";
import { CapabilityGatewayClient, CapabilityServiceUnavailableError, type ResolvedCapabilities } from "../gateway/capabilityGatewayClient.js";
import { ManagedServiceUnavailableError, type ManagedReadOperation } from "../gateway/managedReadDeadline.js";
import { refreshManagedProjectAssets } from "../project/projectAssets.js";
import { validateCoreSkillDeclaration } from "../project/coreSkillDeclaration.js";
import { readProjectLayoutVersion } from "../core/projectLayout.js";
import { readProjectSettings, updateProjectLanguageSettings } from "../core/projectSettings.js";
import { initializeProject } from "../project/projectInitializer.js";
import { ocrLanguageCodes, projectLanguage } from "../core/languages.js";
import { setupRecognitionLanguages, usesCloudOcr } from "./setupDefaults.js";
import { atomicReplace } from "../shared/atomicReplace.js";
import { installOwnedAsset, rollbackOwnedAssets, commitOwnedAssets, safeAssetTarget } from "./ownedAssets.js";
import { pathToFileURL } from "node:url";
import type { LawSourceRequest, ExtractedLawProvision } from "../impairmentSchedule/sourceExtractor.js";
import { installationFailure, type InstallationFailure } from "../shared/installationDiagnostics.js";

export interface CapabilityServiceOptions {
  root: string;
  project: string;
  scope: string;
  keys: ReadonlyMap<string, string>;
  gateway: Pick<CapabilityGatewayClient, "catalog" | "resolve" | "authorize" | "asset">
    & Partial<Pick<CapabilityGatewayClient, "equivalentCoreSkillRelease">>;
  tessdata: string;
  confirm(plan: ResolvedCapabilities, setup?: CapabilitySetupSelection): Promise<boolean>;
  requiresConfirmation?(plan: ResolvedCapabilities): Promise<boolean>;
  confirmChange(action: string, ids: string[]): Promise<boolean>;
  installHost(host: AgentHost, reason?: "rollback"): Promise<void>;
  /** Active local configuration/runtime check; never an assistant session observation. */
  isHostConfigured?(host: AgentHost): Promise<boolean>;
  disableHost?(host: AgentHost): Promise<void>;
  syncHosts?(): Promise<void>;
  verifyOcrLanguage?(language: string): Promise<void>;
  registerMedicalSource?(): Promise<unknown>;
}

/** No URLs, commands, paths, code or approval booleans are accepted at this boundary. */
export class CapabilityService {
  private readonly manager: CapabilityManager;
  private readonly setupChecks = new Map<AgentHost, { operationId: string; ready: boolean }>();
  private checkedConfirmation(confirm: SetupConfirmation): SetupConfirmation {
    return async (plan, setup) => {
      if (setup?.replace) { await this.validateSettingsSnapshot(setup); this.validateSettingsPlan(plan, setup); }
      return confirm(plan, setup);
    };
  }
  constructor(private readonly options: CapabilityServiceOptions) {
    const handler: CapabilityInstallHandler = {
      validate: async release => this.validate(release),
      apply: async (release, cache, operationId, recordEffect) => this.apply(release, cache, operationId!, recordEffect),
      rollback: async operationId => {
        const receipt = JSON.parse(await fs.readFile(join(this.options.project, ".editorlm", "state", "capability-transactions", `${operationId}.json`), "utf8"));
        const current = await readProjectCapabilities(this.options.project);
        requireContract(JSON.stringify(current) === JSON.stringify(receipt.after) || JSON.stringify(current) === JSON.stringify(receipt.before), "capability_rollback_conflict");
        if (receipt.settingsAfter !== undefined) {
          const settingsPath = await safeAssetTarget(this.options.project, ".editorlm/PROJECT_SETTINGS.md");
          const settings = await fs.readFile(settingsPath, "utf8");
          requireContract(settings === receipt.settingsBefore || settings === receipt.settingsAfter, "capability_settings_rollback_conflict");
          if (settings === receipt.settingsAfter) await atomicReplace(settingsPath, receipt.settingsBefore);
        }
        await rollbackOwnedAssets(this.options.project, operationId);
        await rollbackOwnedAssets(this.options.tessdata, operationId);
        if (receipt.ocrAfter !== undefined) {
          const target = await safeAssetTarget(this.options.tessdata, "editorlm-languages.json");
          const current = await fs.readFile(target, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
          requireContract(current === receipt.ocrAfter || current === receipt.ocrBefore, "ocr_language_rollback_conflict");
          if (current === receipt.ocrAfter) {
            if (receipt.ocrBefore === null) await fs.unlink(target);
            else await atomicReplace(target, receipt.ocrBefore);
          }
        }
        await writeProjectCapabilities(this.options.project, receipt.before);
        await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project), {
          rollbackUninstalledCore: !receipt.before.enabled["editorlm.core"],
        });
        for (const host of new Set<AgentHost>([...current.hosts, ...(receipt.intendedHosts ?? [])])) if (receipt.beforeInitialized === false || !receipt.before.hosts.includes(host)) await this.options.disableHost?.(host);
        for (const host of receipt.removedHosts ?? []) await this.options.installHost(host, "rollback");
        if (receipt.beforeInitialized !== false) await this.options.syncHosts?.();
      },
      commit: async operationId => {
        await commitOwnedAssets(this.options.project, operationId);
        await commitOwnedAssets(this.options.tessdata, operationId);
      },
    };
    this.manager = new CapabilityManager({ ...options,
      confirm: this.checkedConfirmation((plan, setup) => options.confirm(plan, setup)),
      beforeApply: async (plan, operation) => this.prepareProject(plan, operation),
      validateBeforeApply: async (plan, operation) => {
        if (operation.setup?.replace) { await this.validateSettingsSnapshot(operation.setup); this.validateSettingsPlan(plan, operation.setup); }
      },
      afterApply: async (plan, operation) => this.reconcileProject(plan, operation),
      disable: async (operation, applying) => this.disable(operation, applying),
      handlers: new Map(["managed-skills", "managed-data", "project-assets", "provider", "node-handler", "ocr-language"].map(type => [`${type}@1`, handler])),
    });
  }

  async extractLawProvision(request: LawSourceRequest): Promise<ExtractedLawProvision> {
    requireContract(request && typeof request === "object" && Object.keys(request).every(key => ["sourceProvisionId", "startAnchor", "endAnchor", "fragmentSha256", "sourceVersion", "sourceSha256"].includes(key)), "capability_request_invalid");
    for (const value of [request.sourceProvisionId, request.startAnchor, request.sourceVersion]) requireContract(typeof value === "string" && value.length > 0 && value.length <= 1000, "capability_request_invalid");
    for (const value of [request.fragmentSha256, request.sourceSha256]) requireContract(typeof value === "string" && /^[a-f0-9]{64}$/.test(value), "capability_request_invalid");
    requireContract(request.endAnchor === undefined || typeof request.endAnchor === "string" && request.endAnchor.length <= 1000, "capability_request_invalid");
    const state = await readProjectCapabilities(this.options.project);
    const enabled = state.enabled["medical.il-disability"];
    requireContract(enabled, "capability_not_enabled");
    const release = await verifyCachedRelease(this.options.root, "medical.il-disability", enabled.version, this.options.keys);
    await this.authorizeManagedRead([release], "schedule");
    const component = release.components.find(item => item.type === "node-handler" && item.config?.handler === "medical-source-extractor");
    requireContract(component?.config?.asset, "capability_handler_missing");
    await this.validate(release);
    const modulePath = join(this.options.root, release.id, release.version, ...component.config.asset.split("/"));
    const module = await import(pathToFileURL(modulePath).href) as { extractLawProvision?: (path: string, request: LawSourceRequest) => Promise<ExtractedLawProvision> };
    requireContract(typeof module.extractLawProvision === "function", "capability_handler_invalid");
    return module.extractLawProvision(join(this.options.project, ".editorlm", "law", "impairment-schedule", "DisabilityStatue.html"), request);
  }

  /** Unknown or disabled skill names cannot fall through to server entitlement. */
  async authorizeSkill(name: string): Promise<{ id: string; version: string }> {
    const state = await readProjectCapabilities(this.options.project);
    const owners: CapabilityRelease[] = [];
    for (const [id, entry] of Object.entries(state.enabled)) {
      // Local metadata is only a candidate index; the signed manifest below is
      // authoritative. Unrelated damaged optional caches must not block core skills.
      if (!entry.skills?.some(skill => skill.name === name)) continue;
      let release: CapabilityRelease;
      try {
        release = await verifyCachedRelease(this.options.root, id, entry.version, this.options.keys);
        if (id === "editorlm.core" && this.options.gateway.equivalentCoreSkillRelease
          && !release.targets.some(target => target.os === process.platform && target.arch === process.arch)) {
          release = await this.portableCoreSkills(entry.version);
        }
      } catch (error) {
        if (!(error instanceof CapabilityCacheMissingError) || id !== "editorlm.core" || !this.options.gateway.equivalentCoreSkillRelease) throw error;
        release = await this.portableCoreSkills(entry.version);
      }
      if (release.components.some(component => component.type === "managed-skills" && component.config?.skills?.some(skill => skill.name === name))) owners.push(release);
    }
    requireContract(owners.length === 1, owners.length ? "capability_skill_collision" : "capability_skill_not_enabled");
    // Core skill access is governed by the base managed-skill entitlement on the
    // service. Optional owners still require current exact-release authorization.
    if (owners[0].id !== "editorlm.core") await this.authorizeManagedRead(owners, "guidance");
    return { id: owners[0].id, version: owners[0].version };
  }

  private async authorizeManagedRead(releases: CapabilityRelease[], operation: ManagedReadOperation): Promise<void> {
    try { await this.options.gateway.authorize(releases); }
    catch (error) {
      if (error instanceof CapabilityServiceUnavailableError) throw new ManagedServiceUnavailableError(operation);
      throw error; // Revocation, account changes and invalid signed state stay distinct.
    }
  }

  private async portableCoreSkills(version: string): Promise<CapabilityRelease> {
    try { return await this.options.gateway.equivalentCoreSkillRelease!(version); }
    catch (error) {
      if (error instanceof CapabilityServiceUnavailableError) throw new ManagedServiceUnavailableError("guidance");
      throw error;
    }
  }

  /** Local starter recovery only. Never exposed through dispatch(). */
  failedStarterSettings(operationId: string, key: string, ids: string[], hosts: AgentHost[]) {
    return this.manager.failedSetupSettings(operationId, key, ids, hosts);
  }

  /** Trusted onboarding entry point. Agent requests cannot supply setup or consent. */
  async installSetup(ids: string[], selection: CapabilitySetupSelection, key: string, replace = false,
    confirmSetup?: SetupConfirmation, recoverInterrupted = false): Promise<CapabilityOperation> {
    requireContract(isAgentHostList(selection.hosts, { allowEmpty: true, duplicates: "allow", maxLength: agentHostIds.length }), "capability_provider_required");
    requireContract(selection.hosts.every(host => ids.includes(agentHosts[host].providerId)), "capability_provider_required");
    const existing = await readProjectCapabilitiesOptional(this.options.project);
    const prior = !existing || !selection.settings.ocrLanguages ? await readProjectSettings(this.options.project) : undefined;
    const setup: CapabilitySetupSelection = { hosts: [...new Set(selection.hosts)], settings: {
      conversation: projectLanguage(selection.settings.conversation), artifact: projectLanguage(selection.settings.artifact),
      ocrLanguages: setupRecognitionLanguages(selection.settings.ocrLanguages ?? prior?.ocrLanguages, []),
    } };
    if (!existing && prior) {
      const partial = await readPartialSetup(this.options.project);
      requireContract(partial, "capability_state_repair_required");
      setup.partialSettingsSha256 = partial.settingsSha256;
    }
    if (replace) {
      requireContract(ids.filter(id => id.startsWith("provider.")).every(id => setup.hosts.some(host => id === agentHosts[host].providerId)), "capability_provider_required");
      const settings = await fs.readFile(join(this.options.project, ".editorlm", "PROJECT_SETTINGS.md"), "utf8");
      setup.replace = { project: await readProjectCapabilities(this.options.project), settingsSha256: createHash("sha256").update(settings).digest("hex") };
      requireContract(setup.replace.project.hosts.every(host => hostAvailableOnPlatform(host) || setup.hosts.includes(host)), "capability_shared_host_unavailable");
    }
    return this.manager.install(ids.map(id => ({ id })), key, setup, undefined, undefined,
      confirmSetup && this.checkedConfirmation(confirmSetup), recoverInterrupted);
  }

  /** One trusted review, scoped to this operation. Never shared with dispatch(). */
  resumeSetup(operationId: string, confirm: SetupConfirmation): Promise<CapabilityOperation> {
    return this.manager.resume(operationId, this.checkedConfirmation(confirm));
  }

  private async validateSettingsSnapshot(setup: CapabilitySetupSelection): Promise<void> {
    if (!setup.replace) return;
    requireContract(JSON.stringify(await readProjectCapabilities(this.options.project)) === JSON.stringify(setup.replace.project), "capability_project_changed");
    const settings = await fs.readFile(join(this.options.project, ".editorlm", "PROJECT_SETTINGS.md"), "utf8");
    requireContract(createHash("sha256").update(settings).digest("hex") === setup.replace.settingsSha256, "capability_settings_changed");
  }

  private validateSettingsPlan(plan: ResolvedCapabilities, setup: CapabilitySetupSelection): void {
    requireContract(!setup.replace || setup.replace.project.hosts.every(host => hostAvailableOnPlatform(host) || setup.hosts.includes(host)), "capability_shared_host_unavailable");
    requireContract(!setup.replace?.project.enabled["editorlm.core"] || plan.releases.some(release => release.id === "editorlm.core"), "capability_core_required");
    requireContract(plan.releases.filter(release => release.category === "provider").every(release => setup.hosts.some(host => release.id === agentHosts[host].providerId)), "capability_provider_selection_conflict");
    const previousCore = setup.replace?.project.enabled["editorlm.core"];
    const nextCore = plan.releases.find(release => release.id === "editorlm.core");
    requireContract(!previousCore || !nextCore || compareVersions(nextCore.version, previousCore.version) >= 0, "capability_core_downgrade_blocked");
  }

  private async reconcileProject(plan: ResolvedCapabilities, operation: CapabilityOperation): Promise<void> {
    const setup = operation.setup;
    if (!setup?.replace) return;
    // Finish additions before retiring anything. A pending replacement rolls back.
    requireContract(!operation.pendingProviders?.length, "provider_installation_pending");
    const current = await readProjectCapabilities(this.options.project);
    const removedHosts = current.hosts.filter(host => !setup.hosts.includes(host));
    if (removedHosts.length) {
      for (const host of setup.hosts) requireContract(await this.options.isHostConfigured?.(host), "capability_ready_provider_required");
    }
    const receiptPath = join(this.options.project, ".editorlm", "state", "capability-transactions", `${operation.operationId}.json`);
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
    requireContract(JSON.stringify(current) === JSON.stringify(receipt.after), "capability_project_changed");
    const desiredIds = new Set(plan.releases.map(release => release.id));
    const after = structuredClone(current);
    after.hosts = [...setup.hosts];
    for (const id of Object.keys(after.enabled)) if (!desiredIds.has(id)) delete after.enabled[id];
    receipt.after = after;
    receipt.removedHosts = removedHosts; // Rollback can restore registrations even after a partial removal.
    await atomicReplace(receiptPath, JSON.stringify(receipt));
    await writeProjectCapabilities(this.options.project, after);
    await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project));
    for (const host of removedHosts) await this.options.disableHost?.(host);
    await this.options.syncHosts?.();
    operation.externalEffects = [...(operation.externalEffects ?? []), ...removedHosts.map(host => `provider:${host}:disabled-in-project`), "assets-and-installed-provider-extensions-retained"];
  }

  /** Partial installations get real local checks too, without claiming overall completion. */
  async verifySetupWhenSettled(operationId: string): Promise<void> {
    const operation = await this.manager.settled(operationId);
    if (operation.state === "awaiting_host_reload") await this.checkSetup(operationId);
    else requireContract(operation.state === "completed", operation.error ?? "capability_setup_selection_unavailable");
  }

  async checkSetup(operationId: string): Promise<void> {
    const operation = await this.manager.status(operationId);
    if (operation.state !== "failed" || !operation.pendingProviders?.length) return this.completeSetup(operationId);
    await this.manager.checkPendingHosts(operationId, async pending => {
      const state = await readProjectCapabilities(this.options.project);
      requireContract(state.lastOperationId === operationId, "capability_project_changed");
      await this.hostStatus(operationId); // Require coherent committed package records.
      await this.checkHosts(state, pending);
      if (state.hosts.some(host => !pending.includes(host))) await this.options.registerMedicalSource?.();
    });
  }

  private async checkHosts(state: Awaited<ReturnType<typeof readProjectCapabilities>>, pending: AgentHost[] = []): Promise<void> {
    const failures: string[] = [];
    for (const host of state.hosts) {
      if (pending.includes(host)) { this.setupChecks.delete(host); continue; }
      const providerOperation = state.enabled[agentHosts[host].providerId]?.operationId;
      try {
        requireContract(providerOperation && await this.options.isHostConfigured?.(host), "capability_setup_check_failed");
        this.setupChecks.set(host, { operationId: providerOperation, ready: true });
      } catch (error) {
        this.setupChecks.set(host, { operationId: providerOperation ?? "", ready: false });
        failures.push(error instanceof Error ? error.message : "capability_setup_check_failed");
      }
    }
    if (failures.length) throw Error(failures.join("\n"));
  }

  async completeSetup(operationId: string): Promise<void> {
    await this.manager.completeReload(operationId, async operation => {
      const state = await readProjectCapabilities(this.options.project);
      requireContract(state.lastOperationId === operationId, "capability_project_changed");
      requireContract(!operation.pendingProviders?.length, "capability_provider_required");
      await this.checkHosts(state);
      await this.options.registerMedicalSource?.();
      state.pendingReload = false;
      await writeProjectCapabilities(this.options.project, state);
      await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project));
    });
  }

  async hostStatus(operationId?: string): Promise<{ host: AgentHost; ready: boolean; pending: boolean }[]> {
    const state = await readProjectCapabilities(this.options.project);
    if (operationId) await this.manager.status(operationId); // Scope check.
    const profile = (await readInstalledState(this.options.root)).profiles[createHash("sha256").update(this.options.scope).digest("hex")];
    requireContract(Object.entries(state.enabled).every(([id, enabled]) =>
      profile?.releases.some(release => release.id === id && release.version === enabled.version)), "capability_state_repair_required");
    const hosts = [...new Set([...state.hosts, ...(profile?.pendingProviders ?? [])])];
    return hosts.map(host => {
      const provider = state.enabled[agentHosts[host].providerId], checked = this.setupChecks.get(host);
      const pending = profile?.pendingProviders?.includes(host) ?? false;
      return { host, ready: !pending && Boolean(checked?.ready && checked.operationId === provider?.operationId), pending };
    });
  }

  async deselectPendingHost(operationId: string, host: AgentHost): Promise<string> {
    requireContract(isAgentHost(host), "capability_provider_invalid");
    await this.manager.status(operationId);
    const profile = (await readInstalledState(this.options.root)).profiles[createHash("sha256").update(this.options.scope).digest("hex")];
    requireContract(profile?.lastOperationId && profile.pendingProviders?.includes(host), "capability_project_changed");
    if ((await readProjectCapabilities(this.options.project)).enabled[agentHosts[host].providerId]) {
      // A repair/update can fail for a previously enabled host. Use the normal
      // transactional disable path with its dependency/ownership/readiness gates.
      const operation = await this.manager.install([{ id: agentHosts[host].providerId }], createHash("sha256").update(`${operationId}:deselect:${host}`).digest("hex"), undefined, "disable");
      return operation.operationId;
    }
    const committedId = profile.lastOperationId;
    await this.manager.deselectPending(committedId, host, async () => {
      const state = await readProjectCapabilities(this.options.project);
      requireContract(state.lastOperationId === committedId, "capability_project_changed");
      requireContract(!state.enabled[agentHosts[host].providerId], "capability_project_changed");
      const remaining = state.hosts.filter(item => item !== host);
      requireContract(!remaining.length || (await Promise.all(remaining.map(item => this.options.isHostConfigured?.(item).catch(() => false) ?? false))).some(Boolean), "capability_ready_provider_required");
      // Remove any partially written owned registration; keep the extension itself.
      await this.options.disableHost?.(host);
    });
    return committedId;
  }

  private async prepareProject(plan: ResolvedCapabilities, operation: CapabilityOperation): Promise<void> {
    if (!operation.setup) return;
    requireContract(operation.setup.hosts.every(host => plan.releases.some(release => release.id === agentHosts[host].providerId)), "capability_provider_required");
    const before = await readProjectCapabilitiesOptional(this.options.project) ?? { schemaVersion: 1 as const, hosts: operation.setup.hosts, enabled: {}, pendingReload: false };
    const existing = await readProjectSettings(this.options.project);
    const settingsPath = existing ? await safeAssetTarget(this.options.project, ".editorlm/PROJECT_SETTINGS.md") : undefined;
    const settingsBefore = settingsPath ? await fs.readFile(settingsPath, "utf8") : undefined;
    const settingsAfter = settingsBefore === undefined ? undefined : updateProjectLanguageSettings(settingsBefore, operation.setup.settings);
    const after = { ...before, hosts: existing ? [...new Set([...before.hosts, ...operation.setup.hosts])] : operation.setup.hosts, pendingReload: true, lastOperationId: operation.operationId };
    const receiptPath = join(this.options.project, ".editorlm", "state", "capability-transactions", `${operation.operationId}.json`);
    const previous = await fs.readFile(receiptPath, "utf8").then(JSON.parse).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (operation.setup.partialSettingsSha256) {
      requireContract(settingsBefore !== undefined && createHash("sha256").update(settingsBefore).digest("hex") === operation.setup.partialSettingsSha256, "capability_settings_changed");
      // On retry, the transaction's ordinary rollback checks below are authoritative.
      if (!previous) requireContract((await readPartialSetup(this.options.project))?.settingsSha256 === operation.setup.partialSettingsSha256, "capability_project_changed");
    }
    if (previous) {
      // A retry belongs to the same transaction. The shell retained after a
      // failed first setup must not become a supposedly pre-existing project;
      // otherwise rollback leaks the new provider's registration intent.
      requireContract(JSON.stringify(before) === JSON.stringify(previous.before), "capability_rollback_conflict");
      if (previous.settingsBefore !== undefined) requireContract(settingsBefore === previous.settingsBefore, "capability_settings_rollback_conflict");
    }
    await fs.mkdir(dirname(receiptPath), { recursive: true });
    await atomicReplace(receiptPath, JSON.stringify({ ...previous, before, after,
      beforeInitialized: previous ? previous.beforeInitialized : Boolean(existing) && !operation.setup.partialSettingsSha256, settingsBefore, settingsAfter,
      ...(operation.setup.replace ? { intendedHosts: operation.setup.hosts } : {}) }));
    await writeProjectCapabilities(this.options.project, after);
    if (settingsPath && settingsAfter !== settingsBefore) {
      requireContract(await fs.readFile(settingsPath, "utf8") === settingsBefore, "capability_settings_changed");
      await atomicReplace(settingsPath, settingsAfter!);
    }
    if (!existing || operation.setup.partialSettingsSha256) await initializeProject(this.options.project, operation.setup.settings, { preserveSettings: Boolean(existing) });
  }

  async dispatch(request: Record<string, unknown>): Promise<unknown> {
    requireContract(Object.keys(request).every(key => ["action", "ids", "operation_id", "idempotency_key", "language"].includes(key)), "capability_request_invalid");
    const action = request.action;
    if (action === "status") {
      if (request.operation_id !== undefined) return this.manager.status(String(request.operation_id));
      const project = await readProjectCapabilities(this.options.project);
      const installed = await this.installed();
      const enabled = new Set(Object.entries(project.enabled).map(([id, value]) => `${id}@${value.version}`));
      const footprint = installed.map(release => ({
        id: release.id,
        version: release.version,
        enabled: enabled.has(`${release.id}@${release.version}`),
        declaredAssetBytes: release.assets.reduce((total, asset) => total + asset.size, 0),
      }));
      return {
        project,
        installed,
        storage: {
          declaredAssetBytes: footprint.reduce((total, release) => total + release.declaredAssetBytes, 0),
          retainedDeclaredAssetBytes: footprint.filter(release => !release.enabled).reduce((total, release) => total + release.declaredAssetBytes, 0),
          releases: footprint,
        },
      };
    }
    if (action === "resume") return this.manager.resume(String(request.operation_id));
    if (action === "catalog") {
      const catalog = await this.options.gateway.catalog();
      return usesCloudOcr() ? catalog.filter(release => release.category !== "ocr-language") : catalog;
    }
    if (action === "add_ocr_language") {
      if (usesCloudOcr()) {
        requireContract(typeof request.language === "string" && Object.hasOwn(ocrLanguageCodes, request.language), "ocr_language_unsupported");
        const code = ocrLanguageCodes[request.language];
        return { status: "available_in_cloud", language: code, downloadRequired: false };
      }
      requireContract(typeof request.language === "string" && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(request.language));
      // Local readiness must work offline; unsigned installed metadata only selects
      // candidates. All returned metadata and bytes come from the verified envelope.
      const candidates = (await this.installed()).filter(release => release.category === "ocr-language" && release.components.some(component => component.config?.locale === request.language));
      for (const candidate of candidates) {
        const installed = await verifyCachedRelease(this.options.root, candidate.id, candidate.version, this.options.keys);
        const component = installed.components.find(item => item.type === "ocr-language" && item.config?.locale === request.language);
        requireContract(component, "ocr_language_invalid");
        const asset = installed.assets.find(item => item.path === component.config?.asset);
        requireContract(asset, "ocr_language_invalid");
        const data = await fs.readFile(join(this.options.tessdata, `${component.config!.language}.traineddata`));
        requireContract(data.length === asset.size && createHash("sha256").update(data).digest("hex") === asset.sha256, "ocr_language_invalid");
        await this.options.verifyOcrLanguage?.(component.config!.language!);
        return { status: "already_installed", language: component.config!.language, version: installed.version };
      }
      const catalog = await this.options.gateway.catalog();
      const matches = catalog.filter(release => release.category === "ocr-language" && release.components.some(component => component.config?.locale === request.language));
      requireContract(matches.length > 0, "ocr_language_unsupported");
      const release = matches.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
      return this.manager.install([{ id: release.id, version: release.version }], this.idempotency(request));
    }
    requireContract(Array.isArray(request.ids) && request.ids.length > 0 && request.ids.length <= 100 && request.ids.every(isCapabilityId), "capability_request_invalid");
    const ids = request.ids as string[];
    if (action === "repair") {
      const installed = await this.installed();
      const requested = ids.map(id => {
        const release = installed.find(item => item.id === id);
        requireContract(release, "capability_not_installed");
        return { id, version: release.version };
      });
      return this.manager.install(requested, this.idempotency(request), undefined, "repair");
    }
    if (action === "install" || action === "update") return this.manager.install(ids.map(id => ({ id })), this.idempotency(request));
    if (action === "enable") return this.manager.install(ids.map(id => ({ id })), this.idempotency(request));
    if (action === "disable") return this.manager.install(ids.map(id => ({ id })), this.idempotency(request), undefined, "disable");
    requireContract(false, "capability_action_unsupported");
  }

  private async disable(operation: CapabilityOperation, applying: () => Promise<void>): Promise<{ cancelled?: boolean; externalEffects?: string[] }> {
    const ids = operation.requested.map(item => item.id);
    requireContract(!ids.includes("editorlm.core"), "capability_provider_required");
    const before = await readProjectCapabilities(this.options.project);
    const removedHosts = before.hosts.filter(host => ids.includes(agentHosts[host].providerId));
    const remaining = before.hosts.filter(host => !removedHosts.includes(host));
    const installed = await this.installed();
    requireContract(!installed.some(release => ids.includes(release.id) && release.category === "ocr-language"), "ocr_language_disable_unsupported_use_source_language_selection");
    requireContract(ids.every(id => Boolean(before.enabled[id])), "capability_not_enabled");
    requireContract(!installed.some(release => before.enabled[release.id] && !ids.includes(release.id) && release.dependencies.some(dependency => ids.includes(dependency.id))), "capability_dependency_in_use");
    const ensureReady = async () => {
      if (removedHosts.length && remaining.length) requireContract((await Promise.all(remaining.map(host => this.options.isHostConfigured?.(host).catch(() => false) ?? Promise.resolve(false)))).some(Boolean), "capability_ready_provider_required");
    };
    await ensureReady();
    if (!await this.options.confirmChange("disable", ids)) return { cancelled: true };
    await ensureReady();
    requireContract(JSON.stringify(await readProjectCapabilities(this.options.project)) === JSON.stringify(before), "capability_project_changed");
    const after = structuredClone(before);
    after.hosts = remaining;
    for (const id of ids) delete after.enabled[id];
    after.pendingReload = true;
    after.lastOperationId = operation.operationId;
    const receiptPath = await safeAssetTarget(this.options.project, `.editorlm/state/capability-transactions/${operation.operationId}.json`);
    await atomicReplace(receiptPath, JSON.stringify({ before, after }));
    await applying();
    await writeProjectCapabilities(this.options.project, after);
    await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project));
    for (const host of removedHosts) await this.options.disableHost?.(host);
    await this.options.syncHosts?.();
    return { externalEffects: ["assets-and-installed-provider-extensions-retained", ...removedHosts.map(host => `provider:${host}:disabled-in-project`)] };
  }

  private idempotency(request: Record<string, unknown>): string {
    requireContract(typeof request.idempotency_key === "string", "capability_idempotency_required");
    return request.idempotency_key;
  }
  private async installed(): Promise<CapabilityRelease[]> {
    const key = createHash("sha256").update(this.options.scope).digest("hex");
    return (await readInstalledState(this.options.root)).profiles[key]?.releases ?? [];
  }
  private async validate(release: CapabilityRelease): Promise<void> {
    requireContract(!usesCloudOcr() || !release.components.some(component => component.type === "ocr-language"),
      "ocr_cloud_language_packages_not_required");
    // Reject incompatible server releases before confirmation, downloads, shell
    // initialization or provider registration. A mismatch needs no rollback.
    if (release.id === "editorlm.core") await validateCoreSkillDeclaration(
      release.components.filter(component => component.type === "managed-skills")
        .flatMap(component => component.config?.skills?.map(skill => skill.name) ?? []));
    for (const component of release.components) {
      const config = component.config;
      if (component.type === "provider") requireContract(config?.host && release.id === `provider.${config.host}`, "capability_provider_invalid");
      if (component.type === "managed-skills") requireContract(config?.skills?.length, "capability_skills_invalid");
      if (["project-assets", "ocr-language"].includes(component.type) || component.type === "managed-data" && config?.asset) requireContract(config?.asset && release.assets.some(asset => asset.path === config.asset), "capability_asset_missing");
      if (component.type === "project-assets") requireContract(config?.destination?.startsWith("law/") || config?.destination?.startsWith("packages/"), "capability_asset_path_invalid");
      if (component.type === "ocr-language") requireContract(config?.language && config.locale && release.category === "ocr-language", "ocr_language_invalid");
      if (component.type === "node-handler") requireContract(release.id === "medical.il-disability" && config?.handler === "medical-source-extractor" && config.asset?.endsWith(".js") && release.assets.some(asset => asset.path === config.asset), "capability_handler_unsupported");
    }
  }
  private async apply(release: CapabilityRelease, cache: string, operationId: string, recordEffect?: (effect: string) => Promise<void>): Promise<{ restartRequired: boolean; externalEffects: string[]; pendingProvider?: AgentHost; failure?: InstallationFailure }> {
    // Manager invokes a handler once per component; make each release application idempotent.
    const state = await readProjectCapabilities(this.options.project);
    const receiptPath = join(this.options.project, ".editorlm", "state", "capability-transactions", `${operationId}.json`);
    await fs.mkdir(dirname(receiptPath), { recursive: true });
    let receipt: { before: typeof state; after: typeof state; beforeInitialized?: boolean; ocrBefore?: string | null; ocrAfter?: string } = { before: structuredClone(state), after: structuredClone(state), beforeInitialized: Boolean(await readProjectSettings(this.options.project)) };
    try { receipt = JSON.parse(await fs.readFile(receiptPath, "utf8")); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await atomicReplace(receiptPath, JSON.stringify(receipt));
    const effects: string[] = [];
    const operation = await this.manager.status(operationId);
    for (const component of release.components) {
      const config = component.config!;
      if (component.type === "provider") {
        // Retry transactions have no setup preamble. Publish the selected host
        // and its stubs before its project-bound registration is attempted.
        if (!state.hosts.includes(config.host!)) {
          state.hosts.push(config.host!);
          receipt.after = structuredClone(state);
          await atomicReplace(receiptPath, JSON.stringify(receipt));
          await writeProjectCapabilities(this.options.project, state);
          await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project));
        }
        await recordEffect?.(`provider:${config.host}:installation-or-configuration-started;external-extension-may-be-retained`);
        try { await this.options.installHost(config.host!); }
        catch (error) {
          // Only an explicitly classified extension-install/reload failure is
          // recoverable. Integrity, registration ownership and unknown failures
          // still trigger normal transaction rollback.
          if (!(error instanceof CapabilityContractError) || !["provider_installation_pending", "copilot_unavailable"].includes(error.code)) throw error;
          if (!receipt.before.enabled[`provider.${config.host}`]) state.hosts = state.hosts.filter(host => host !== config.host);
          state.lastOperationId = operationId;
          state.pendingReload = true;
          receipt.after = structuredClone(state);
          await atomicReplace(receiptPath, JSON.stringify(receipt));
          await writeProjectCapabilities(this.options.project, state);
          await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project));
          return { restartRequired: true, externalEffects: effects, pendingProvider: config.host, failure: installationFailure(error, "applying") };
        }
        effects.push(`provider:${config.host}:configured-native-approval-pending`);
        if (!state.hosts.includes(config.host!)) state.hosts.push(config.host!);
      }
      if (component.type === "project-assets" || component.type === "ocr-language") {
        const asset = release.assets.find(asset => asset.path === config.asset)!;
        const bytes = await fs.readFile(join(cache, ...asset.path.split("/")));
        const result = await installOwnedAsset(component.type === "ocr-language" ? this.options.tessdata : this.options.project,
          component.type === "ocr-language" ? `${config.language}.traineddata` : `.editorlm/${config.destination!}`, bytes,
          { packageId: release.id, version: release.version, sha256: asset.sha256 }, operation.mode === "repair", operationId);
        if (result.backup) effects.push(`asset-backup:${result.backup}`);
        if (component.type === "ocr-language") {
          const languagePath = await safeAssetTarget(this.options.tessdata, "editorlm-languages.json");
          const previous = await fs.readFile(languagePath, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
          const languages: { schemaVersion: number; languages: Record<string, unknown> } = previous === null ? { schemaVersion: 1, languages: {} } : JSON.parse(previous);
          requireContract(languages.schemaVersion === 1, "ocr_language_invalid");
          languages.languages[config.language!] = { sha256: asset.sha256, version: release.version, packageId: release.id };
          if (receipt.ocrBefore === undefined) receipt.ocrBefore = previous;
          receipt.ocrAfter = JSON.stringify(languages);
          await atomicReplace(receiptPath, JSON.stringify(receipt));
          await atomicReplace(languagePath, receipt.ocrAfter);
          await this.options.verifyOcrLanguage?.(config.language!);
        }
      }
    }
    if (release.category !== "ocr-language") {
      state.enabled[release.id] = { version: release.version, enabledAt: new Date().toISOString(), operationId, skills: release.components.flatMap(component => component.config?.skills ?? []) };
      state.pendingReload = true;
      state.lastOperationId = operationId;
      receipt.after = structuredClone(state);
      await atomicReplace(receiptPath, JSON.stringify(receipt));
      await writeProjectCapabilities(this.options.project, state);
      await refreshManagedProjectAssets(this.options.project, await readProjectLayoutVersion(this.options.project));
      await this.options.syncHosts?.();
    }
    return { restartRequired: release.category !== "ocr-language", externalEffects: effects };
  }
}
