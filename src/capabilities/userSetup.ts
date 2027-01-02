import { createHash } from "node:crypto";
import { agentHostIds, agentHosts } from "../core/agentHosts.js";
import { isLocale, type InterfaceLocale } from "../core/languages.js";
import { createPendingCapabilitySetup, type PendingCapabilitySetup } from "./setupDraft.js";
import { isCapabilityId, versionParts, requireContract } from "./contracts.js";

export interface UserSetup {
  schemaVersion: 1;
  accountSubject: string;
  locale: InterfaceLocale;
  ids: string[];
  hosts: PendingCapabilitySetup["hosts"];
  conversation: string;
  artifact: string;
  approval?: { digest: string; releases: { id: string; version: string }[] };
}
export interface SetupPreferenceStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}
export const userSetupKey = (subject: string) => "editorlm.userSetup." + createHash("sha256").update(subject).digest("hex");
// A display preference does not rewrite or reissue a package approval.
export function accountDisplayChoice(store: SetupPreferenceStore, subject: string): InterfaceLocale | undefined {
  if (!subject) return undefined;
  const choice = store.get(userSetupKey(subject) + ".display");
  return isLocale(choice) ? choice : undefined;
}
export function readAccountLocale(store: SetupPreferenceStore, subject: string): InterfaceLocale | undefined {
  if (!subject) return undefined;
  return accountDisplayChoice(store, subject) ?? readUserSetup(store.get(userSetupKey(subject)), subject)?.locale;
}

export async function saveAccountLocale(store: SetupPreferenceStore, subject: string, locale: InterfaceLocale): Promise<void> {
  requireContract(typeof subject === "string" && subject.length > 0 && subject.length <= 500, "capability_account_unavailable");
  requireContract(isLocale(locale), "capability_request_invalid");
  await store.update(userSetupKey(subject) + ".display", locale);
}

const selectionDigest = (value: UserSetup) => createHash("sha256").update(JSON.stringify([
  value.accountSubject, value.locale, [...value.ids].sort(), [...value.hosts].sort(), value.conversation, value.artifact,
])).digest("hex");

/** Compare a folder handoff to the current account choices. This does not
 * qualify a saved package approval, which always requires the original digest. */
export function matchesSavedSelection(saved: UserSetup | undefined, draft: PendingCapabilitySetup, display?: InterfaceLocale): boolean {
  return Boolean(saved && selectionDigest({ ...saved, locale: display ?? saved.locale }) === selectionDigest(draft));
}

export function createUserSetup(input: Omit<UserSetup, "schemaVersion" | "approval">): UserSetup {
  const draft = createPendingCapabilitySetup(input);
  requireContract(agentHostIds.every(host => draft.ids.includes(agentHosts[host].providerId) === draft.hosts.includes(host)), "capability_provider_required");
  return { schemaVersion: 1, accountSubject: draft.accountSubject, locale: draft.locale, ids: draft.ids,
    hosts: draft.hosts, conversation: draft.conversation, artifact: draft.artifact };
}
export function readUserSetup(value: unknown, subject: string): UserSetup | undefined {
  const data = value as UserSetup;
  if (data?.schemaVersion !== 1 || data.accountSubject !== subject) return undefined;
  try {
    const saved = createUserSetup(data);
    if (data.approval && data.approval.digest === selectionDigest(saved)) {
      requireContract(Array.isArray(data.approval.releases) && data.approval.releases.length > 0 && data.approval.releases.length <= 100);
      requireContract(new Set(data.approval.releases.map(item => item.id)).size === data.approval.releases.length);
      for (const item of data.approval.releases) { requireContract(isCapabilityId(item.id)); versionParts(item.version); }
      saved.approval = structuredClone(data.approval);
    }
    return saved;
  } catch { return undefined; }
}
export async function saveUserSetup(store: SetupPreferenceStore, input: Omit<UserSetup, "schemaVersion" | "approval">): Promise<UserSetup> {
  const saved = createUserSetup(input);
  const previous = readUserSetup(store.get(userSetupKey(saved.accountSubject)), saved.accountSubject);
  if (previous?.approval && selectionDigest(previous) === selectionDigest(saved)) saved.approval = previous.approval;
  await store.update(userSetupKey(saved.accountSubject), saved);
  return saved;
}
export async function approveUserSetup(store: SetupPreferenceStore, input: Omit<UserSetup, "schemaVersion" | "approval">,
  releases: { id: string; version: string }[]): Promise<void> {
  const saved = createUserSetup(input);
  saved.approval = { digest: selectionDigest(saved), releases: releases.map(({ id, version }) => ({ id, version })) };
  requireContract(readUserSetup(saved, saved.accountSubject), "capability_request_invalid");
  await store.update(userSetupKey(saved.accountSubject), saved);
}
export function canReuseUserSetupApproval(saved: UserSetup | undefined, input: Omit<UserSetup, "schemaVersion" | "approval">,
  releases: { id: string; version: string }[]): boolean {
  if (!saved?.approval || selectionDigest(saved) !== selectionDigest(createUserSetup(input))) return false;
  const canonical = (items: { id: string; version: string }[]) => JSON.stringify([...items].sort((a,b) => a.id.localeCompare(b.id)));
  return canonical(saved.approval.releases) === canonical(releases.map(({ id, version }) => ({ id, version })));
}
