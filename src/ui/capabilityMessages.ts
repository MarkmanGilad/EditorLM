import { agentHosts, agentHostIds, copilotAgentHost, isAgentHost } from "../core/agentHosts.js";
import type { AgentHost } from "../capabilities/projectState.js";
import type { CapabilitySetupSelection } from "../capabilities/manager.js";
import { capabilityLabel, type CapabilityRelease } from "../capabilities/contracts.js";
import { isLocale, type InterfaceLocale } from "./interfaceLocale.js";
import { scanLanguageName, setupLanguageName, setupText, type SetupMessageKey } from "./setupMessages.js";
import { setupErrorText } from "./setupErrors.js";

const diagnostics: Record<string, string> = {
  capability_dependency_conflict: "The requested package versions are incompatible. Contact EditorLM support to resolve package compatibility before retrying.",
  copilot_mcp_provider_unavailable: "This VS Code version cannot register the EditorLM Copilot server. Update VS Code or choose another assistant.",
  node_runtime_unavailable: "EditorLM could not find a working local Node.js runtime with SQLite support. See Installation details.",
  capability_release_revoked: "This package version was revoked. Refresh the catalog for an available version.",
  medical_source_identity_unavailable: "EditorLM could not verify the medical committees package installed in this project. Open Settings in the EditorLM panel, expand Reinstall, and click Reinstall to repair the installed packages. Then reopen the project.",
  medical_source_integrity_invalid: "The medical committees package in this project contains a regulations file that does not match the verified package. Open Settings in the EditorLM panel, expand Reinstall, and click Reinstall to repair the installed packages. Then reopen the project.",
  medical_source_registration_failed: "The regulations could not be registered under sources/regulations. Retry setup.",
  medical_source_collision: "Existing files occupy both regulation source names. Preserve or rename them, then retry setup.",
  capability_core_downgrade_blocked: "The available package would replace a newer shared project version. No changes were applied. Contact EditorLM support.",
  capability_core_equivalence_unavailable: "No authorized core package with matching skill declarations is available for this computer. Update EditorLM or contact support; project files are preserved.",
  capability_skill_collision: "A skill name conflicts with another package. Review the conflict before retrying.",
  claude_router_collision: "CLAUDE.md contains user changes. Move reusable instructions into user Skills/ or restore the managed file, then retry.",
  codex_router_collision: "AGENTS.md contains user changes. Move reusable instructions into user Skills/ or restore the managed file, then retry.",
  capability_skill_declaration_mismatch: "The signed core skill declaration does not match the bundled envelopes. Update or repair EditorLM.",
  managed_skill_manifest_missing: "Managed skill ownership data is missing. Run Repair before changing packages.",
  codex_mcp_ownership_conflict: "Codex: EditorLM could not safely update its existing tool connection (MCP) in config.toml. Its ownership record is missing or does not match. Existing settings were preserved. This is not a Codex sign-in error. Ask EditorLM support to review the existing connection before retrying.",
  claude_mcp_registration_collision: "The project's .mcp.json contains a different EditorLM entry. Preserve it and resolve the collision before retrying.",
  claude_mcp_recovery_conflict: "Claude registration changed during recovery. Review .mcp.json locally, then retry.",
  claude_mcp_concurrent_edit: "The project's .mcp.json changed during setup. Review the file and retry.",
  claude_mcp_unsafe_file: "EditorLM refused an unsafe or linked Claude configuration file.",
  claude_mcp_receipt_invalid: "Claude registration ownership data is damaged. Review the local project state before repair.",
  codex_mcp_recovery_conflict: "Codex registration changed during recovery. Review the Codex config locally, then retry.",
  codex_mcp_concurrent_edit: "The Codex configuration changed during setup. Review it and retry.",
  codex_mcp_receipt_invalid: "Codex registration ownership data is damaged. Review the local registration state before repair.",
  editorlm_registration_busy: "Another EditorLM registration change is running. Wait, or use repair after a crashed process.",
  registration_inventory_invalid: "EditorLM registration ownership data is invalid. Preserve it and contact support before resetting registrations.",
};

