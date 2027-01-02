import { randomBytes } from "node:crypto";
import { agentHosts, claudeAgentHost, codexAgentHost, copilotAgentHost, defaultAgentHost, isAgentHost, type AgentHost } from "../core/agentHosts.js";
import { userGuideScript, userGuideStyles, userGuideTopicsHtml, type GuideImageSource } from "./userGuide.js";
import { escapeHelp, helpCopy, type HelpLabel } from "./helpMessages.js";
import { guideCopy } from "./helpTopicMessages.js";
import { direction, isLocale } from "./interfaceLocale.js";
import { languageSelector, languageSelectorCss } from "./languageSelector.js";

type Text = (key: HelpLabel) => string;

/** The extension never handles a provider password, code, URL or login state. */
function signInSteps(host: AgentHost, t: Text): string {
  const instructions = {
    [codexAgentHost]: ["codexStart", "codexBrowser", "codexReturn", "codexRetry"],
    [claudeAgentHost]: ["claudeStart", "claudeBrowser", "claudeReturn", "claudeRetry"],
    [copilotAgentHost]: ["copilotStart", "copilotBrowser", "copilotReturn", "copilotRetry"],
  } as const satisfies Record<string, readonly [HelpLabel, HelpLabel, HelpLabel, HelpLabel]>;
  const [start, browser, finish, retry] = instructions[host];
  return `<section data-instructions="${host}" id="instructions-${host}" aria-labelledby="choose-${host}" hidden>
    <ol>${[start, browser, finish].map(step => `<li>${t(step)}</li>`).join("")}</ol>
    ${host === claudeAgentHost ? `<details id="help-hook"><summary>${t("hookQuestion")}</summary><p>${t("hookExplanation")}</p></details>` : ""}
    <details id="help-retry-${host}"><summary>${t("browserProblem")}</summary><p>${t(retry)}</p></details>
    <p class="hint">${t("noSecrets")}</p></section>`;
}

export function desktopHelpHtml(locale: string, hosts: readonly AgentHost[], images?: GuideImageSource): string {
  const lang = isLocale(locale) ? locale : "en";
  const t: Text = key => helpCopy(lang, key);
  // The bundled screenshots contain Hebrew labels. Other locales get the same steps as text.
  const shots = lang === "he" ? images : undefined;
  const selected = [...new Set(hosts.filter(isAgentHost))];
  const firstHost = selected.find(host => agentHosts[host].extensionId.toLowerCase() === process.env.EDITORLM_DESKTOP_FIRST_AGENT) ?? defaultAgentHost;
  const nonce = randomBytes(16).toString("base64");
  const shortcuts = {
    sources: `<div class="actions"><button type="button" data-command="openExplorer">${t("openFolders")}</button>
      <button type="button" class="plain" data-jump="sources" data-page="scans">${guideCopy(lang, "scans")}</button>
      <button type="button" class="plain" data-jump="sources" data-page="tagDocuments">${guideCopy(lang, "tagDocuments")}</button></div>
      <details id="help-folders"><summary>${t("folderHelp")}</summary><dl>${[
        ["sources/",t("sources")],["work/",t("work")],["sources/starter/",t("starter")],
        ["sources/examples/",t("examples")],["sources/templates/",t("templates")],
        ["sources/excluded/",t("excluded")],["user Skills/",t("skills")],
      ].map(([name,info])=>`<dt><bdi dir="ltr">${name}</bdi></dt><dd>${info}</dd>`).join("")}</dl><p>${t("folderRoles")}</p></details>`,
    agent: `<button type="button" data-jump="start">${t("howToConnect")}</button>`,
    account: `<div class="actions"><button type="button" data-command="open-setup">${t("settings")}</button>
      <button type="button" class="plain" data-jump="account" data-page="browser">${guideCopy(lang, "browser")}</button></div>`,
  };
  const guide = userGuideTopicsHtml(lang, shots, process.platform, shortcuts, true);
  const title = t("connect");
  const hostsRow = selected.map(host => `<button type="button" id="choose-${host}" data-host="${host}" aria-controls="instructions-${host}" aria-pressed="false" dir="ltr">${agentHosts[host].label}</button>`).join("");
  return `<!doctype html><html lang="${lang}" dir="${direction(lang)}"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';${shots ? ` img-src ${escapeHelp(shots.csp)};` : ""} style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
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
    ${languageSelectorCss}${userGuideStyles}${guide.css}
    .help-head{margin-bottom:8px}.topic-panel{padding-top:16px}button.topic{color:var(--vscode-foreground)}
    [hidden]{display:none!important}button{max-width:100%}@media(max-width:440px){main{padding-block:10px 12px}.hosts button{padding:6px 8px}header{gap:4px}.actions{gap:8px}}
    @media(max-width:440px) and (max-height:650px){
      #topic-start{padding-top:7px}#topic-start .hosts{margin:8px 0}
      #topic-start ol{margin:8px 0}#topic-start li,#topic-start details{margin:4px 0}
      #topic-start .actions{margin-top:6px}
    }
    </style></head><body><main>
    <header class="help-head"><h1>${t("help")}</h1>
      <button type="button" class="plain" data-command="credit-prices">${t("transcriptionPrices")}</button>
      <label data-command="help-language" title="${t("language")}">${languageSelector(lang, "help-language")}</label>
      <button type="button" class="plain" data-command="close">${t("close")}</button></header>
    <nav class="topics" data-directory hidden aria-label="${t("topics")}">
      <button class="topic" type="button" data-topic="start" aria-controls="topic-start"><span class="num">${(1).toLocaleString(lang)}</span><strong>${title}</strong><small>${t("connectSummary")}</small></button>
      ${guide.tiles}
    </nav>
    <section class="topic-panel" id="topic-start" data-panel="start" aria-labelledby="sign-heading">
      <h2 id="sign-heading">${title}</h2>
      ${selected.length ? `<p>${t("choose")}</p>
      <div class="hosts" role="group" aria-label="${t("openChat")}">${hostsRow}</div>
      <div aria-live="polite">${selected.map(host=>signInSteps(host,t)).join("")}</div>
      <p class="hint">${t("connected")}</p>` :
      `<p>${t("notReady")}</p>
      <div class="actions"><button type="button" data-command="guide-open-folder">${t("openFolder")}</button>
        <button type="button" class="plain" data-command="open-setup">${t("settings")}</button></div>`}
      <div class="actions"><button type="button" class="plain" data-jump="sources">${t("addDocuments")}</button>
      <button type="button" class="plain" data-guide="topics">${t("allTopics")}</button></div>
    </section>${guide.panels}
    <details id="help-report"><summary>${t("report")}</summary>
      <p>${t("reportHelp")}</p>
      <p>${t("support")}</p>
      <button type="button" class="plain" data-command="report-issue">${t("supportForm")}</button>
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
    const picker=document.querySelector('#help-language');
    if(picker){
      const details=[...document.querySelectorAll('details[id]')];
      const resume=api.getState()?.helpResume;
      if(resume){
        api.setState({...api.getState(),helpResume:undefined});
        for(const item of details)item.open=resume.open.includes(item.id);
        picker.focus({preventScroll:true});
        window.scrollTo(0,resume.top);
      }
      picker.addEventListener('change',event=>{
        if(!event.isTrusted || picker.value===document.documentElement.lang)return;
        const open=details.filter(item=>item.open).map(item=>item.id);
        api.setState({...api.getState(),helpResume:{open,top:window.scrollY}});
        api.postMessage({command:'help-language',locale:picker.value});
      });
    }
    </script></body></html>`;
}
