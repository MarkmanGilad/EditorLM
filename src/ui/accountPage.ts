import { accountText } from "./accountMessages.js";
import { direction, isLocale } from "./interfaceLocale.js";
import { randomBytes } from "node:crypto";
import { accountUsageHtml, accountUsageScript } from "./accountUsage.js";
import { accountStorageHtml, accountStorageScript } from "./accountStorage.js";
import { accountBillingHtml, accountBillingScript } from "./accountBilling.js";

/** Local action chooser; the signed-in email is supplied from the local session. */
export function accountPageHtml(language: string, actionPending = false, administrator = false): string {
  const locale = isLocale(language) ? language : "en";
  const t = accountText.bind(null, locale);
  const he = locale === "he";
  const cloudSections = accountBillingHtml(he) + accountStorageHtml(he);
  const nonce = randomBytes(16).toString("base64");
  const actions = [
    ["my-account", t("myAccount"), t("browser")],
    ["refresh-account", t("refresh"), t("refreshHint")],
    ...(administrator ? [["admin-dashboard", t("admin"), t("adminHint")]] : []),
    ["sign-out danger", t("signOut"), t("signOutHint")],
  ];
  return `<!doctype html><html lang="${locale}" dir="${direction(locale)}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
  *{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:14px/1.55 var(--vscode-font-family)}main{max-width:760px;margin:auto;padding:32px 24px;overflow-wrap:anywhere}header{margin-bottom:24px}h1{font-size:28px;margin:6px 0 10px}p{margin:8px 0 16px}.hint{color:var(--vscode-descriptionForeground)}section{padding:20px 0;border-top:1px solid var(--vscode-widget-border)}section p{margin:10px 0 0}button{font:inherit;font-weight:600;min-height:42px;padding:10px 14px;border:0;border-radius:7px;cursor:pointer;background:var(--vscode-button-background);color:var(--vscode-button-foreground)}button:hover{background:var(--vscode-button-hoverBackground)}button:disabled{opacity:.55;cursor:default}.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}footer{margin-top:8px;padding-top:16px;border-top:1px solid var(--vscode-widget-border)}#status{min-height:1.55em}
  #account-email{overflow-wrap:anywhere;font-weight:600;margin:0}
  .eyebrow{font-size:12px;font-weight:700;letter-spacing:.08em;color:var(--vscode-descriptionForeground);margin:0}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr));gap:12px;margin:22px 0 8px}.stat{padding:14px 16px;border:1px solid var(--vscode-widget-border);border-radius:10px}.stat small{display:block;color:var(--vscode-descriptionForeground);font-size:12px}.stat strong{display:block;font-size:22px;font-weight:650;margin-top:4px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.stats[hidden]{display:none}
  .actions{display:grid;gap:10px;margin-top:18px}.actions section{display:flex;align-items:center;gap:16px;padding:12px 14px;border:1px solid var(--vscode-widget-border);border-radius:10px}.actions section button{flex:0 1 42%;min-width:min(190px,100%);max-width:100%}.actions section p{margin:0}
  .actions .danger{background:transparent;color:var(--vscode-errorForeground);border:1px solid currentColor}.actions .danger:hover{background:transparent;text-decoration:underline}
  .usage-chart{display:flex;align-items:flex-end;gap:6px;height:120px;overflow-x:auto;margin:14px 0 4px;padding:8px 0;border-bottom:1px solid var(--vscode-widget-border)}.usage-chart .day{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:42px}.usage-chart i{display:block;width:70%;max-width:26px;background:var(--vscode-charts-blue,#3d6ff2);border-radius:4px 4px 0 0}.usage-chart small{font-size:10px;color:var(--vscode-descriptionForeground);margin-top:4px}.usage-chart[hidden]{display:none}
  @media(max-width:560px){.actions section{flex-direction:column;align-items:stretch}.actions section button{flex:auto;min-width:0} main{padding:20px 14px}}
  .usage-table{overflow-x:auto;margin-top:12px}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:start;padding:8px;border-bottom:1px solid var(--vscode-widget-border)}th{white-space:nowrap}summary{cursor:pointer;margin-top:14px}h2{font-size:20px}h3{font-size:16px}#usage-meta{overflow-wrap:anywhere}
  </style></head><body><main><header><p class="eyebrow">EditorLM</p><h1>${t("account")}</h1><p id="account-email" dir="auto" aria-live="polite">${t("loading")}</p>
  <div class="stats" id="account-stats" hidden><div class="stat"><small>${t("credits")}</small><strong id="stat-available" dir="ltr">—</strong></div><div class="stat"><small>${t("used")}</small><strong id="stat-used" dir="ltr">—</strong></div><div class="stat"><small>${t("plan")}</small><strong id="stat-plan" dir="auto">—</strong></div></div>
  <p>${t("choose")}</p></header>
  <div class="actions">${actions.map(([command, label, description]) => { const [action, style] = command.split(" "); return `<section><button type="button" data-action="${action}"${style ? ` class="${style}"` : ""}${actionPending ? " disabled" : ""}>${label}</button><p class="hint">${description}</p></section>`; }).join("")}</div>
  <p id="status" role="status" aria-live="polite">${actionPending ? t("working") : ""}</p>${he || locale === "en" ? cloudSections : `<div lang="en" dir="ltr">${cloudSections}</div>`}${accountUsageHtml(locale)}<footer><button id="close" type="button" class="secondary">${t("close")}</button></footer></main>
  <script nonce="${nonce}">
  const api=acquireVsCodeApi(),buttons=[...document.querySelectorAll('[data-action]')],status=document.getElementById('status');let busy=${actionPending};
  function pending(value){busy=value;for(const button of buttons)button.disabled=value;}
  for(const button of buttons)button.onclick=()=>{if(busy)return;pending(true);status.textContent=${JSON.stringify(t("working"))};api.postMessage({command:button.dataset.action});};
  document.getElementById('close').onclick=()=>api.postMessage({command:'close'});
  window.addEventListener('message',event=>{if(event.data?.type!=='account-email')return;document.getElementById('account-email').textContent=event.data.email||${JSON.stringify(t("emailMissing"))};});
  window.addEventListener('message',event=>{if(event.data?.type!=='action-finished')return;pending(false);status.textContent=event.data.error||${JSON.stringify(t("result"))};});
  api.postMessage({command:'account-page-ready'});
  </script><script nonce="${nonce}">window.addEventListener('message',event=>{const data=event.data;if(data?.type!=='account-summary')return;const stats=document.getElementById('account-stats');if(!data.summary){stats.hidden=true;return;}
    for(const key of ['available','used','plan'])document.getElementById('stat-'+key).textContent=data.summary[key]||'—';stats.hidden=false;});</script><script nonce="${nonce}">${accountBillingScript(he)}</script><script nonce="${nonce}">${accountStorageScript(he)}</script><script nonce="${nonce}">${accountUsageScript(locale)}</script></body></html>`;
}