/** Never display arbitrary exception text in the setup surface. */
export function capabilityMessage(code: unknown, locale: string): string {
  const key = typeof code === "string" ? code : code instanceof Error ? code.message : "";
  if (key.includes("\n")) return [...new Set(key.split("\n").map(item => capabilityMessage(item, locale)))].join("\n\n");
  const check = /^setup_check:([^:]+):(extension|configuration|runtime|timeout|initialize|tools|bridge|launcher)$/.exec(key);
  if (check && isAgentHost(check[1])) {
    const reason: Record<string, string> = {
      extension: "The VS Code extension is not installed or is not available in this window.",
      configuration: "The saved EditorLM MCP configuration is missing, changed, or does not match this installation. Existing settings were preserved.",
      launcher: "The EditorLM launcher for Claude could not start or complete its connection. On Windows, organizational PowerShell policy or endpoint protection may block it. Ask your administrator to permit the EditorLM launcher; do not disable security controls. Switching skill delivery to MCP does not bypass this launcher.",
      runtime: "The local EditorLM MCP runtime could not start. Its executable or required files may be missing.",
      timeout: "The local MCP check did not respond within 15 seconds.",
      initialize: "The local MCP server did not return a valid initialization response.",
      tools: "The local MCP server did not return all expected EditorLM tools.",
      bridge: "The local MCP server could not verify access to this project's EditorLM extension bridge.",
    };
    const details = `${agentHosts[check[1]].label}: ${reason[check[2]]} This is a local setup check, not an assistant sign-in check. Choose Check setup again to repeat the check; signing out will not fix it.`;
    if (locale === "en" || locale === "he" || !isLocale(locale)) return details;
    return `${setupErrorText(locale, "capability_setup_check_failed")}\n\u2066${details}\u2069`;
  }
  const aliases: Record<string, string> = {
    entitlement_required: "skill_entitlement_required", rate_limited: "skill_rate_limited", unauthenticated: "capability_account_unavailable",
  };
  const alias = Object.hasOwn(aliases, key) ? aliases[key] : key;
  if (Object.hasOwn(diagnostics, alias)) return diagnostics[alias];
  return setupErrorText(locale, alias) ?? setupErrorText(locale, "capability_installation_failed")!;
}

export function capabilityEffectMessage(effect: string, _locale: string): string {
  const id = agentHostIds.find(host => effect.startsWith(`provider:${host}:`));
  const host = id === undefined ? undefined : agentHosts[id].label;
  if (host && effect.includes(":configured-native-approval-pending")) return `${host}: EditorLM tool configuration was written during installation.`;
  if (host && effect.includes(":installation-or-configuration-started")) return `${host}: extension installation or tool configuration was started. This is a historical installation step, not the final check result.`;
  if (host && effect.endsWith(":disabled-in-project")) return `${host}: EditorLM tools were disabled for this project only; the extension was not uninstalled.`;
  if (effect.startsWith("asset-backup:")) return "EditorLM: a temporary local backup of managed files was created.";
  if (effect === "assets-and-installed-provider-extensions-retained") return "EditorLM: local package files and installed agent extensions were kept.";
  if (effect === "managed-rollback-requires-repair") return "EditorLM: automatic recovery could not finish. Some setup changes may remain. Preserve existing settings and ask EditorLM support to repair this installation.";
  if (effect === "managed-asset-cleanup-pending") return "EditorLM: temporary backup cleanup remains pending for repair.";
  return "EditorLM: an additional setup change was recorded in the local installation log.";
}

export function hostConsentText(hosts: AgentHost[], locale: string): string {
  const consent = {
    GitHub: locale === "he" ? "אני מאשר לחבר את כלי EditorLM ל־GitHub Copilot. תוכן שהסוכן קורא נשלח למודל דרך GitHub Copilot, והחיוב והמגבלות הם לפי המנוי שלי."
      : "I agree to connect EditorLM tools to GitHub Copilot. Content the agent reads is sent to the model through GitHub Copilot; charges and limits follow my subscription.",
    ChatGPT: locale === "he" ? "אני מאשר לחבר את כלי EditorLM ל־Codex. הוא משתמש בחשבון ChatGPT שלי ובמגבלות התוכנית שלי, ויבקש גם אישור חיבור משלו."
      : "I agree to connect EditorLM tools to Codex. It uses my ChatGPT account and plan limits, and will also ask for its own connection approval.",
    Claude: locale === "he" ? "אני מאשר לחבר את כלי EditorLM ל־Claude Code ב־VS Code. הוא משתמש בחשבון Claude שלי ובמגבלות התוכנית שלי, ויבקש גם אישור חיבור משלו."
      : "I agree to connect EditorLM tools to Claude Code in VS Code. It uses my Claude account and plan limits, and will also ask for its own connection approval.",
  };
  const approved = hosts.map(host => consent[agentHosts[host].account]).join("\n\n");
  if (!approved || locale === "he" || locale === "en") return approved;
  // Keep complete existing consent in English until another wording is approved.
  // Native text-only dialogs have no lang/dir markup. Unicode isolates reset
  // at a paragraph boundary, so give each approved paragraph its own pair.
  const paragraphs = approved.split("\n\n").map(text => "\u2066" + text + "\u2069");
  return setupText(locale, "approvalInEnglish") + "\n" + paragraphs.join("\n\n");
}

