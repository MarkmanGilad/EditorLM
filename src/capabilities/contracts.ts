import { isAgentHost, type AgentHost } from "../core/agentHosts.js";
/** Versioned release contract. This module deliberately has no VS Code or network dependency. */
export type CapabilityCategory = "core" | "provider" | "expertise" | "ocr-language";

export interface CapabilityRelease {
  schemaVersion: 1;
  keyId: string;
  id: string;
  version: string;
  category: CapabilityCategory;
  minimumClientVersion: string;
  defaultLocale: string;
  locales: Record<string, { title: string; description: string }>;
  targets: { os: "win32" | "darwin" | "linux"; arch: "x64" | "arm64" }[];
  dependencies: { id: string; version: string }[];
  components: { type: "managed-skills" | "managed-data" | "project-assets" | "provider" | "node-handler" | "ocr-language"; handlerVersion: 1;
    config?: { host?: AgentHost; locale?: string; language?: string; asset?: string; destination?: string; sourcePath?: string;
      skills?: { name: string; description: string }[]; handler?: string } }[];
  assets: { path: string; size: number; sha256: string }[];
}

export interface SignedCapabilityRelease {
  schemaVersion: 1;
  keyId: string;
  payloadBase64: string;
  sha256: string;
  signatureBase64: string;
}

/** First client that accepts the shared, data-only core on desktop and cloud. */
export const sharedCoreMinimumClientVersion = "2.7.9";
/** Published platform-specific cores are immutable; all later core publications are shared. */
export const lastPlatformCoreVersion = "2.3.7";
export const sharedCoreTargets: CapabilityRelease["targets"] = [
  { os: "win32", arch: "x64" }, { os: "darwin", arch: "arm64" },
  { os: "darwin", arch: "x64" }, { os: "linux", arch: "x64" },
];

export function isSharedCoreRelease(release: CapabilityRelease): boolean {
  return release.id === "editorlm.core" && release.category === "core" && !release.assets.length && !release.dependencies.length
    && release.components.length === 1 && release.components[0].type === "managed-skills" && release.components[0].handlerVersion === 1
    && compareVersions(release.minimumClientVersion, sharedCoreMinimumClientVersion) >= 0
    && release.targets.length === sharedCoreTargets.length
    && sharedCoreTargets.every(target => release.targets.some(item => item.os === target.os && item.arch === target.arch));
}

export class CapabilityContractError extends Error {
  constructor(readonly code: string, options?: ErrorOptions) {
    super(code, options);
    this.name = "CapabilityContractError";
  }
}

export function requireContract(condition: unknown, code = "capability_manifest_invalid"): asserts condition {
  if (!condition) throw new CapabilityContractError(code);
}

export function record(value: unknown): asserts value is Record<string, unknown> {
  requireContract(value !== null && typeof value === "object" && !Array.isArray(value));
}

function text(value: unknown, max = 256): asserts value is string {
  requireContract(typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value));
}

export function isCapabilityId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u.test(value);
}

export function versionParts(value: unknown): number[] {
  requireContract(typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(value));
  const parts = value.split(".").map(Number);
  requireContract(parts.every(Number.isSafeInteger));
  return parts;
}

