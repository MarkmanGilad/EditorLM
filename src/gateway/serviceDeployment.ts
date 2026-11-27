import { join } from "node:path";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";

export type ServiceKind = "account" | "account-web" | "skills";
export interface ServiceDeployment {
  readonly name: "legacy" | "credits-new-azure";
  readonly id?: string;
  readonly ledgerUnit: "tokens" | "microcredits";
  readonly origins: Readonly<Record<ServiceKind, string>>;
  readonly publishableKey?: string;
}

const legacyProject = "kggaqypblwbpttlovtns";
const legacy: ServiceDeployment = Object.freeze({ name: "legacy", ledgerUnit: "tokens",
  origins: Object.freeze({ account: `https://${legacyProject}.supabase.co`, "account-web": "https://app.editorlm.com", skills: "https://skills.editorlm.com" }) });

function invalid(): never { throw Error("editorlm_service_deployment_invalid"); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: string[]): void {
  if (Object.keys(value).sort().join(",") !== [...expected].sort().join(",")) invalid();
}
function isolatedOrigin(value: unknown, accountApex = false): string {
  if (typeof value !== "string") return invalid();
  let url: URL;
  try { url = new URL(value); } catch { return invalid(); }
  const host = url.hostname;
  if (value !== `https://${host}` || host.length > 253 || !(host.endsWith(".editorlm.com") || accountApex && host === "editorlm.com")
    || host.split(".").some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
    || ["app.editorlm.com", "skills.editorlm.com", "www.editorlm.com", "cloud.editorlm.com", "test-cloud.editorlm.com",
      "workspaces.editorlm.com", "test-workspaces.editorlm.com"].includes(host)
    || host.endsWith(".workspaces.editorlm.com") || host.endsWith(".test-workspaces.editorlm.com")) invalid();
  return value;
}

/** Operator-owned guest configuration, never a project setting or API response. */
export function parseServiceDeployment(value: unknown): ServiceDeployment {
  const data = record(value);
  keys(data, ["schemaVersion", "target", "accountDeployment", "publishableKey", "skillsOrigin"]);
  const account = record(data.accountDeployment);
  keys(account, ["name", "projectRef", "origin", "ledgerUnit"]);
  if (data.schemaVersion !== 1 || data.target !== "dedicated-test" || account.name !== "credits-new-azure"
    || account.ledgerUnit !== "microcredits" || typeof account.projectRef !== "string"
    || !/^[a-z]{20}$/.test(account.projectRef) || account.projectRef === legacyProject
    || typeof data.publishableKey !== "string" || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(data.publishableKey)) invalid();
  const origin = isolatedOrigin(account.origin, true), skills = isolatedOrigin(data.skillsOrigin);
  if (origin === skills) invalid();
  return Object.freeze({ name: "credits-new-azure", id: `credits-new-azure:${account.projectRef}:${origin}`, ledgerUnit: "microcredits",
    publishableKey: data.publishableKey as string,
    origins: Object.freeze({ account: `https://${account.projectRef}.supabase.co`, "account-web": origin, skills }) });
}

function protectedJson(file: string): unknown | undefined {
  let descriptor: number;
  try { descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw Error("editorlm_service_deployment_invalid"); }
  try {
    const info = fstatSync(descriptor), parent = lstatSync("/etc/editorlm");
    if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o022) !== 0 || info.size > 4096
      || !parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== 0 || (parent.mode & 0o022) !== 0) invalid();
    return JSON.parse(readFileSync(descriptor, "utf8"));
  } catch { return invalid(); }
  finally { closeSync(descriptor); }
}

let selected: ServiceDeployment | undefined;
/** Freeze a process's credential destination. Operator changes require restart. */
export function serviceDeployment(): ServiceDeployment {
  if (selected) return selected;
  if (process.platform !== "linux") {
    // Only the installed extension image supplies destinations. Projects and
    // user settings cannot redirect credentials to another account service.
    const config = join(__dirname, "../../../desktop-service.json");
    try { return selected = parseServiceDeployment(JSON.parse(readFileSync(config, "utf8"))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !process.env.EDITORLM_DESKTOP_SESSION_FILE) return selected = legacy;
      return invalid();
    }
  }
  const marker = protectedJson("/etc/editorlm/deployment.json");
  const value = protectedJson("/etc/editorlm/service-deployment.json");
  if (marker !== undefined) {
    const checked = record(marker); keys(checked, ["target"]);
    if (checked.target !== "dedicated-test" || value === undefined) invalid();
  }
  return selected = value === undefined ? legacy : parseServiceDeployment(value);
}

export function accountWebOrigin(): string { return serviceDeployment().origins["account-web"]; }

/** Only the directory created on the account's first personal disk is eligible. */
export function isGeneratedCloudStarter(project: string, subject: string): boolean {
  if (project !== "/srv/editorlm/user/Documents/project1" || serviceDeployment().name !== "credits-new-azure") return false;
  const proof = protectedJson("/etc/editorlm/first-project.json") as {userId?: string; inode?: string; device?: string} | undefined;
  if (!proof || proof.userId !== subject || realpathSync(project) !== project) return false;
  const directory = lstatSync(project, { bigint: true });
  return directory.isDirectory() && proof.inode === String(directory.ino) && proof.device === String(directory.dev);
}
export function protectedAccountConfiguration(): { url: string; publishableKey: string; ledgerUnit: "microcredits" } | undefined {
  const target = serviceDeployment();
  return target.name === "credits-new-azure"
    ? { url: target.origins.account, publishableKey: target.publishableKey!, ledgerUnit: "microcredits" } : undefined;
}

export function parseOcrDeployment(value: unknown, target: ServiceDeployment): string {
  const data = record(value);
  keys(data, ["schemaVersion", "deploymentId", "origin"]);
  if (target.name !== "credits-new-azure" || !target.id || data.schemaVersion !== 1
    || data.deploymentId !== target.id) invalid();
  const origin = isolatedOrigin(data.origin);
  if (origin === "https://ocr.editorlm.com" || Object.values(target.origins).includes(origin)) invalid();
  return origin;
}

let selectedOcr: string | undefined;
/** No legacy/default OCR destination, and no project-controlled URL. A missing
 * protected OCR configuration prevents all OCR authentication/network calls. */
export function ocrServiceOrigin(): string {
  if (selectedOcr) return selectedOcr;
  const target = serviceDeployment();
  if (process.platform !== "linux") {
    const file = join(__dirname, "../../../desktop-ocr.json");
    try { return selectedOcr = parseOcrDeployment(JSON.parse(readFileSync(file, "utf8")), target); }
    catch { return invalid(); }
  }
  return selectedOcr = parseOcrDeployment(protectedJson("/etc/editorlm/ocr-deployment.json"), target);
}
