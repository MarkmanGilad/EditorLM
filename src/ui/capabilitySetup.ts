import { agentHosts, agentHostIds, hostAvailableOnPlatform, copilotAgentHost } from "../core/agentHosts.js";
import type { TranscriptionProviderId } from "../transcription/transcriptModel.js";
import { randomBytes } from "node:crypto";
import { setupFolderTreeCss, setupFolderTreeHtml, mountSetupFolderTree, displaySetupLocation, folderTreeText } from "./setupFolderTree.js";
import { languageLocales, projectLanguage, projectNames } from "../core/languages.js";
import { direction, isLocale } from "./interfaceLocale.js";
import { languageOptions } from "./languageSelector.js";
import { officeSettingsHtml } from "./officeSettings.js";
import { scanLanguageName, setupApprovalHtml, setupStates, setupText, type SetupMessageKey } from "./setupMessages.js";
import { capabilityLabel, compareVersions, type CapabilityRelease } from "../capabilities/contracts.js";

export interface SetupPageDefaults {
  documentId?: string;
  transcriptionFirst?: TranscriptionProviderId;
  ids?: string[]; startupAgentIds?: string[]; conversation?: string; artifact?: string; ocrLanguages?: string[];
  maintenance?: boolean; revision?: string; preProject?: boolean; projectLocation?: string; documentsRoot?: string;
  existingLocation?: string; reviewToken?: string; selectionUnavailable?: boolean; incompleteSetup?: boolean;
  includedOcrAvailable?: boolean; preinstalledAgents?: boolean; saveUserDefaults?: boolean; userDefaultsRevision?: string;
  localeRefresh?: boolean; focusLanguage?: boolean;
}