export function compareVersions(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

/** Portable paths only: reject Windows aliases even while validating on macOS. */
export function validateAssetPath(value: unknown): asserts value is string {
  text(value, 512);
  requireContract(!/[\\:<>"|?*%]/u.test(value), "capability_asset_path_invalid");
  const segments = value.split("/");
  requireContract(segments.every(segment => segment.length > 0 && segment !== "." && segment !== ".."
    && !/[. ]$/u.test(segment) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment)), "capability_asset_path_invalid");
}

export function validateRelease(value: unknown): CapabilityRelease {
  record(value);
  requireContract(value.schemaVersion === 1, "capability_schema_unsupported");
  text(value.keyId);
  requireContract(isCapabilityId(value.id));
  versionParts(value.version);
  versionParts(value.minimumClientVersion);
  requireContract(["core", "provider", "expertise", "ocr-language"].includes(String(value.category)));
  requireContract(value.category !== "core" || value.id === "editorlm.core");
  requireContract(value.id !== "editorlm.core" || value.category === "core");
  text(value.defaultLocale);
  record(value.locales);
  requireContract(Object.hasOwn(value.locales, value.defaultLocale));
  requireContract(Object.keys(value.locales).length <= 200);
  for (const [locale, label] of Object.entries(value.locales)) {
    requireContract(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(locale));
    record(label);
    text(label.title);
    text(label.description, 2000);
  }
  requireContract(Array.isArray(value.targets) && value.targets.length > 0 && value.targets.length <= 4);
  const targets = new Set<string>();
  for (const target of value.targets) {
    record(target);
    requireContract(["win32", "darwin", "linux"].includes(String(target.os)) && ["x64", "arm64"].includes(String(target.arch)));
    const identity = `${target.os}/${target.arch}`;
    requireContract(!targets.has(identity));
    targets.add(identity);
  }
  requireContract(Array.isArray(value.dependencies) && value.dependencies.length <= 100);
  const dependencies = new Set<string>();
  for (const dependency of value.dependencies) {
    record(dependency);
    requireContract(isCapabilityId(dependency.id) && !dependencies.has(dependency.id));
    versionParts(dependency.version);
    dependencies.add(dependency.id);
  }
  requireContract(Array.isArray(value.components) && value.components.length <= 100);
  for (const component of value.components) {
    record(component);
    requireContract(["managed-skills", "managed-data", "project-assets", "provider", "node-handler", "ocr-language"].includes(String(component.type))
      && component.handlerVersion === 1, "capability_handler_unsupported");
    if (component.config !== undefined) {
      record(component.config);
      const config = component.config;
      requireContract(Object.keys(config).every(key => ["host", "locale", "language", "asset", "destination", "sourcePath", "skills", "handler"].includes(key)));
      if (config.host !== undefined) requireContract(isAgentHost(String(config.host)));
      if (config.locale !== undefined) { text(config.locale, 32); requireContract(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(config.locale)); }
      if (config.language !== undefined) requireContract(typeof config.language === "string" && /^[a-z]{3}(?:_[a-z]{3,8})?$/.test(config.language));
      if (config.asset !== undefined) validateAssetPath(config.asset);
      if (config.destination !== undefined) validateAssetPath(config.destination);
      if (config.sourcePath !== undefined) { validateAssetPath(config.sourcePath); requireContract(String(config.sourcePath).startsWith("sources/"), "capability_source_path_invalid"); }
      if (config.handler !== undefined) requireContract(isCapabilityId(config.handler));
      if (config.skills !== undefined) {
        requireContract(Array.isArray(config.skills) && config.skills.length <= 100);
        for (const skill of config.skills) {
          record(skill); requireContract(typeof skill.name === "string" && /^editorlm-[a-z0-9-]{1,54}$/.test(skill.name)); text(skill.description, 2000);
        }
      }
    }
  }
  requireContract(Array.isArray(value.assets) && value.assets.length <= 10000);
  const paths = new Set<string>();
  let totalSize = 0;
  for (const asset of value.assets) {
    record(asset);
    validateAssetPath(asset.path);
    const normalized = asset.path.normalize("NFC").toLowerCase();
    requireContract(!paths.has(normalized), "capability_asset_path_collision");
    paths.add(normalized);
    requireContract(typeof asset.size === "number" && Number.isSafeInteger(asset.size) && asset.size >= 0);
    totalSize += asset.size;
    requireContract(Number.isSafeInteger(totalSize));
    requireContract(typeof asset.sha256 === "string" && /^[a-f0-9]{64}$/u.test(asset.sha256));
  }
  for (const path of paths) {
    const segments = path.split("/");
    for (let length = 1; length < segments.length; length++) {
      requireContract(!paths.has(segments.slice(0, length).join("/")), "capability_asset_path_collision");
    }
  }
  for (const component of value.components) {
    const config = component.config as Record<string, unknown> | undefined;
    const fields: Record<string, string[]> = {
      "managed-skills": ["skills"], "managed-data": ["asset"], provider: ["host"],
      "project-assets": ["asset", "destination", "sourcePath"], "node-handler": ["asset", "handler"], "ocr-language": ["asset", "language", "locale"],
    };
    requireContract(config !== undefined || component.type === "managed-data", "capability_component_config_invalid");
    if (!config) continue;
    requireContract(Object.keys(config).every(key => fields[String(component.type)].includes(key)), "capability_component_config_invalid");
    if (component.type !== "managed-data") requireContract(fields[String(component.type)].filter(key => key !== "sourcePath").every(key => config[key] !== undefined), "capability_component_config_invalid");
    if (config.asset !== undefined) requireContract(value.assets.some(asset => asset.path === config.asset), "capability_asset_missing");
    if (component.type === "managed-skills") {
      const skills = config.skills as { name: string }[];
      requireContract(skills.length > 0 && new Set(skills.map(skill => skill.name)).size === skills.length, "capability_skills_invalid");
    }
    if (component.type === "provider") requireContract(value.category === "provider" && value.id === `provider.${config.host}`, "capability_provider_invalid");
    if (component.type === "ocr-language") requireContract(value.category === "ocr-language", "ocr_language_invalid");
  }
  const release = value as unknown as CapabilityRelease;
  // Mixed native packages remain forbidden. Only the asset-free shared core is portable.
  requireContract(!release.targets.some(target => target.os === "linux")
    || release.targets.every(target => target.os === "linux") || isSharedCoreRelease(release), "capability_platform_mixed");
  return release;
}

/** Labels are data: UI callers must escape them, not insert them as HTML. */
export function capabilityLabel(release: CapabilityRelease, locale: string): { title: string; description: string } {
  const available = Object.keys(release.locales);
  const exact = available.find(key => key.toLowerCase() === locale.toLowerCase());
  const base = available.find(key => key.toLowerCase() === locale.split("-")[0].toLowerCase());
  return release.locales[exact ?? base ?? release.defaultLocale];
}
