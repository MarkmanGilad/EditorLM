import { randomBytes } from "node:crypto";
import { desktopHelpHtml } from "./desktopHelp.js";
import { editorGuideHtml, editorGuideStyles } from "./editorGuide.js";
import { agentHosts, type AgentHost } from "../core/agentHosts.js";
import { userGuideScript, userGuideStyles, userGuideTopicsHtml, type GuideImageSource } from "./userGuide.js";
export { helpPanelTitle, helpReportFallback } from "./helpMessages.js";

/** Help: getting started plus short illustrated topics. The agent, not this page, decides what to do next. */
export function gettingStartedHtml(locale: string, hosts: readonly AgentHost[] = [], images?: GuideImageSource): string {
  if (process.env.EDITORLM_DESKTOP_SESSION_FILE) return desktopHelpHtml(locale, hosts, images);
  const he = locale === "he", t = (en: string, hebrew: string) => he ? hebrew : en;
  const nonce = randomBytes(16).toString("base64");
  const guide = userGuideTopicsHtml(he ? "he" : "en", images);
  const agentButtons = hosts.map(host => `<button type="button" data-command="focus-agent" data-host="${host}">${t("Switch to", "מעבר ל־")} <bdi>${agentHosts[host].label}</bdi></button>`).join("");
  const folders = [
    ["sources/", t("Your original sources. Organize subfolders by subject or date if useful.", "המקורות המקוריים. אפשר לארגן תיקיות משנה לפי נושא או תאריך.")],
    ["sources/excluded/", t("Optional: documents kept out of processing and search. Move them out to use them later.", "רשות: מסמכים שמחוץ לעיבוד ולחיפוש. העבר אותם החוצה כדי להשתמש בהם בהמשך.")],
    ["sources/starter/", t("Optional: a starting document. Work on a copy, not the original.", "רשות: מסמך בסיס לכתיבה. עובדים על עותק, לא על המקור.")],
    ["sources/examples/", t("Optional: examples of the desired result or style; not evidence.", "רשות: דוגמאות לתוצאה או לסגנון הרצוי; אינן מקורות ראייתיים.")],
    ["sources/templates/", t("Optional: formatting templates; not evidence.", "רשות: תבניות עיצוב; אינן מקורות ראייתיים.")],
    ["work/", t("Your plans, drafts and finished documents belong here.", "כאן נשמרים תוכניות העבודה, הטיוטות והמסמכים המוגמרים.")],
    ["user Skills/", t("Optional: reusable personal instructions for the assistant. Starts empty.", "רשות: הנחיות אישיות לשימוש חוזר עם הסוכן. מתחילה ריקה.")],
  ];
  // The standard two-page Explorer symbol, kept inline so the guide works offline.
  const explorerIcon = `<svg class="explorer-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M13.5 1h-7l-.5.5V4H3.5l-.5.5v10l.5.5h7l.5-.5V12h2.5l.5-.5v-10l-.5-.5zM10 14H4V5h6v9zm3-3h-2V4.5l-.5-.5H7V2h6v9z"/></svg>`;
  return `<!doctype html><html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';${images ? ` img-src ${images.csp};` : ""} style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
  *{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:14px/1.6 var(--vscode-font-family)}
  main{max-width:1040px;margin:auto;padding:32px 24px}header{border-inline-start:4px solid var(--vscode-focusBorder);padding-inline-start:18px;margin-bottom:28px}
  h1{font-size:28px;margin:0 0 8px}h2{font-size:19px;margin:28px 0 12px}p{margin:8px 0}.hint{color:var(--vscode-descriptionForeground)}
  .explorer-notice{padding:20px;margin:20px 0;border:2px solid var(--vscode-focusBorder);border-radius:8px;background:var(--vscode-textBlockQuote-background)}
  .explorer-notice h2{display:flex;align-items:center;gap:12px;margin:0 0 10px;font-size:22px}.explorer-icon{width:24px;height:24px;flex:none}
  .explorer-notice button{display:inline-flex;align-items:center;gap:10px;margin:8px 0;font-size:17px;font-weight:700;max-width:100%}
  .navigation-buttons{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.navigation-buttons button{white-space:normal;text-align:start}.navigation-buttons bdi{white-space:nowrap}
  .shortcuts{display:flex;flex-wrap:wrap;gap:8px 24px}.shortcut{white-space:nowrap}kbd{font-family:var(--vscode-editor-font-family);font-weight:700}
  .setup-notice{padding:14px 18px;margin:16px 0;border:1px solid var(--vscode-focusBorder);border-radius:6px;background:var(--vscode-textBlockQuote-background)}
  .folders{list-style:none;padding:0}.folders li{padding:12px 0;border-bottom:1px solid var(--vscode-widget-border)}code{display:inline-block;direction:ltr;font-family:var(--vscode-editor-font-family);color:var(--vscode-textLink-foreground);font-weight:600}
  .steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;padding:0;list-style:none;counter-reset:step}.steps li{border:1px solid var(--vscode-widget-border);border-radius:8px;padding:14px;counter-increment:step}.steps li::before{content:counter(step);display:block;font-size:22px;font-weight:700;color:var(--vscode-textLink-foreground)}
  footer{margin-top:28px;border-top:1px solid var(--vscode-widget-border);padding-top:16px}button{font:inherit;padding:9px 18px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:0;border-radius:5px;cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
  ${editorGuideStyles}${userGuideStyles}${guide.css}
  .topic-title{font-size:24px;margin:0 0 8px}
  </style></head><body><main><div class="help-head"><p class="eyebrow">EditorLM</p><h1>${t("Help", "עזרה")}</h1><p class="hint">${t("Short topics with screenshots. For anything else, ask your assistant.", "נושאים קצרים עם צילומי מסך. לכל שאלה אחרת, שאל את הסוכן.")}</p>
    <button type="button" class="plain" data-command="credit-prices">${t("Transcription prices", "מחירון תמלול (באנגלית)")}</button></div>
  <nav class="topics" aria-label="${t("Help topics", "נושאי עזרה")}"><button type="button" class="topic" data-topic="start" aria-controls="topic-start" aria-pressed="true"><span class="num">1</span><strong>${t("Getting started", "תחילת העבודה")}</strong><small>${t("Where each file goes, and how to reach your assistant.", "היכן שמים כל קובץ, ואיך פונים לסוכן.")}</small><span class="count">${t("1 page", "דף אחד")}</span></button>${guide.tiles}</nav>
  <section class="topic-panel" id="topic-start" data-panel="start"><header><h2 class="topic-title">${t("Getting started with your sources", "תחילת העבודה עם המקורות")}</h2><section class="explorer-notice" aria-labelledby="explorer-title"><h2 id="explorer-title">${explorerIcon}${t("First: show your project folders", "הצעד הראשון: הצגת תיקיות הפרויקט")}</h2>
  <p>${t("Click the Explorer icon in the side bar to see your project folders and add your sources to", "לחץ על סמל סייר הקבצים (Explorer) בסרגל הצד כדי לראות את תיקיות הפרויקט ולהוסיף מקורות אל")} <code>sources/</code>.</p>
  ${hosts.length > 1 ? `<p><strong>${t("Which assistant would you like to start with?", "עם איזה סוכן תרצה להתחיל?")}</strong></p>` : ""}
  <div class="navigation-buttons"><button id="open-explorer" type="button">${explorerIcon}${t("Open project folders", "פתח את תיקיות הפרויקט")}</button>${agentButtons}</div>
  ${hosts.length ? `<p class="hint">${t("Switch to your assistant to write in its chat. You can also use the assistant icons in the top toolbar at any time.", "עבור לסוכן כדי לכתוב בצ׳אט שלו. אפשר לעבור בין הסוכנים בכל עת גם דרך האייקונים של הסוכנים בסרגל העליון.")}</p>` : `<p class="hint">${t("Choose assistants in EditorLM Settings to start a conversation.", "בחר סוכנים בהגדרות EditorLM כדי להתחיל בשיחה.")}</p>`}
  <p class="shortcuts"><span class="shortcut"><bdi>Windows / Linux: <kbd>Ctrl+Shift+E</kbd></bdi></span><span class="shortcut"><bdi>Mac: <kbd>⌘+Shift+E</kbd></bdi></span></p></section><aside class="setup-notice"><strong>${t("Before using your assistant", "לפני העבודה עם הסוכן")}</strong><p>${process.env.EDITORLM_DESKTOP_SESSION_FILE ? t("Open the assistant you want to use and sign in with its provider.", "פתח את לשונית הסוכן שבו תרצה להשתמש והתחבר לחשבון שלך אצל הספק.") : t("If setup for the assistant tools (Codex, Claude Code and GitHub Copilot) is still running, wait for setup to finish before asking an assistant. Setup can take several minutes. EditorLM will open all three assistant panels in the right sidebar. Use the panel you want and sign in there if needed. You can also continue without signing in to an assistant. Open Settings in the EditorLM panel to check installation progress or resolve a setup error.", "אם הגדרת כלי הסוכנים (Codex, Claude Code ו־GitHub Copilot) עדיין נמשכת, המתן לסיום ההגדרה לפני הפנייה לסוכן. ההגדרה עשויה להימשך כמה דקות. EditorLM יפתח את שלושת פאנלי הסוכנים בצד ימין. עבור לפאנל הרצוי והתחבר בו אם צריך. אפשר להמשיך גם בלי להתחבר לסוכן. לבדיקת התקדמות ההתקנה או טיפול בשגיאה, פתח את ההגדרות בפאנל של EditorLM.")}</p></aside><p>${t("You can ask the assistant how to continue and get guidance.", "ניתן לשאול את הסוכן כיצד להמשיך ולקבל ממנו הנחיות.")}</p><p>${t("First, copy your documents into sources using the normal VS Code Explorer or your computer's file manager.", "הצעד הראשון: העתק את המסמכים אל sources באמצעות סייר הקבצים הרגיל של VS Code או של המחשב.")}</p></header>
  <h2>${t("Where does each file go?", "היכן לשים כל קובץ?")}</h2><ul class="folders">${folders.map(([folder, text]) => `<li><code>${folder}</code> — ${text}</li>`).join("")}</ul>
  <p class="hint">${t("Create excluded, starter, examples and templates only if you need them. Their special role applies directly under sources. System folders are hidden and do not need your attention.", "צור את excluded, starter, examples ו־templates רק אם אתה צריך אותן, ישירות בתוך sources. תיקיות המערכת מוסתרות ואין צורך לטפל בהן.")}</p>
  ${editorGuideHtml(locale, true, hosts)}
  </section>${guide.panels}
  <p><strong>${t("For any other question, just ask your assistant.", "לכל שאלה נוספת, אפשר לשאול את הסוכן.")}</strong></p>
  <footer><button id="close" type="button">${t("Close guide", "סגור את ההסבר")}</button><p class="hint">${t("Reopen this page any time with Help (?) at the bottom of the EditorLM panel.", "אפשר לפתוח את הדף שוב בכל עת דרך עזרה (?) בתחתית הפאנל של EditorLM.")}</p></footer></main>
  <script nonce="${nonce}">const api=acquireVsCodeApi();document.querySelectorAll('button[data-command]').forEach(button=>button.onclick=()=>api.postMessage({command:button.dataset.command,...(button.dataset.host?{host:button.dataset.host}:{})}));document.getElementById('open-explorer').onclick=()=>api.postMessage({command:'openExplorer'});document.getElementById('close').onclick=()=>api.postMessage({command:'close'});</script><script nonce="${nonce}">${userGuideScript}</script></body></html>`;
}
