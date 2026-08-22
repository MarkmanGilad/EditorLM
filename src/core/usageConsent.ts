import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export interface EditorLmUsageConsent {
  schemaVersion: 2;
  chatGptAccountAccepted: true;
  editorLmTokenCostsAccepted: true;
  codexToolsAccepted: true;
}

export function defaultUsageConsentPath(localAppData = process.env.LOCALAPPDATA): string {
  if (!localAppData) throw new Error("LOCALAPPDATA is unavailable; EditorLM cannot store usage consent.");
  return join(localAppData, "EditorLM", "state", "usage-consent.json");
}

export async function hasUsageConsent(consentPath = defaultUsageConsentPath()): Promise<boolean> {
  try {
    const value = JSON.parse(await readFile(consentPath, "utf8")) as Partial<EditorLmUsageConsent>;
    return value.schemaVersion === 2
      && value.chatGptAccountAccepted === true
      && value.editorLmTokenCostsAccepted === true
      && value.codexToolsAccepted === true;
  } catch {
    return false;
  }
}

export async function acceptUsageConsent(consentPath = defaultUsageConsentPath()): Promise<void> {
  await mkdir(dirname(consentPath), { recursive: true });
  const temporaryPath = `${consentPath}.${randomUUID()}.tmp`;
  const consent: EditorLmUsageConsent = {
    schemaVersion: 2,
    chatGptAccountAccepted: true,
    editorLmTokenCostsAccepted: true,
    codexToolsAccepted: true,
  };
  await writeFile(temporaryPath, `${JSON.stringify(consent, null, 2)}\n`, "utf8");
  await rename(temporaryPath, consentPath);
}
