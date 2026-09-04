import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export interface EditorLmUsageConsent {
  schemaVersion: 3;
  localToolsAccepted: true;
  editorLmTokenCostsAccepted: true;
  hosts: Partial<Record<"codex" | "claude-code", { accountAndToolsAccepted: true }>>;
}

export function editorLmApplicationDataRoot(
  platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  if (platform === "win32") {
    if (!environment.LOCALAPPDATA) throw new Error("LOCALAPPDATA is unavailable; EditorLM cannot store local state.");
    return environment.LOCALAPPDATA;
  }
  if (platform === "darwin") return join(home, "Library", "Application Support");
  return environment.XDG_DATA_HOME || join(home, ".local", "share");
}

export function defaultUsageConsentPath(applicationDataRoot = editorLmApplicationDataRoot()): string {
  return join(applicationDataRoot, "EditorLM", "state", "usage-consent.json");
}

export async function hasUsageConsent(consentPath = defaultUsageConsentPath()): Promise<boolean> {
  try {
    const value = JSON.parse(await readFile(consentPath, "utf8")) as Partial<EditorLmUsageConsent>;
    return value.schemaVersion === 3
      && value.localToolsAccepted === true
      && value.editorLmTokenCostsAccepted === true
      && typeof value.hosts === "object" && value.hosts !== null;
  } catch {
    return false;
  }
}

export async function acceptUsageConsent(consentPath = defaultUsageConsentPath()): Promise<void> {
  await mkdir(dirname(consentPath), { recursive: true });
  const temporaryPath = `${consentPath}.${randomUUID()}.tmp`;
  const consent: EditorLmUsageConsent = {
    schemaVersion: 3,
    localToolsAccepted: true,
    editorLmTokenCostsAccepted: true,
    hosts: {},
  };
  await writeFile(temporaryPath, `${JSON.stringify(consent, null, 2)}\n`, "utf8");
  await rename(temporaryPath, consentPath);
}

export async function missingHostConsent(hosts: ("codex" | "claude-code")[], consentPath = defaultUsageConsentPath()): Promise<("codex" | "claude-code")[]> {
  if (!await hasUsageConsent(consentPath)) return hosts;
  const value = JSON.parse(await readFile(consentPath, "utf8")) as EditorLmUsageConsent;
  return hosts.filter(host => value.hosts[host]?.accountAndToolsAccepted !== true);
}

/** Only called after trusted UI confirmation of these specific hosts. */
export async function acceptHostConsent(hosts: ("codex" | "claude-code")[], consentPath = defaultUsageConsentPath()): Promise<void> {
  if (!await hasUsageConsent(consentPath) || hosts.some(host => host !== "codex" && host !== "claude-code")) throw Error("capability_consent_required");
  const value = JSON.parse(await readFile(consentPath, "utf8")) as EditorLmUsageConsent;
  for (const host of hosts) value.hosts[host] = { accountAndToolsAccepted: true };
  const temporaryPath = `${consentPath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporaryPath, consentPath);
}
