import { randomBytes } from "node:crypto";

/** Static orientation only. The agent, not this page, decides what to do next. */
export function gettingStartedHtml(locale: string): string {
  const he = locale === "he", t = (en: string, hebrew: string) => he ? hebrew : en;
  const nonce = randomBytes(16).toString("base64");
  const folders = [
    ["sources/", t("Your original sources. Organize subfolders by subject or date if useful.", "המקורות המקוריים. אפשר לארגן תיקיות משנה לפי נושא או תאריך.")],
    ["sources/excluded/", t("Optional: documents kept out of processing and search. Move them out to use them later.", "רשות: מסמכים שמחוץ לעיבוד ולחיפוש. העבר אותם החוצה כדי להשתמש בהם בהמשך.")],
    ["sources/starter/", t("Optional: a starting document. Work on a copy, not the original.", "רשות: מסמך בסיס לכתיבה. עובדים על עותק, לא על המקור.")],
    ["sources/examples/", t("Optional: examples of the desired result or style; not evidence.", "רשות: דוגמאות לתוצאה או לסגנון הרצוי; אינן מקורות ראייתיים.")],
    ["sources/templates/", t("Optional: formatting templates; not evidence.", "רשות: תבניות עיצוב; אינן מקורות ראייתיים.")],
    ["work/", t("Your plans, drafts and finished documents belong here.", "כאן נשמרים תוכניות העבודה, הטיוטות והמסמכים המוגמרים.")],
    ["user Skills/", t("Optional: reusable personal instructions for the assistant. Starts empty.", "רשות: הנחיות אישיות לשימוש חוזר עם הסוכן. מתחילה ריקה.")],
  ];
  const steps = [
    t("Add your sources", "הוסף מקורות"),
    t("Define the document's purpose with the assistant", "הגדר עם הסוכן מה ברצונך לכתוב"),
    t("Approve source processing; completed sources are indexed", "אשר עיבוד מקורות; מקורות שהושלמו יתווספו לאינדקס"),
    t("Review evidence and plan", "בדוק את התשתית העובדתית ותכנן"),
    t("Write and revise", "כתוב ושפר את הטיוטה"),
    t("Review, verify and produce the final document", "בדוק, אמת והפק מסמך סופי"),
  ];
  return `<!doctype html><html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
  *{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:14px/1.6 var(--vscode-font-family)}
  main{max-width:880px;margin:auto;padding:32px 24px}header{border-inline-start:4px solid var(--vscode-focusBorder);padding-inline-start:18px;margin-bottom:28px}
  h1{font-size:28px;margin:0 0 8px}h2{font-size:19px;margin:28px 0 12px}p{margin:8px 0}.hint{color:var(--vscode-descriptionForeground)}
  .setup-notice{padding:14px 18px;margin:16px 0;border:1px solid var(--vscode-focusBorder);border-radius:6px;background:var(--vscode-textBlockQuote-background)}
  .folders{list-style:none;padding:0}.folders li{padding:12px 0;border-bottom:1px solid var(--vscode-widget-border)}code{display:inline-block;direction:ltr;font-family:var(--vscode-editor-font-family);color:var(--vscode-textLink-foreground);font-weight:600}
  .steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;padding:0;list-style:none;counter-reset:step}.steps li{border:1px solid var(--vscode-widget-border);border-radius:8px;padding:14px;counter-increment:step}.steps li::before{content:counter(step);display:block;font-size:22px;font-weight:700;color:var(--vscode-textLink-foreground)}
  footer{margin-top:28px;border-top:1px solid var(--vscode-widget-border);padding-top:16px}button{font:inherit;padding:9px 18px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:0;border-radius:5px;cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
  </style></head><body><main><header><p class="hint">EditorLM</p><h1>${t("Getting started with your sources", "תחילת העבודה עם המקורות")}</h1><aside class="setup-notice"><strong>${t("Before using your assistant", "לפני העבודה עם הסוכן")}</strong><p>${t("If setup for your selected assistants (Codex, Claude Code or GitHub Copilot — Experimental) is still running, wait for setup to finish before asking the assistant. Installation can take several minutes. EditorLM will then try to open the selected assistants’ panels. You may need to sign in there. Open Settings in the EditorLM panel to check installation progress or resolve a setup error.", "אם הגדרת הסוכנים שבחרת (Codex, Claude Code או GitHub Copilot — ניסיוני) עדיין נמשכת, המתן לסיום ההגדרה לפני הפנייה לסוכן. ההתקנה עשויה להימשך כמה דקות. לאחר מכן EditorLM ינסה לפתוח את הפאנלים של הסוכנים שנבחרו. ייתכן שתתבקש להתחבר בהם. לבדיקת התקדמות ההתקנה או טיפול בשגיאה, פתח את ההגדרות בפאנל של EditorLM.")}</p></aside><p>${t("You can ask the assistant how to continue and get guidance.", "ניתן לשאול את הסוכן כיצד להמשיך ולקבל ממנו הנחיות.")}</p><p>${t("First, copy your documents into sources using the normal VS Code Explorer or your computer's file manager.", "הצעד הראשון: העתק את המסמכים אל sources באמצעות סייר הקבצים הרגיל של VS Code או של המחשב.")}</p></header>
  <h2>${t("Where does each file go?", "היכן לשים כל קובץ?")}</h2><ul class="folders">${folders.map(([folder, text]) => `<li><code>${folder}</code> — ${text}</li>`).join("")}</ul>
  <p class="hint">${t("Create excluded, starter, examples and templates only if you need them. Their special role applies directly under sources. System folders are hidden and do not need your attention.", "צור את excluded, starter, examples ו־templates רק אם אתה צריך אותן, ישירות בתוך sources. תיקיות המערכת מוסתרות ואין צורך לטפל בהן.")}</p>
  <h2>${t("The recommended workflow", "תהליך העבודה המומלץ")}</h2><ol class="steps">${steps.map(step => `<li>${step}</li>`).join("")}</ol>
  <p>${t("Open your selected assistant and sign in if prompted. This order is a recommendation; the assistant guides the work.", "פתח את הסוכן שבחרת והתחבר אם תתבקש. הסדר הוא המלצה; הסוכן ינחה את העבודה.")}</p>
  <p><strong>${t("For any other question, just ask your assistant.", "לכל שאלה נוספת, אפשר לשאול את הסוכן.")}</strong></p>
  <footer><button id="close" type="button">${t("Close guide", "סגור את ההסבר")}</button><p class="hint">${t("Reopen this page any time with Help (?) at the bottom of the EditorLM panel.", "אפשר לפתוח את הדף שוב בכל עת דרך עזרה (?) בתחתית הפאנל של EditorLM.")}</p></footer></main>
  <script nonce="${nonce}">const api=acquireVsCodeApi();document.getElementById('close').onclick=()=>api.postMessage({command:'close'});</script></body></html>`;
}
