import { agentHosts, agentHostIds, isAgentHostList, hostAvailableOnPlatform } from "../core/agentHosts.js";
import { projectLanguage } from "../core/languages.js";
import { isCapabilityId, requireContract, type CapabilityRelease } from "./contracts.js";
import type { AgentHost } from "./projectState.js";
import { isAbsolute, resolve } from "node:path";

export interface PendingCapabilitySetup {
  schemaVersion: 1;
  accountSubject: string;
  createdAt: number;
  locale: "en" | "he";
  ids: string[];
  hosts: AgentHost[];
  conversation: string;
  artifact: string;
  targetProject?: string;
}

const lifetimeMs = 2 * 60 * 60 * 1000;

export function createPendingCapabilitySetup(input: Omit<PendingCapabilitySetup, "schemaVersion" | "createdAt">, now = Date.now()): PendingCapabilitySetup {
  requireContract(typeof input.accountSubject === "string" && input.accountSubject.length > 0 && input.accountSubject.length <= 500, "capability_account_unavailable");
  requireContract(input.locale === "en" || input.locale === "he", "capability_request_invalid");
  requireContract(Array.isArray(input.ids) && input.ids.length > 0 && input.ids.length <= 100 && input.ids.every(isCapabilityId), "capability_request_invalid");
  requireContract(isAgentHostList(input.hosts, { allowEmpty: false, duplicates: "reject", maxLength: agentHostIds.length }), "capability_provider_required");
  requireContract(input.hosts.every(host => input.ids.includes(agentHosts[host].providerId)), "capability_provider_required");
  requireContract(Number.isFinite(now) && now >= 0, "capability_request_invalid");
  requireContract(input.targetProject === undefined || typeof input.targetProject === "string" && isAbsolute(input.targetProject), "capability_request_invalid");
  return { schemaVersion: 1, accountSubject: input.accountSubject, createdAt: now, locale: input.locale,
    ...(input.targetProject ? { targetProject: resolve(input.targetProject) } : {}),
    ids: [...new Set(input.ids)], hosts: [...input.hosts], conversation: projectLanguage(input.conversation), artifact: projectLanguage(input.artifact) };
}

export function readPendingCapabilitySetup(value: unknown, accountSubject: string, now = Date.now()): PendingCapabilitySetup | undefined {
  const draft = value as PendingCapabilitySetup;
  if (draft?.schemaVersion !== 1 || draft.accountSubject !== accountSubject || !Number.isFinite(draft.createdAt) ||
    draft.createdAt > now || now - draft.createdAt > lifetimeMs) return undefined;
  try {
    return createPendingCapabilitySetup({ accountSubject: draft.accountSubject, locale: draft.locale, ids: draft.ids,
      hosts: draft.hosts, conversation: draft.conversation, artifact: draft.artifact, targetProject: draft.targetProject }, draft.createdAt);
  } catch { return undefined; }
}

export function pendingSetupMatchesProject(draft: PendingCapabilitySetup, project: string | undefined): boolean {
  const key = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
  return draft.targetProject === undefined || project !== undefined && key(draft.targetProject) === key(project);
}

/** Only a current, explicitly targeted first-run draft can skip the choices page. */
export function canReviewPendingSetup(draft: PendingCapabilitySetup | undefined, project: string | undefined,
  firstRun: boolean, catalog: CapabilityRelease[], platform = process.platform): boolean {
  if (!draft || !firstRun || !draft.targetProject || !pendingSetupMatchesProject(draft, project)) return false;
  requireContract(draft.ids.every(id => catalog.some(release => release.id === id))
    && draft.hosts.every(host => hostAvailableOnPlatform(host, platform)), "capability_setup_selection_unavailable");
  return true;
}
