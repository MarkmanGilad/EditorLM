import { randomBytes } from "node:crypto";
import { agentHosts, claudeAgentHost, codexAgentHost, copilotAgentHost, defaultAgentHost, isAgentHost, type AgentHost } from "../core/agentHosts.js";
import { userGuideScript, userGuideStyles, userGuideTopicsHtml, type GuideImageSource } from "./userGuide.js";

type Text = (en: string, he: string) => string;

/** The extension never handles a provider password, code, URL or login state. */
function signInSteps(host: AgentHost, t: Text): string {
  const label = (s: string) => `<bdi dir="ltr">${s}</bdi>`;
  const chatGPT = label("Sign in with ChatGPT"), claude = label("Claude.ai Subscription"), github = label("Continue with GitHub");
  const retry = t("The browser didn’t open?", "הדפדפן לא נפתח?");
  const browser = t("Sign in through your browser. If asked, allow it to open EditorLM.", "היכנס לחשבון בדפדפן. אם תתבקש, אשר את פתיחת EditorLM.");
  const info = {
    [codexAgentHost]: {
      steps: [
        t(`In the Codex chat, choose ${chatGPT}.`, `בחלון השיחה של Codex בחר ${chatGPT}.`),
        browser,
        t("Return to Codex and send your first message.", "חזור ל־Codex ושלח הודעה ראשונה."),
      ],
      fallback: t("Choose Sign in with ChatGPT again. If More options offers Use device code, follow the instructions in Codex. Enter the code only on the OpenAI page it directs you to.",
        "בחר שוב בכניסה עם ChatGPT. אם מופיעה האפשרות <bdi>More options</bdi> ובתוכה <bdi>Use device code</bdi>, פעל לפי ההוראות של Codex. הזן את הקוד רק בדף של OpenAI שאליו הופנית."),
    },
    [claudeAgentHost]: {
      steps: [
        t(`If Claude asks, choose Trust folder only for a project you trust. For a Claude subscription, choose ${claude}.`,
          `אם מופיעה בקשת אמון, בחר <bdi>Trust folder</bdi> רק לתיקייה שאתה מכיר וסומך עליה. אם יש לך מנוי ל־Claude, בחר ${claude}.`),
        t("Sign in to Claude in your browser and choose Authorize if prompted.", "היכנס ל־Claude בדפדפן ובחר <bdi>Authorize</bdi> אם תתבקש."),
        t("Return to Claude Code. If it is waiting for a code, paste the code from Claude into the authorization field and choose Continue.",
          "חזור ל־Claude Code. אם נדרש קוד, הדבק את הקוד שקיבלת מ־Claude בשדה האישור ולחץ על <bdi>Continue</bdi>."),
      ],
      fallback: t("On Continue in browser, use the copy button beside the address. Paste that address into your browser. Return to the same Claude Code window after approval.",
        "במסך <bdi>Continue in browser</bdi> לחץ על סמל ההעתקה שליד הכתובת. הדבק את הכתובת בשורת הכתובת בדפדפן. אחרי האישור חזור לאותו חלון של Claude Code."),
    },
    [copilotAgentHost]: {
      steps: [
        t("Type your first message in Copilot and press Send. Sign-in may only appear then.", "כתוב הודעה ראשונה ב־Copilot ולחץ על שליחה. בקשת הכניסה עשויה להופיע רק אז."),
        t(`If prompted, choose ${github} and sign in to GitHub in your browser.`, `אם התבקשת להתחבר, בחר ${github} והיכנס ל־GitHub בדפדפן.`),
        t("Return to Copilot. If your message is still in the input box, send it once.", "חזור ל־Copilot. אם ההודעה עדיין בתיבת הכתיבה, שלח אותה פעם אחת."),
      ],
      fallback: t("If GitHub shows a link and a device code, open that link in your browser and enter the code on GitHub. Otherwise, reopen Copilot and try signing in again.",
        "אם מופיעים קישור וקוד מכשיר, פתח את הקישור בדפדפן והזן את הקוד באתר GitHub. אחרת פתח את Copilot ונסה להתחבר שוב."),
    },
  }[host];
  return `<section data-instructions="${host}" id="instructions-${host}" aria-labelledby="choose-${host}" hidden>
    <ol>${info.steps.map(step => `<li>${step}</li>`).join("")}</ol>
    ${host === claudeAgentHost ? `<details><summary>${t("Why does Claude ask about a hook?", "למה מתבקש אישור נוסף ב־Claude?")}</summary>
      <p>${t("Claude can load the EditorLM project instructions at the start of a chat. If you see a SessionStart hook, check the project and command before approving it. After approval, open a new chat.",
        "בתחילת שיחה אפשר לטעון את הוראות הפרויקט של EditorLM. אם מופיעה בקשת אישור להפעלה בתחילת שיחה (<bdi>SessionStart</bdi>), בדוק את התיקייה והפקודה לפני האישור. לאחר האישור פתח שיחה חדשה.")}</p></details>` : ""}
    <details><summary>${retry}</summary><p>${info.fallback}</p>
      <p>${t("Never send a password or sign-in code in chat.", "אין לשלוח סיסמה או קוד כניסה בהודעת צ׳אט.")}</p></details></section>`;
}

