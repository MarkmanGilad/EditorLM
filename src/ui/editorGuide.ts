import { homeText } from "./homeMessages.js";
import { agentHosts, agentHostIds, type AgentHost } from "../core/agentHosts.js";

/** Static orientation; agents own all document-workflow guidance. */
export function editorGuideHtml(locale = "en", settingsEnabled = true, hosts: readonly AgentHost[] = agentHostIds): string {
  const t = homeText.bind(null, locale);
  return `<section class="editor-guide" aria-label="${t("workingWith")}">
    <h2>${t("askAgent")}</h2>
    <p>${t("agentHint")}</p>
    <div class="buttons">${hosts.map(host => `<button data-command="guide-${agentHosts[host].commandSuffix.toLowerCase()}" dir="ltr">${agentHosts[host].label}</button>`).join("")}</div>
    <details><summary>${t("browserAssistant")}</summary>
      <p><strong dir="ltr">Codex:</strong> ${t("codexBrowser")}</p>
      <p><strong dir="ltr">Claude Code:</strong> ${t("claudeBrowser")}</p>
      <p>${t("assistantSession")}</p>
    </details>
    <p>${t("settingsHint")}</p>
    <div class="buttons"><button data-command="guide-open-folder">${t("openFolder")}</button><button data-command="open-setup"${settingsEnabled ? "" : " disabled"}>${t("editorLmSettings")}</button><button data-command="guide-editor-settings">${t("editorSettings")}</button></div>
  </section>`;
}

export const editorGuideStyles = `.editor-guide{margin:28px 0;padding:22px;border:1px solid var(--vscode-focusBorder);border-radius:8px;background:var(--vscode-textBlockQuote-background)}.editor-guide h2{margin:0 0 12px;font-size:26px}.editor-guide .buttons{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}`;
