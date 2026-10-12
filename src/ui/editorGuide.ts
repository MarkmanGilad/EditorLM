import { agentHosts, agentHostIds, type AgentHost } from "../core/agentHosts.js";

/** Static orientation; agents own all document-workflow guidance. */
export function editorGuideHtml(locale = "en", settingsEnabled = true, hosts: readonly AgentHost[] = agentHostIds): string {
  const t = (en: string, he: string) => locale === "he" ? he : en;
  return `<section class="editor-guide" aria-label="${t("Working with EditorLM", "עבודה עם EditorLM")}">
    <h2>${t("Ask the agent how to continue", "שאל את הסוכן כיצד להמשיך")}</h2>
    <p>${t("Open your preferred assistant, sign in there if needed, and ask how to get started. You can also ask for help opening a folder or changing settings.", "פתח את הסוכן הרצוי, התחבר בו אם צריך, ושאל איך להתחיל. אפשר לבקש ממנו גם עזרה בפתיחת תיקייה או בשינוי הגדרות.")}</p>
    <div class="buttons">${hosts.map(host => `<button data-command="guide-${agentHosts[host].commandSuffix.toLowerCase()}" dir="ltr">${agentHosts[host].label}</button>`).join("")}</div>
    <details><summary>${t("Connecting an assistant from the browser editor", "התחברות לסוכן מתוך העורך בדפדפן")}</summary>
      <p><strong dir="ltr">Codex:</strong> ${t("Choose More options, then Use device code. Open the browser and enter the code shown in Codex. Keep the editor open until sign-in finishes.", "בחר More options ואז Use device code. פתח את הדפדפן והזן את הקוד שמופיע בקודקס. השאר את העורך פתוח עד לסיום ההתחברות.")}</p>
      <p><strong dir="ltr">Claude Code:</strong> ${t("Choose Claude.ai Subscription. Copy the link displayed inside the Claude panel and open it in a browser tab. Choose Authorize, then paste the returned code into the panel's manual code field and choose Continue.", "בחר Claude.ai Subscription. העתק את הקישור שמופיע בתוך פאנל קלוד ופתח אותו בלשונית בדפדפן. לחץ Authorize, הדבק את הקוד שקיבלת בשדה הקוד הידני בפאנל ולחץ Continue.")}</p>
      <p>${t("Your personal sign-in is saved in this environment until it expires or you sign out. You can use EditorLM without signing in to an assistant and connect later through its extension.", "ההתחברות האישית נשמרת בסביבה הזו עד שפג תוקפה או עד שתתנתק. אפשר להשתמש ב־EditorLM בלי להתחבר לסוכן, ולהתחבר בהמשך דרך התוסף שלו.")}</p>
    </details>
    <p>${t("You can change languages and optional packages in EditorLM Settings at any time.", "אפשר לשנות שפות וחבילות נוספות בהגדרות EditorLM בכל עת.")}</p>
    <div class="buttons"><button data-command="guide-open-folder">${t("Open a folder", "פתיחת תיקייה")}</button><button data-command="open-setup"${settingsEnabled ? "" : " disabled"}>${t("EditorLM Settings", "הגדרות EditorLM")}</button><button data-command="guide-editor-settings">${t("Editor settings", "הגדרות העורך")}</button></div>
  </section>`;
}

export const editorGuideStyles = `.editor-guide{margin:28px 0;padding:22px;border:1px solid var(--vscode-focusBorder);border-radius:8px;background:var(--vscode-textBlockQuote-background)}.editor-guide h2{margin:0 0 12px;font-size:26px}.editor-guide .buttons{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}`;
