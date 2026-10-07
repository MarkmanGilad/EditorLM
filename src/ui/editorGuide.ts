/** Static orientation; agents own all document-workflow guidance. */
export function editorGuideHtml(locale = "en", settingsEnabled = true): string {
  const t = (en: string, he: string) => locale === "he" ? he : en;
  return `<section class="editor-guide" aria-label="${t("Working with EditorLM", "עבודה עם EditorLM")}">
    <h2>${t("Ask the agent how to continue", "שאל את הסוכן כיצד להמשיך")}</h2>
    <p>${t("Open your preferred assistant, sign in there if needed, and ask how to get started. You can also ask for help opening a folder or changing settings.", "פתח את הסוכן הרצוי, התחבר בו אם צריך, ושאל איך להתחיל. אפשר לבקש ממנו גם עזרה בפתיחת תיקייה או בשינוי הגדרות.")}</p>
    <div class="buttons"><button data-command="guide-codex" dir="ltr">Codex</button><button data-command="guide-claude" dir="ltr">Claude Code</button><button data-command="guide-copilot" dir="ltr">GitHub Copilot</button></div>
    <p>${t("You can change languages, selected assistants and optional packages in EditorLM Settings at any time.", "אפשר לשנות שפות, סוכנים נבחרים וחבילות נוספות בהגדרות EditorLM בכל עת.")}</p>
    <div class="buttons"><button data-command="open-setup"${settingsEnabled ? "" : " disabled"}>${t("EditorLM Settings", "הגדרות EditorLM")}</button><button data-command="guide-editor-settings">${t("Editor settings", "הגדרות העורך")}</button></div>
  </section>`;
}

export const editorGuideStyles = `.editor-guide{margin:28px 0;padding:22px;border:1px solid var(--vscode-focusBorder);border-radius:8px;background:var(--vscode-textBlockQuote-background)}.editor-guide h2{margin:0 0 12px;font-size:26px}.editor-guide .buttons{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}`;