export function desktopHelpHtml(locale: string, hosts: readonly AgentHost[], images?: GuideImageSource): string {
  const he = locale === "he", t: Text = (en, hebrew) => he ? hebrew : en;
  const selected = [...new Set(hosts.filter(isAgentHost))];
  const firstHost = selected.find(host => agentHosts[host].extensionId.toLowerCase() === process.env.EDITORLM_DESKTOP_FIRST_AGENT) ?? defaultAgentHost;
  const nonce = randomBytes(16).toString("base64");
  const shortcuts = {
    sources: `<button type="button" data-command="openExplorer">${t("Open project folders", "פתיחת תיקיות הפרויקט")}</button>
      <details><summary>${t("Which folder should I use?", "לאיזו תיקייה שייך הקובץ?")}</summary><dl>${[
        ["sources/",t("Original files.", "מסמכי המקור.")],["work/",t("Files you create and edit.", "מסמכים לכתיבה ולעריכה.")],
        ["sources/starter/",t("A document to copy before editing.", "מסמך בסיס שמעתיקים לפני עריכה.")],
        ["sources/examples/",t("Examples of a finished document.", "דוגמאות לתוצאה הרצויה.")],
        ["sources/templates/",t("Templates for new documents.", "תבניות למסמכים חדשים.")],
        ["sources/excluded/",t("Files excluded from processing and search.", "קבצים מחוץ לעיבוד ולחיפוש.")],
        ["user Skills/",t("Personal assistant instructions.", "הנחיות אישיות לסוכן.")],
      ].map(([name,info])=>`<dt><bdi dir="ltr">${name}</bdi></dt><dd>${info}</dd>`).join("")}</dl></details>`,
    agent: `<button type="button" data-jump="start">${t("How to sign in", "איך מתחברים לסוכן?")}</button>`,
    account: `<button type="button" data-command="open-setup">${t("EditorLM Settings", "הגדרות EditorLM")}</button>`,
  };
  const guide = userGuideTopicsHtml(he, images, process.platform, shortcuts, true);
  const title = t("Sign in to an assistant", "איך מתחברים לסוכן?");
  const hostsRow = selected.map(host => `<button type="button" id="choose-${host}" data-host="${host}" aria-controls="instructions-${host}" aria-pressed="false" dir="ltr">${agentHosts[host].label}</button>`).join("");
  return `<!doctype html><html lang="${he ? "he" : "en"}" dir="${he ? "rtl" : "ltr"}"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';${images ? ` img-src ${images.csp};` : ""} style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
    *{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:14px/1.55 var(--vscode-font-family,sans-serif);overflow-wrap:anywhere}
    main{max-width:850px;margin:auto;padding:18px clamp(12px,4vw,32px) 30px}
    h1{font-size:18px;margin:0;margin-inline-end:auto}h2{font-size:clamp(20px,3vw,25px);line-height:1.3;margin:0 0 8px}p{margin:6px 0}
    header,.hosts,.actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}header{margin-bottom:12px}.hosts{margin:14px 0}
    button,summary{font:inherit;cursor:pointer}button{padding:7px 13px;border-radius:6px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:1px solid transparent}
    button:hover{background:var(--vscode-button-hoverBackground)}button:focus-visible,summary:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
    button.plain,summary{color:var(--vscode-textLink-foreground);background:transparent;padding:4px 2px}
    button.plain:hover,summary:hover{text-decoration:underline}header button.plain{padding:4px 6px}
    .hosts button[aria-pressed="false"]{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);border-color:var(--vscode-widget-border)}
    .hosts button[aria-pressed="true"]{font-weight:700;box-shadow:inset 0 -3px currentColor}
    .actions{margin-top:16px;gap:12px}.hint{color:var(--vscode-descriptionForeground);font-size:13px}
    ol{margin:12px 0;padding-inline-start:1.6em}li{padding-inline-start:4px;margin:7px 0}li::marker{font-weight:bold;color:var(--vscode-textLink-foreground)}
    details{margin:8px 0}dt{font-weight:600}dd{margin:0 0 7px}.step-text>button{margin-top:8px}
    [data-instructions] bdi{display:inline-block;max-width:100%;font-weight:600}
    ${userGuideStyles}${guide.css}
    .help-head{margin-bottom:8px}.topic-panel{padding-top:16px}button.topic{color:var(--vscode-foreground)}
    [hidden]{display:none!important}button{max-width:100%}@media(max-width:440px){main{padding-block:10px 12px}.hosts button{padding:6px 8px}header{gap:4px}.actions{gap:8px}}
    @media(max-width:440px) and (max-height:650px){
      #topic-start{padding-top:7px}#topic-start .hosts{margin:8px 0}
      #topic-start ol{margin:8px 0}#topic-start li,#topic-start details{margin:4px 0}
      #topic-start .actions{margin-top:6px}
    }
    </style></head><body><main>
    <header class="help-head"><h1>${t("Help", "עזרה")}</h1>
      <button type="button" class="plain" data-command="credit-prices">${t("Transcription prices", "מחירון תמלול (באנגלית)")}</button>
      <button type="button" class="plain" data-command="help-language" lang="${he?"en":"he"}">${he?"English":"עברית"}</button>
      <button type="button" class="plain" data-command="close">${t("Close", "סגירה")}</button></header>
    <nav class="topics" data-directory hidden aria-label="${t("Help topics","נושאי עזרה")}">
      <button class="topic" type="button" data-topic="start" aria-controls="topic-start"><span class="num">1</span><strong>${title}</strong><small>${t("Choose one assistant and open its chat.", "בחירת סוכן אחד ופתיחת חלון השיחה שלו.")}</small></button>
      ${guide.tiles}
    </nav>
    <section class="topic-panel" id="topic-start" data-panel="start" aria-labelledby="sign-heading">
      <h2 id="sign-heading">${title}</h2>
      ${selected.length ? `<p>${t("Pick one assistant to open its chat. Sign in to it separately from EditorLM.", "בחר סוכן אחד לפתיחת שיחה. הכניסה לסוכן נפרדת מהכניסה ל־EditorLM.")}</p>
      <div class="hosts" role="group" aria-label="${t("Open a chat","פתיחת שיחה")}">${hostsRow}</div>
      <div aria-live="polite">${selected.map(host=>signInSteps(host,t)).join("")}</div>
      <p class="hint">${t("Already connected? You can start writing. Your provider’s usage terms apply.", "כבר התחברת? אפשר להתחיל לכתוב. השימוש בסוכן כפוף לתנאים ולתעריפים של הספק.")}</p>` :
      `<p>${t("Open a project and wait for setup to finish. If no assistant appears, check EditorLM Settings.", "פתח פרויקט והמתן לסיום ההכנה. אם לא מוצג סוכן, בדוק את הגדרות EditorLM.")}</p>
      <div class="actions"><button type="button" data-command="guide-open-folder">${t("Open a folder","פתיחת תיקייה")}</button>
        <button type="button" class="plain" data-command="open-setup">${t("EditorLM Settings","הגדרות EditorLM")}</button></div>`}
      <div class="actions"><button type="button" class="plain" data-jump="sources">${t("How to add documents", "איך מוסיפים מסמכים?")}</button>
      <button type="button" class="plain" data-guide="topics">${t("All help topics","כל נושאי העזרה")}</button></div>
    </section>${guide.panels}
    <details><summary>${t("Report a problem", "דיווח על תקלה")}</summary>
      <p>${t("Your assistant offers a technical report for each new problem it detects in EditorLM. It excludes personal details and document or chat content. Ask for details before approving. Keep the receipt number after sending.", "הסוכן מציע לדווח על כל תקלה חדשה שהוא מזהה ב־EditorLM. הדוח טכני בלבד, בלי פרטים אישיים או תוכן מהמסמכים ומהשיחה. אפשר לבקש פירוט לפני אישור השליחה. לאחר השליחה כדאי לשמור את מספר הדיווח.")}</p>
      <p>${t("If the assistant is unavailable, use the form. Leave out personal data, document content and passwords.", "אם הסוכן אינו זמין, אפשר לדווח בטופס. אין לכלול מידע אישי, תוכן מסמכים או סיסמאות.")}</p>
      <button type="button" class="plain" data-command="report-issue">${t("Open the support form", "פתיחת טופס הדיווח")}</button>
    </details></main>
    <script nonce="${nonce}">
    const api=acquireVsCodeApi(), buttons=[...document.querySelectorAll('[data-host]')];
    const select=host=>{
      if(!buttons.some(button=>button.dataset.host===host))return;
      for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.host===host));
      for(const card of document.querySelectorAll('[data-instructions]'))card.hidden=card.dataset.instructions!==host;
      api.setState({...api.getState(),host});
    };
    select(buttons.find(b=>b.dataset.host===api.getState()?.host)?.dataset.host || buttons.find(b=>b.dataset.host==='${firstHost}')?.dataset.host || buttons[0]?.dataset.host);
    for(const button of buttons)button.onclick=()=>{
      select(button.dataset.host);
      api.postMessage({command:'focus-agent',host:button.dataset.host});
    };
    for(const button of document.querySelectorAll('button[data-command]'))button.onclick=()=>api.postMessage({command:button.dataset.command});
    ${userGuideScript}
    </script></body></html>`;
}