export function assistantProgressText(step: string, percent: number | undefined, language: InterfaceLocale | boolean): string {
  const locale = typeof language === "boolean" ? (language ? "he" : "en") : language;
  const t = (key: SetupMessageKey) => setupText(locale, key);
  switch (step) {
    case "audio": case "waiting": case "connecting": case "retrying": case "verifying": return t(step);
    case "downloading": case "retry-download": case "extracting": {
      const text = t(step === "retry-download" ? "retryDownload" : step);
      if (percent === undefined || !Number.isInteger(percent) || percent < 0 || percent > 100) return text;
      const value = (percent / 100).toLocaleString(locale, { style: "percent" });
      return `${text} ${value}`;
    }
    default: return t("installing");
  }
}

/** Keep consent visible; exact versions and byte counts are optional detail. */
export function setupConfirmationText(plan: { releases: CapabilityRelease[]; totalBytes: number }, project: string, hosts: AgentHost[], requestedLocale: string, setup?: CapabilitySetupSelection, catalog: CapabilityRelease[] = []): { summary: string; details: string; englishApprovalFrom?: number } {
  const locale = isLocale(requestedLocale) ? requestedLocale : "en";
  const t = (key: SetupMessageKey) => setupText(locale, key);
  const title = (release: CapabilityRelease) => {
    if (release.id === "medical.il-disability" && !release.locales[locale]) return t("medicalTitle");
    if (!release.locales[locale] && release.locales.en) return release.locales.en.title;
    return capabilityLabel(release, locale).title;
  };
  const active = plan.releases.map(release => "• " + title(release)).join("\n");
  const sections: string[] = [];
  if (setup?.partialSettingsSha256) sections.push(t("partialConfirmation"));
  sections.push(setup?.replace ? `${t("activeAfter")}:\n${active}` : active);
  if (setup?.replace) {
    const removed = Object.keys(setup.replace.project.enabled).filter(id => !plan.releases.some(release => release.id === id));
    const removedTitles = removed.map(id => {
      const release = catalog.find(item => item.id === id);
      return release ? title(release) : agentHostIds.map(host => agentHosts[host]).find(host => host.providerId === id)?.label ?? id;
    });
    sections.push(`${t("turnOff")}:\n${removedTitles.length ? removedTitles.map(item => "• " + item).join("\n") : t("none")}`);
  }
  if (setup) {
    const ocr = setup.settings.ocrLanguages ?? [];
    const hint = ocr.length === 1 ? scanLanguageName(locale, ocr[0]) : t("automatic");
    sections.push([
      `${t("conversation")}: ${setupLanguageName(locale, setup.settings.conversation)}`,
      `${t("artifact")}: ${setupLanguageName(locale, setup.settings.artifact)}`,
      `${t("scanLanguages")}: ${hint}`,
      ...(setup.replace ? [t("kept")] : []),
    ].join("\n"));
  }
  const size = plan.totalBytes === 0 ? t("noPackages")
    : `${(plan.totalBytes / 1_000_000).toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB`;
  const selected = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  const addingAssistant = process.env.EDITORLM_DESKTOP_SESSION_FILE && selected &&
    (setup?.hosts ?? hosts).some(host => host !== copilotAgentHost && !selected.split(",").includes(agentHosts[host].extensionId.toLowerCase()));
  const download = addingAssistant && plan.totalBytes === 0 ? t("largeAgents")
    : `${t("packageDownload")}: ${size}\n${t("extraData")}`;
  sections.push(`${t("projectFolder")}: \u2066${project}\u2069\n${download}`);
  const englishApproval = hosts.length && locale !== "he" && locale !== "en" ? hostConsentText(hosts, "en") : "";
  if (hosts.length) sections.push(englishApproval ? t("approvalInEnglish") : hostConsentText(hosts, locale));
  // Include the complete approved text in the fallback string. A trusted offset
  // lets the webview mark it up without parsing user paths or catalog titles.
  const summary = sections.join("\n\n");
  return {
    summary: englishApproval ? summary + "\n\n" + englishApproval : summary,
    ...(englishApproval ? { englishApprovalFrom: summary.length + 2 } : {}),
    details: plan.releases.map(release => `${release.id} · ${release.version}`).join("\n") +
      `\n${addingAssistant ? t("packagesOnly") + " · " : ""}${plan.totalBytes.toLocaleString(locale)} ${t("bytes")}`,
  };
}