export function capabilitySetupHtml(catalog: CapabilityRelease[], error = "", requestedLocale = "en", defaults: SetupPageDefaults = {}, platform: string = process.platform): string {
  const locale = isLocale(requestedLocale) ? requestedLocale : "en";
  const rtl = direction(locale) === "rtl";
  const t = (key: SetupMessageKey, params?: Record<string, string>) => setupText(locale, key, params);
  const cloudOcr = platform === "linux" || Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE);
  const sourceHint = defaults.ocrLanguages?.length === 1 && defaults.ocrLanguages[0] !== "auto" ? defaults.ocrLanguages[0] : undefined;
  if (cloudOcr) catalog = catalog.filter(release => release.category !== "ocr-language");
  const unified = defaults.preinstalledAgents === true && !defaults.maintenance;
  // Settings of an existing desktop project. Only the presentation changes; the selection logic is the same.
  const desktop = Boolean(defaults.maintenance) && Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE);
  const selective = desktop && Boolean(process.env.EDITORLM_DESKTOP_SELECTED_AGENTS);
  const preinstalled = defaults.preinstalledAgents === true;
  const visibleHosts = agentHostIds.filter(host => hostAvailableOnPlatform(host, platform));
  catalog = catalog.filter(release => release.id !== agentHosts[copilotAgentHost].providerId || hostAvailableOnPlatform(copilotAgentHost, platform));
  catalog = [...new Map([...catalog].sort((a, b) => compareVersions(a.version, b.version)).map(release => [release.id, release])).values()];
  const sharedChoicesUnavailable = Boolean(defaults.maintenance) && (defaults.ids ?? []).some(id =>
    id.startsWith("provider.") && !catalog.some(release => release.id === id));
  const nonce = randomBytes(16).toString("base64");
  const transcription = desktop && !error && !defaults.saveUserDefaults && !defaults.preProject && !defaults.incompleteSetup &&
    !defaults.reviewToken && defaults.revision && (defaults.transcriptionFirst === "openai" || defaults.transcriptionFirst === "azure");
  const startupChoice = desktop && platform === "darwin" && !preinstalled && !sharedChoicesUnavailable && !error &&
    defaults.startupAgentIds?.length && defaults.startupAgentIds.every(id => catalog.some(r => r.category === "provider" && r.id === id))
    ? `<label class="startup-switch"><input type="checkbox" id="startup-mode" aria-describedby="startup-note">${t("startupMode")}</label><p class="hint" id="startup-note" role="status" aria-live="polite"></p>` : "";
  const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
  const cards = (category: string) => catalog.filter(release => release.category === category).map(release => {
    const label = { ...capabilityLabel(release, locale) };
    const provider = visibleHosts.map(host => agentHosts[host]).find(host => host.providerId === release.id);
    const desktopAgent = desktop && provider;
    if (provider) label.title = provider.label;
    if (release.id === "medical.il-disability" && !release.locales[locale]) label.title = t("medicalTitle");
    const description = provider ? t(selective ? "providerSignIn" : desktopAgent ? "installedSignIn" : "usesAccount", { account: provider.account })
      : release.id === "medical.il-disability" ? t("medicalDescription") : label.description;
    const bytes = release.assets.reduce((total, asset) => total + asset.size, 0);
    const download = bytes ? bytes >= 1_000_000 ? `${(bytes / 1_000_000).toLocaleString(locale, {maximumFractionDigits: 1, minimumFractionDigits: 1})} MB` : `${Math.ceil(bytes / 1_000).toLocaleString(locale)} KB` : "";
    return `<label class="card"><input type="checkbox" name="${category}" value="${escape(release.id)}"><span><strong dir="auto">${escape(label.title)}</strong><small dir="auto">${escape(description)}</small>${desktop && !(selective && provider) ? `<small>${t("version")} ${rtl ? `<bdi dir="ltr">${escape(release.version)}</bdi>` : escape(release.version)}${download ? ` · ${t("download")} <bdi dir="ltr">${download}</bdi>` : ""}</small>` : ""}</span></label>`;
  }).join("");
  const desktopOpenAgents = `<div class="agent-open" id="desktop-agents">${visibleHosts.filter(host => !selective || defaults.ids?.includes(agentHosts[host].providerId)).map(host => `<button type="button" class="secondary" data-focus-host="${host}">${t("openAgent", { name: agentHosts[host].label })}</button>`).join("")}</div>`;
  const desktopSections = desktop ? officeSettingsHtml(locale) : "";
  const fields = ["interface", "conversation", "artifact"] as const;
  const suggestion = projectLanguage(locale);
  const fieldDefault = (id: typeof fields[number]) => id === "interface" ? suggestion : projectLanguage(defaults[id] ?? suggestion);
  const languageDirections = Object.fromEntries(Object.entries(languageLocales).flatMap(([name, code]) => [[name, direction(code)], [code, direction(code)]]));
  // Only dependency identities and byte counts are needed for the package estimate.
  const estimate = unified ? catalog.map(({ id, dependencies, assets }) => ({
    id, dependencies: dependencies.map(item => ({ id: item.id })), assets: assets.map(({ size }) => ({ size })),
  })) : [];
  return `<!doctype html><html lang="${locale}" dir="${direction(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><title>EditorLM · ${t("setup")}</title><style nonce="${nonce}">
  *{box-sizing:border-box}body{font:var(--vscode-font-size,14px)/1.55 var(--vscode-font-family,system-ui);color:var(--vscode-foreground,#e7e7e7);background:var(--vscode-editor-background,#181818);margin:0}
  main{max-width:760px;margin:auto;padding:32px 24px;overflow-wrap:anywhere}header{margin-bottom:24px}.eyebrow{font-size:13px;font-weight:600;letter-spacing:.04em;color:var(--vscode-descriptionForeground,inherit)}h1{font-size:28px;line-height:1.2;margin:6px 0 10px}h2{font-size:18px;margin:0 0 8px}h3{font-size:16px;margin:0 0 12px}p{margin:8px 0 16px}small,.hint{color:var(--vscode-descriptionForeground,inherit)}small{display:block;margin-top:5px}.optional{font-size:12px;font-weight:400;margin-inline-start:8px}
  fieldset{border:0;padding:0;margin:0;min-width:0}section.choice{padding:22px 0;border-top:1px solid var(--vscode-widget-border,#444)}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:12px}.card{display:flex;align-items:flex-start;gap:12px;padding:16px;border:1px solid var(--vscode-widget-border,#555);border-radius:10px;min-width:0}label.card{cursor:pointer}
  .card:has(input:checked){
    border-color:var(--vscode-focusBorder,currentColor);
    background:var(--vscode-list-inactiveSelectionBackground,transparent);
    color:var(--vscode-list-inactiveSelectionForeground,inherit);
    box-shadow:inset 0 0 0 1px var(--vscode-focusBorder,currentColor)
  }
  .card:has(input:checked) small{color:inherit}
  input[type=checkbox]{width:17px;height:17px;margin:3px 0 0;flex-shrink:0;accent-color:var(--vscode-focusBorder,#70baff)}
  .fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.fields label{display:grid;gap:7px;min-width:0;align-content:end}.card>span{min-width:0}button{max-width:100%;white-space:normal;overflow-wrap:anywhere}input[type=text],input:not([type]),select,button{font:inherit;border:1px solid var(--vscode-dropdown-border,#555);border-radius:7px;padding:10px 12px;min-height:42px}select{width:100%;min-width:0;background:var(--vscode-dropdown-background,#292929);color:var(--vscode-dropdown-foreground,#eee)}button{background:var(--vscode-button-background,#0078d4);color:var(--vscode-button-foreground,#fff);cursor:pointer;font-weight:600}button:hover{background:var(--vscode-button-hoverBackground,#1686dc)}button.secondary{background:var(--vscode-button-secondaryBackground,#333);color:var(--vscode-button-secondaryForeground,#eee)}button:disabled{opacity:.55;cursor:default}:focus-visible{outline:2px solid var(--vscode-focusBorder,#70baff);outline-offset:3px}[hidden]{display:none!important}
  details{margin-top:16px}summary{cursor:pointer;padding:6px 0;color:var(--vscode-textLink-foreground,#70baff)}details .cards{margin-top:12px}.included-ocr{font-size:13px;margin-top:15px}.badge{display:inline-block;padding:2px 8px;border:1px solid var(--vscode-widget-border,#555);border-radius:12px;margin-inline-start:5px;font-size:12px}.error{color:var(--vscode-errorForeground,#f14c4c);border:2px solid currentColor;border-radius:8px;padding:12px 14px;font-weight:700}.error:empty{display:none}.failure-banner{color:var(--vscode-errorForeground,#f14c4c);border:2px solid currentColor;border-radius:8px;padding:14px 16px;margin:0 0 16px;font-size:16px;font-weight:700}.failure-banner[hidden]{display:none}.failure-banner.attention,.host-row.pending{color:inherit;border-color:var(--vscode-editorWarning-foreground,currentColor)}.host-row.ready{color:var(--vscode-testing-iconPassed,inherit)}.host-row.failed{color:var(--vscode-errorForeground,#f14c4c);font-weight:700}
  footer{background:var(--vscode-editor-background,#181818);padding:16px 0;border-top:1px solid var(--vscode-widget-border,#444);display:flex;flex-wrap:wrap;gap:10px}footer details{flex-basis:100%;margin:0}#confirmation,#progress{border:1px solid var(--vscode-widget-border,#555);border-radius:12px;padding:22px;margin:20px 0}#confirmation{border-color:var(--vscode-focusBorder,#70baff)}#summary,#technical-details,#diagnostics{white-space:pre-wrap;overflow-wrap:anywhere}#summary{line-height:1.8}#technical-details{unicode-bidi:plaintext}#status{white-space:pre-wrap;margin:0}#connection-help{padding-inline-start:22px}#connection-help li{margin:8px 0}.host-row{padding:10px 0;border-top:1px solid var(--vscode-widget-border,#444)}.host-row button{display:block;margin-top:8px;font-size:13px}#selection-hint{margin-bottom:0;font-size:13px}#maintenance button{margin:10px 6px 0 0}.privacy{font-size:13px}
  #project-folder-step button{margin-bottom:12px}#agent-visibility{margin:20px 0;padding:16px;border:1px solid var(--vscode-widget-border,#555);border-radius:10px}#agent-visibility button{margin:4px 0;margin-inline-end:8px}
  #project-choice .fields{grid-template-columns:1fr 2fr}#project-name{min-width:0;width:100%;background:var(--vscode-input-background,#292929);color:var(--vscode-input-foreground,#eee)}#destination{direction:ltr;text-align:${rtl ? "right" : "left"};overflow-wrap:anywhere}#selected-location{overflow-wrap:anywhere}
  .agent-open{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.agent-open button{min-height:34px;padding:6px 12px;font-size:13px}
  .startup-switch{display:flex;align-items:center;gap:8px;margin:12px 0}#startup-note:empty{display:none}
  main:has(#startup-mode:checked) header :is(h1,.hint),
  form:has(#startup-mode:checked) :is(#choices > :not(#assistants),#assistants > :not(h2,.startup-switch,#startup-note,.cards),#setup-note,#download-summary,#maintenance,#agent-visibility){display:none}
  ${setupFolderTreeCss}
  @media(max-width:520px){main{padding:24px 16px}.fields,#project-choice .fields{grid-template-columns:1fr;gap:12px}h1{font-size:24px}footer>button{flex:1}#confirmation,#progress{padding:16px}}
  </style></head><body><main><header><div class="eyebrow">EditorLM</div><h1>${defaults.maintenance ? (defaults.saveUserDefaults ? t("settings") : t("projectSettings")) : t("getStarted")}</h1><p class="hint">${defaults.maintenance ? desktop ? t("desktopHint") : t("projectHint") : preinstalled ? t("languageHint") : t("onboardingHint")}</p></header>
  <section id="partial-setup" class="failure-banner attention" role="alert" ${defaults.incompleteSetup ? "" : "hidden"}><h2>${t("incomplete")}</h2><p>${t("incompleteHint")}</p><button id="complete-setup" type="button">${t("completeSetup")}</button></section>
  ${defaults.saveUserDefaults ? `<p class="hint">${t("personalHint")}</p>` : ""}
  ${sharedChoicesUnavailable ? `<p class="failure-banner attention" role="alert">${t("sharedUnavailable")}</p>` : ""}
  ${transcription ? `<section id="expired-settings" hidden role="alert"><p>${t("transcriptionRefresh")}</p>
    <button id="reopen-settings" type="button">${t("openSettings")}</button></section>` : ""}
  <form><fieldset id="choices">${unified && defaults.preProject ? `<section class="choice" id="project-choice"><h2>${t("projectFolder")}</h2><div class="fields"><label>${t("openOrCreate")}<select id="folder-mode"><option value="new">${t("newProject")}</option><option value="existing">${t("existingFolder")}</option></select></label><label id="name-field">${t("projectName")}<input id="project-name" dir="auto" maxlength="200" required></label></div><p><strong>${t("location")}</strong>: <bdi id="selected-location">${escape(displaySetupLocation(defaults.projectLocation ?? "", defaults.documentsRoot ?? ""))}</bdi></p><button class="secondary" id="choose-location" type="button">${t("chooseFolder")}</button>${setupFolderTreeHtml(locale)}<p class="hint">${t("locationHint")}</p><p id="destination" class="hint"></p></section>` : ""}<section class="choice"><h2>${t("languages")}</h2><div class="fields">${fields.map(id => `<label>${t(id)}<select id="${id}" dir="${languageDirections[fieldDefault(id)]}">${id === "interface" ? languageOptions(locale) : languageOptions(fieldDefault(id), "project")}</select></label>`).join("")}</div>
  ${cloudOcr ? `<p class="hint included-ocr">${sourceHint ? escape(t("scanHint", { language: scanLanguageName(locale, sourceHint) })) : t("scanAuto")}</p>` : cards("ocr-language") ? `<details id="ocr-options"><summary>${t("scanOptions")}</summary><small>${t("localScanHint")}</small><div class="cards">${cards("ocr-language")}</div></details>` : ""}</section>
  ${preinstalled ? "" : `<section class="choice" id="assistants"><h2>${desktop ? t("assistants") : t("chooseAssistant")}</h2>${startupChoice}<p class="hint">${selective ? t("selectedAgents") : desktop ? t("installedAgents") : t("selectAgents")}</p><div class="cards">${cards("provider")}</div>${desktop ? desktopOpenAgents : ""}<p id="selection-hint" class="hint">${t("connectLater")}</p></section>`}${desktopSections}
  ${cards("expertise") ? `<section class="choice"><h2>${t("specialistAddons")}<span class="optional">${t("optional")}</span></h2><p class="hint">${t("addonHint")}</p><div class="cards">${cards("expertise")}</div></section>` : ""}${transcription ? `
  <section class="choice" id="transcription-order"><h2>${t("transcription")}</h2>
    <p class="hint">${t("transcriptionHint")}</p>
    <div class="fields"><label>${t("transcriptionFirst")}<select id="transcription-first" dir="ltr">
      <option value="openai">OpenAI</option><option value="azure">Microsoft Azure Speech</option></select></label>
      <button type="button" id="save-transcription-order" disabled>${t("saveTranscriptionOrder")}</button></div>
    <p role="status" aria-live="polite" id="transcription-note" class="hint"></p>
  </section>` : ""}</fieldset>
  <p id="setup-note" class="hint privacy">${unified ? setupApprovalHtml(locale) : defaults.preProject ? t("preProjectHint") : desktop ? t("desktopFiles") : t("cloudFiles")}</p><p id="download-summary" class="hint"></p><p id="initial-error" class="error" role="alert" dir="auto">${escape(error)}</p>
  <section id="project-folder-step" hidden aria-labelledby="project-folder-title"><h2 id="project-folder-title" tabindex="-1">${t("folderForProject")}</h2>
  <p>${platform === "linux" ? t("cloudFolderHint") : t("nativeFolderHint")}</p>
  <p id="folder-error" role="alert" class="error"></p><button id="open-project" type="button">${t("chooseProjectFolder")}</button> <button id="folder-back" type="button" class="secondary">${t("back")}</button></section>
  <div id="progress" hidden><p id="failure-banner" class="failure-banner" role="alert" aria-live="assertive" hidden>${t("failed")}</p><p id="status" role="status" aria-live="polite"></p><ol id="connection-help" hidden><li>${t("connectionHelp")}</li><li>${t("toolsHelp")}</li></ol><section id="host-status" lang="${locale === "he" ? "en" : locale}" dir="${locale === "he" ? "ltr" : direction(locale)}" hidden aria-label="${t("connections")}"></section><details id="diagnostic-section" hidden><summary>${t("diagnosticDetails")}</summary><div id="diagnostics" lang="en" dir="ltr"></div></details></div>
  <aside id="agent-visibility" hidden aria-labelledby="agent-visibility-title"><h2 id="agent-visibility-title">${t("visibilityHeading")}</h2>
  <p>${t("visibilityHint")}</p>
  <p>${t("hideExtension")} <strong dir="ltr">Disable (Workspace)</strong>. ${t("hideWarning")}</p>
  ${visibleHosts.map(host => `<button type="button" class="secondary" id="manage-${host}">${t("openExtension", { name: agentHosts[host].label })}</button>`).join("")}
  <p class="hint">${t("restoreExtension")}</p></aside>
  <div id="confirmation" hidden><h2>${defaults.maintenance ? t("reviewChanges") : (preinstalled ? t("reviewSetup") : t("readyToInstall"))}</h2><div id="summary"></div><details id="technical-section" hidden><summary>${t("details")}</summary><div id="technical-details"></div></details></div>
  <p id="background-note" class="hint" hidden>${t("backgroundHint")}</p>
  ${process.env.EDITORLM_DESKTOP_SESSION_FILE ? `<p><button type="button" id="desktop-diagnostics">${t("diagnostics")}</button></p>` : ""}
  <footer><button id="install" type="submit" disabled>${unified ? (defaults.preProject ? t("createOpen") : t("setUpProject")) : defaults.preProject ? t("continue") : defaults.maintenance ? desktop ? t("applySettings") : t("applyChanges") : t("reviewContinue")}</button><button id="confirm" type="button" hidden>${defaults.maintenance ? t("confirmChanges") : (preinstalled ? t("applySetup") : t("acceptInstall"))}</button><button id="cancel" class="secondary" type="button" hidden>${t("back")}</button><button type="button" id="retry" ${error ? "" : "hidden"}>${t("retry")}</button><button type="button" id="verify" hidden>${t("verify")}</button><button type="button" id="resume" data-action="resume" hidden>${t("retry")}</button><button type="button" id="done" hidden>${t("done")}</button><button type="button" id="close-page" class="secondary">${t("close")}</button>
  ${defaults.maintenance ? `<details id="maintenance"><summary>${t("reinstall")}</summary><p class="hint">${t("reinstallHint")}</p><button class="secondary" type="button" data-action="repair">${t("reinstall")}</button></details>` : ""}</footer></form></main>
  <script nonce="${nonce}">
const hostApi=acquireVsCodeApi(),defaults=${JSON.stringify(defaults).replace(/</g, "\\u003c")},saved=hostApi.getState();
${transcription ? `let orderPending=!!defaults.documentId&&saved?.revision===defaults.revision&&saved?.transcriptionOrderPending===true;` : ""}
const api={setState:value=>hostApi.setState(${transcription ? "orderPending?{...value,transcriptionOrderPending:true}:" : ""}value),postMessage:message=>hostApi.postMessage(defaults.documentId?{...message,documentId:defaults.documentId}:message)};
const fixedProviders=${JSON.stringify(preinstalled ? visibleHosts.map(host => agentHosts[host].providerId) : [])};
const sharedChoicesUnavailable=${JSON.stringify(sharedChoicesUnavailable)};
const unified=${JSON.stringify(unified)},releaseCatalog=${JSON.stringify(estimate).replace(/</g, "\\u003c")};
const previous=defaults.revision && saved?.revision===defaults.revision ? saved : defaults;
const locations={new:defaults.projectLocation||'',existing:defaults.existingLocation||''};
const displayLocation=value=>(${displaySetupLocation.toString()})(value,defaults.documentsRoot||'');
const form=document.querySelector('form'),el=id=>document.getElementById(id);const closeLabels=${JSON.stringify({ close: t("close"), background: t("background") })};let confirmationId,running=false,currentState='',partialAcknowledged=!defaults.incompleteSetup;
for(const input of form.querySelectorAll('input,select')){if(input.type==='checkbox')input.checked=(previous.ids||[]).includes(input.value);else if(previous[input.id])input.value=previous[input.id];}
if(el('folder-mode')){el('folder-mode').value=previous.folderMode||'new';el('project-name').value=previous.projectName||'';}
const projectNames=${JSON.stringify(projectNames)},languageCodes=${JSON.stringify(languageLocales)},languageDirections=${JSON.stringify(languageDirections)};
const displayCode=()=>el('interface').value;
const editableFields=['interface','conversation','artifact','folder-mode','project-name'];
let lastFocus=editableFields.includes(previous.focusField)?previous.focusField:undefined;
function updateDirections() {
  for(const id of ['interface','conversation','artifact']) el(id).dir=languageDirections[el(id).value];
}
el('interface').value=${JSON.stringify(locale)};
for(const id of ['conversation','artifact']) if(!Object.hasOwn(languageCodes,el(id).value)) el(id).value=${JSON.stringify(suggestion)};
updateDirections();
// The Mac's next-launch choice is a separate transaction. Only the project
// draft is stored in webview state, including when the window is closed.
const startup=${startupChoice ? "el('startup-mode')" : "null"},install=el('install'),projectLabel=install.textContent;
const startupLabels=${JSON.stringify(Object.fromEntries(visibleHosts.map(host => [agentHosts[host].providerId, agentHosts[host].label])))};
const startupText=${JSON.stringify({
    save:t("startupSave"),
    hint:t("startupHint"),
    empty:t("startupEmpty"),
    saved:t("startupSaved", { names: "{names}" }),
    changed:t("startupChanged"),
    busy:t("startupBusy"),
    missing:t("startupMissing", { names: "{names}" }),
    consent:t("startupConsent", { names: "{names}" })
  })};
let startupIds=defaults.startupAgentIds,projectIds=[],startupSaving;
if(startup) startup.checked=false;
${transcription ? `const first=el('transcription-first'),save=el('save-transcription-order'),note=el('transcription-note');
// VS Code can recreate this DOM from old HTML after the tab was hidden.
// Only the owner-bound host knows which order actually finished saving.
let expired=false;
el('reopen-settings').onclick=event=>{
  if(expired&&event.isTrusted)api.postMessage({action:'reopenSettings'});
};
// Retain only the fact that an uncommitted choice needs review. A provider
// in webview state is never an authority for the current project.
function pendingOrder(value){
  if(!defaults.documentId||orderPending===value)return;
  orderPending=value;
  const {transcriptionOrderPending,...draft}=hostApi.getState()||{};
  api.setState(draft);
}
document.addEventListener?.('visibilitychange',()=>{
  if(!expired&&!document.hidden&&!running&&!syncingOrder&&!savingOrder&&defaults.documentId)
    api.postMessage({action:'refreshTranscriptionOrder'});
});
let syncingOrder=!!defaults.documentId,suggested=syncingOrder?'':defaults.transcriptionFirst,savingOrder=false;
first.value=suggested;
first.disabled=syncingOrder;
save.disabled=true;
first.onchange=event=>{
  event.stopPropagation();
  if(expired||first.disabled||savingOrder)return;
  pendingOrder(first.value!==suggested);
  save.disabled=first.disabled||savingOrder||first.value===suggested;
  note.textContent='';
};
save.onclick=()=>{
  if(savingOrder||first.disabled||running||startup?.checked||save.disabled||first.value===suggested)return;
  savingOrder=save.disabled=first.disabled=el('interface').disabled=true;
  api.postMessage({action:'saveTranscriptionOrder',revision:defaults.revision,previous:suggested,provider:first.value});
};` : ""}
const selectedProviders=()=>[...form.querySelectorAll('input[name=provider]:checked')].map(input=>input.value);
function updateStartup(){
  const empty=!selectedProviders().length;
  install.disabled=empty||running||startupSaving;
  el('startup-note').textContent=empty?startupText.empty:startupText.hint;
}
function changeMode(){
  if(startup.checked) projectIds=selectedProviders();
  const ids=startup.checked?startupIds:projectIds;
  for(const box of form.querySelectorAll('input[name=provider]')) box.checked=ids.includes(box.value);
  install.textContent=startup.checked?startupText.save:projectLabel;
  el('startup-note').textContent='';
  update();
}
function selection(confirmed=false){return {revision:defaults.revision,ids:[...new Set([...fixedProviders,...[...form.querySelectorAll('input[type=checkbox]:checked')].map(input=>input.value)])],hosts:fixedProviders.length?fixedProviders:[...form.querySelectorAll('input[name=provider]:checked')].map(input=>input.value),interface:projectNames[displayCode()],conversation:el('conversation').value,artifact:el('artifact').value,...(el('folder-mode')?{folderMode:el('folder-mode').value,projectName:el('project-name').value}:{}),approved:confirmed&&unified};}
function update(){if(startup?.checked){updateStartup();return;}const {approved,...draft}=selection();api.setState({...draft,focusField:lastFocus});const selected=!!form.querySelector('input[name=provider]:checked');el('install').disabled=running||sharedChoicesUnavailable||!partialAcknowledged||${Boolean(error) && !defaults.selectionUnavailable};if(el('selection-hint'))el('selection-hint').hidden=selected;updateAgentVisibility();updateSummary();}
function updateSummary(){if(!unified)return;const chosen=new Set(['editorlm.core',...selection().ids]);let changed=true;while(changed){changed=false;for(const r of releaseCatalog)if(chosen.has(r.id))for(const d of r.dependencies)if(!chosen.has(d.id)){chosen.add(d.id);changed=true;}}const bytes=releaseCatalog.filter(r=>chosen.has(r.id)).reduce((n,r)=>n+r.assets.reduce((sum,a)=>sum+a.size,0),0);el('download-summary').textContent=${JSON.stringify(t("downloadSummary"))}+(bytes/1000000).toLocaleString(${JSON.stringify(locale)},{minimumFractionDigits:1,maximumFractionDigits:1})+' MB';if(el('folder-mode')){const fresh=el('folder-mode').value==='new';el('selected-location').textContent=displayLocation(locations[el('folder-mode').value])||${JSON.stringify(t("chooseExisting"))};el('name-field').hidden=!fresh;el('project-name').required=fresh;el('install').textContent=fresh?${JSON.stringify(t("createOpen"))}:${JSON.stringify(t("setupOpenFolder"))};el('destination').textContent=el('selected-location').textContent+(fresh?' / '+el('project-name').value:'');}}
function updateAgentVisibility(){if(${JSON.stringify(selective)}||fixedProviders.length){el('agent-visibility').hidden=true;return;}const selected=selection().hosts;let unselected=false;for(const host of ${JSON.stringify(visibleHosts)}){const button=el('manage-'+host);button.hidden=selected.includes('provider.'+host);unselected=unselected||!button.hidden;}el('agent-visibility').hidden=!partialAcknowledged||!!defaults.preProject||!unselected||running||!['','cancelled','completed'].includes(currentState);}
function choicesVisible(visible){el('choices').hidden=!visible;el('setup-note').hidden=!visible;if(el('maintenance'))el('maintenance').hidden=!visible;}
if(el('desktop-diagnostics'))el('desktop-diagnostics').onclick=()=>api.postMessage({action:'desktopDiagnostics'});
for(const button of document.querySelectorAll('[data-focus-host]'))button.onclick=()=>api.postMessage({action:'focusAgent',host:button.dataset.focusHost});
if(el('office-settings-button'))el('office-settings-button').onclick=()=>api.postMessage({action:'officeSettings'});
form.addEventListener('focusin',event=>{
  if(!running&&!startup?.checked&&editableFields.includes(event.target.id)){
    lastFocus=event.target.id;
    const {approved,...draft}=selection();
    api.setState({...draft,focusField:lastFocus});
  }
});
form.addEventListener('change',event=>{
  ${transcription ? `if(expired)return;if(savingOrder&&event.target.id==='interface'){el('interface').value=${JSON.stringify(locale)};return;}` : ""}
  if(startup && event.target===startup){changeMode();return;}
  if(startup?.checked){updateStartup();return;}
  updateDirections();
  update();
  const displayChanged=event.target.id==='interface';
  if(!sharedChoicesUnavailable && (defaults.preProject||defaults.saveUserDefaults)){
    api.postMessage({action:'saveDraft',...selection(),userDefaultsRevision:defaults.userDefaultsRevision,locale:displayCode(),displayChanged});
  } else if(displayChanged) api.postMessage({action:'locale',locale:displayCode(),revision:defaults.revision});
});
update();
form.addEventListener('submit',event=>{event.preventDefault();if(running||startupSaving||${transcription ? 'expired||savingOrder||' : ''}el('install').disabled)return;
  if(startup?.checked){
    const selected=selectedProviders();
    if(!selected.length)return;
    // Preserve the first assistant when the same set is saved again.
    const hosts=[...new Set([...startupIds.filter(id=>selected.includes(id)),...selected])];
    startupSaving=hosts;
    el('choices').disabled=true;
    install.disabled=true;
    api.postMessage({action:'saveStartupAgents',confirmed:true,hosts,revision:defaults.revision});
    return;
  }
  if(unified&&defaults.preProject){running=true;update();api.postMessage({action:'chooseProject',...selection(true)});return;}if(defaults.preProject){if(!el('project-folder-step').hidden){el('open-project').onclick();return;}choicesVisible(false);el('project-folder-step').hidden=false;el('install').hidden=true;el('project-folder-title').focus();return;}running=true;update();api.postMessage({action:'install',...selection(true)});});
if(el('choose-location'))el('choose-location').onclick=()=>{if(running)return;api.postMessage({action:'chooseLocation',folderMode:el('folder-mode').value});};
if(el('project-name'))el('project-name').oninput=update;
el('open-project').onclick=()=>{if(running)return;running=true;update();el('open-project').disabled=true;el('folder-back').disabled=true;el('folder-error').textContent='';api.postMessage({action:'chooseProject',...selection(true)});};
el('folder-back').onclick=()=>{if(running)return;el('project-folder-step').hidden=true;choicesVisible(true);el('install').hidden=false;el('install').focus();};
el('complete-setup').onclick=()=>{if(running)return;partialAcknowledged=true;el('complete-setup').hidden=true;choicesVisible(true);el('install').hidden=false;update();el('install').focus();};
el('retry').onclick=()=>api.postMessage({action:'catalog',locale:displayCode()});
el('verify').onclick=()=>{el('verify').disabled=true;api.postMessage({action:'verify'});};
el('done').onclick=()=>api.postMessage({action:'close'});
el('close-page').onclick=()=>api.postMessage({action:'dismiss'});
for(const host of ${JSON.stringify(visibleHosts)})el('manage-'+host).onclick=()=>{if(running||el('agent-visibility').hidden||el('manage-'+host).hidden)return;api.postMessage({action:'openAgentExtension',host});};
for(const button of document.querySelectorAll('[data-action]')){button.disabled=sharedChoicesUnavailable;button.onclick=()=>{if(sharedChoicesUnavailable)return;button.disabled=true;api.postMessage({action:button.dataset.action,...selection(),...(button.dataset.action==='repair'?{ids:defaults.ids}: {})});};}
for(const id of ['confirm','cancel'])el(id).onclick=()=>{api.postMessage({action:'confirmSetup',confirmationId,accepted:id==='confirm'});el('confirm').disabled=true;el('cancel').disabled=true;};
const states=${JSON.stringify(setupStates(locale, preinstalled))};
const agentChecks=${JSON.stringify({
    ready: t("readyAgent"), copilot: t("pendingCopilot"), failed: t("failedAgent"),
    pending: t(preinstalled ? "pendingAgent" : "pendingExtension"),
  })};
function showSummary(data){
  const summary=el('summary'),start=data.englishApprovalFrom;
  summary.replaceChildren();
  if(!Number.isSafeInteger(start)||start<=0||start>=data.summary.length){
    summary.textContent=data.summary;
    return;
  }
  summary.textContent=data.summary.slice(0,start);
  const consent=document.createElement('div');
  consent.lang='en';
  consent.dir='ltr';
  consent.textContent=data.summary.slice(start);
  summary.append(consent);
}
window.addEventListener('message',event=>{const data=event.data;
${transcription ? `if(expired)return;
if(data?.transcriptionInvalidated===true||data?.transcriptionUnavailable===true||typeof data?.transcriptionSaved==='boolean'||data?.transcriptionFirst){
  if(data.documentId!==defaults.documentId)return;
  if(data.transcriptionInvalidated===true){
    syncingOrder=savingOrder=running=false;
    expired=form.hidden=el('choices').disabled=install.disabled=el('interface').disabled=first.disabled=save.disabled=true;
    first.value=suggested='';
    note.textContent=${JSON.stringify(t("transcriptionRefresh"))};
    el('expired-settings').hidden=false;
    return;
  }
  if(data.transcriptionUnavailable===true){
    syncingOrder=savingOrder=el('interface').disabled=false;
    first.disabled=save.disabled=true;
    first.value=suggested='';
    note.textContent=${JSON.stringify(t("transcriptionUnavailable"))};
    return;
  }
  const known=data.transcriptionFirst==='openai'||data.transcriptionFirst==='azure';
  if(known&&(syncingOrder||!savingOrder||data.transcriptionSaved===false)){
    const changed=suggested!==data.transcriptionFirst;
    if(syncingOrder||!orderPending||!suggested)first.value=data.transcriptionFirst;
    suggested=data.transcriptionFirst;
    if(changed)note.textContent=orderPending?${JSON.stringify(t("transcriptionRestored"))}:'';
    else if(data.transcriptionSaved===false)note.textContent=${JSON.stringify(t("transcriptionSaveFailed"))};
    pendingOrder(first.value!==suggested);
    syncingOrder=false;
    savingOrder=first.disabled=el('interface').disabled=data.transcriptionSaving===true;
    save.disabled=savingOrder||first.value===suggested;
    return;
  }
  if(!savingOrder||typeof data.transcriptionSaved!=='boolean')return;
  if(data.transcriptionSaved){suggested=first.value=known?data.transcriptionFirst:first.value;pendingOrder(false);}
  savingOrder=first.disabled=el('interface').disabled=false;
  save.disabled=first.value===suggested;
  note.textContent=data.transcriptionSaved?${JSON.stringify(t("transcriptionSaved"))}:${JSON.stringify(t("transcriptionSaveFailed"))};
  return;
}` : ""}
if(startup && data.startupResult && startupSaving){
  const savedHosts=startupSaving;
  startupSaving=undefined;
  el('choices').disabled=false;
  if(data.startupResult==='saved'){
    startupIds=savedHosts;
    startup.checked=false;
    changeMode();
  }else updateStartup();
  const ids=data.startupResult==='saved'?savedHosts:data.startupHostIds;
  const names=Array.isArray(ids)?ids.filter(id=>savedHosts.includes(id)&&Object.hasOwn(startupLabels,id))
    .map(id=>'\\u2068'+startupLabels[id]+'\\u2069').join(', '):'';
  const text=Object.hasOwn(startupText,data.startupResult)?startupText[data.startupResult]:startupText.changed;
  el('startup-note').textContent=text.includes('{names}')&&!names?startupText.changed:text.replace('{names}',names);
  return;
}
if(typeof data.location==='string'){locations[data.folderMode==='existing'?'existing':'new']=data.location;update();return;}
if(data.folderError){running=false;update();el('open-project').disabled=false;el('folder-back').disabled=false;el(unified?'initial-error':'folder-error').textContent=data.folderError;return;}
if(data.resumeChoices){running=false;el('choices').disabled=false;el('project-folder-step').hidden=true;el('install').hidden=false;el('open-project').disabled=false;el('folder-back').disabled=false;choicesVisible(true);update();return;}
if(data.confirmationId){el('partial-setup').hidden=true;confirmationId=data.confirmationId;el('agent-visibility').hidden=true;showSummary(data);el('technical-details').textContent=data.details||'';el('technical-section').hidden=!data.details;for(const id of ['confirmation','confirm','cancel'])el(id).hidden=false;el('confirm').disabled=false;el('cancel').disabled=false;el('install').hidden=true;el('progress').hidden=true;choicesVisible(false);el('choices').disabled=true;el('confirm').focus();return;}
if(data.hosts){const box=el('host-status');box.replaceChildren();box.hidden=!data.hosts.length||['awaiting_confirmation','downloading','verifying','applying','cancelled'].includes(data.state);for(const host of data.hosts){
const row=document.createElement('div');row.className='host-row'+(host.ready?' ready':host.pending?' pending':data.state==='failed'?' failed':'');

row.textContent=(${JSON.stringify(Object.fromEntries(visibleHosts.map(host => [host, agentHosts[host].label])))}[host.host])+' — '+(host.ready?agentChecks.ready:host.pending?(host.host==='github-copilot'?agentChecks.copilot:agentChecks.pending):agentChecks.failed);
if(host.pending&&host.host==='github-copilot'&&data.state==='failed'){const configure=document.createElement('button');configure.type='button';configure.textContent=${JSON.stringify(t("setupCopilot"))};configure.onclick=()=>{configure.disabled=true;api.postMessage({action:'configureCopilot'});};row.append(' ',configure);}
if(${!preinstalled} && !host.ready && (data.hosts.every(other=>other.pending)||data.hosts.some(other=>other.host!==host.host && other.ready)) && !['awaiting_confirmation','downloading','verifying','applying','completed'].includes(data.state)){const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent=${JSON.stringify(t("deselect"))};remove.onclick=()=>{remove.disabled=true;api.postMessage({action:'deselectHost',host:host.host});};row.append(' ',remove);}box.append(row);}}

if(data.reviewFailed){running=false;choicesVisible(true);el('choices').disabled=false;el('install').hidden=false;el('progress').hidden=false;el('status').className='error';el('status').textContent=data.reviewFailed;update();return;}
if(data.state){const state=data.state,partial=state==='failed'&&data.hosts?.some(host=>host.pending),ready=data.hosts?.some(host=>host.ready),changed=currentState!==state;currentState=state;const background=!data.canResume&&['downloading','verifying','applying'].includes(state);el('background-note').hidden=!background;el('close-page').textContent=background?closeLabels.background:closeLabels.close;running=!data.canResume&&['awaiting_confirmation','downloading','verifying','applying'].includes(state);el('choices').disabled=running||state==='failed';choicesVisible(state==='cancelled');if(el('maintenance')&&state==='failed')el('maintenance').hidden=false;el('install').hidden=state!=='cancelled';el('verify').hidden=state!=='awaiting_host_reload'&&!partial;el('verify').disabled=false;el('resume').hidden=state!=='failed'&&!data.canResume;el('resume').disabled=false;el('done').hidden=state!=='completed';el('connection-help').hidden=!data.hosts?.length||(state!=='completed'&&!(partial&&ready));el('failure-banner').hidden=state!=='failed';el('failure-banner').className='failure-banner'+(partial?' attention':'');el('failure-banner').textContent=partial?${JSON.stringify(t("partial"))}:${JSON.stringify(t("failed"))};if(state!=='awaiting_confirmation')for(const id of ['confirmation','confirm','cancel'])el(id).hidden=true;el('progress').hidden=state==='awaiting_confirmation'&&!el('confirmation').hidden;el('status').className=partial?'':data.error||state==='failed'?'error':'';el('status').dir=data.error?'auto':${JSON.stringify(direction(locale))};el('status').lang=${JSON.stringify(locale)};el('status').textContent=data.error||data.agentProgress||(data.canResume?${JSON.stringify(t("interrupted"))} :states[state])||${JSON.stringify(t("working"))};el('diagnostics').textContent=data.details||'';el('diagnostic-section').hidden=!data.details;update();if(changed&&state==='completed')el('done').focus();if(changed&&state==='cancelled')el('install').focus();if(changed&&state==='failed')el('resume').focus();}
else if(data.status){if(!confirmationId||el('confirmation').hidden){running=false;el('choices').disabled=false;}el('progress').hidden=false;el('status').className='error';el('status').dir='auto';el('status').lang=${JSON.stringify(locale)};el('status').textContent=data.status;el('verify').disabled=false;el('resume').disabled=false;for(const button of document.querySelectorAll('[data-action]'))button.disabled=sharedChoicesUnavailable;update();}
});
if(defaults.incompleteSetup){choicesVisible(false);el('install').hidden=true;el('complete-setup').focus();}
if(defaults.reviewToken){running=true;choicesVisible(false);el('install').hidden=true;el('progress').hidden=false;el('status').textContent=states.awaiting_confirmation;update();}
if(defaults.localeRefresh && !el('choices').hidden){
  const focus=defaults.focusLanguage?'interface':lastFocus;
  if(focus) el(focus)?.focus();
}
if(defaults.localeRefresh) api.postMessage({action:'localeReady'});
else api.postMessage({action:'ready',...(defaults.reviewToken?{reviewToken:defaults.reviewToken}:{})});
(${mountSetupFolderTree.toString()})(document,window,message=>api.postMessage(message),${rtl},${JSON.stringify(folderTreeText(locale))});
</script></body></html>`;
}
