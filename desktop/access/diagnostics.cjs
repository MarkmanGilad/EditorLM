'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {message, isLocale} = require('./languages.js');
const {messages, approval} = require('./diagnostic-text.cjs');

// Application and extension metadata use the updater's three-part version
// format. Only the OS release may have a fourth component.
const version = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value) ? value : 'unknown';
const systemVersion = value => typeof value === 'string' && /^\d{1,8}(?:\.\d{1,8}){1,3}$/.test(value) ? value : 'unknown';
const agentIds = {codex:'openai.chatgpt', claude:'anthropic.claude-code'};
// The transport and local routes use a fixed allowlist independent of wording.
const issues = new Set([
  'source_locked','source_registry_failed','source_ocr_consent','source_ocr_allowance',
  'source_ocr_failed','source_index_failed','source_review_failed','source_pdf_failed',
  'source_office_failed','source_email_failed','source_text_failed','source_other_failed',
  'project_setup_failed'
]);
function issueCode(route) {
  if (typeof route !== 'string' || !route.startsWith('/issue-')) return;
  const code = route.slice(7);
  if (issues.has(code)) return code;
}
// Only the desktop gate can add these classifications. Never include a path,
// shell exception, URL or free text from the editor in a support event.
const updateCodes = new Set([
  'update_window_failed','update_save_incomplete','update_windows_waiting',
  'update_wait_cancelled','update_windows_timeout','update_windows_stopped'
]);
// Keep the local diagnosis precise while preserving the server's fixed schema.
const localAgentCodes = new Set(['agent_engine_timeout','agent_registration']);
function agentFailureCode(reason) {
  return localAgentCodes.has(reason) ? reason : 'agent_install_failed';
}
const described = new Set([...issues, ...updateCodes, ...localAgentCodes, 'account_unavailable',
  'sign_in_required','subscription_required','update_failed','agent_install_failed']);

// Keep local-only classifications for the optional explanation. Rebuild
// the intake schema field by field before preview, save or either delivery.
const allowedCodes = new Set([...described,'startup','workbench_ready','workspace_ready']);
const timestamp = n => Number.isSafeInteger(n) && n >= 0 && n <= 4102444800;
function technicalReport({schema,platform,arch,osVersion,base,components,access,time,agents,tools,events}, local=false) {
  if (schema!==1 || !timestamp(time) || !Array.isArray(events) ||
      !(platform==='windows' && arch==='x64' || platform==='macos' && arch==='arm64') ||
      !['open','locked'].includes(access)) throw Error('Invalid diagnostic fields');
  const {python,node,pandoc,office}=tools;
  if (![python,node,pandoc,office].every(flag=>typeof flag==='boolean')) throw Error('Invalid tool status');
  const status = v=>v==='missing' ? v : version(v);
  const recent=[];
  for(const entry of events) {
    if (!entry || typeof entry!=='object') continue;
    const {code,time}=entry;
    if (!allowedCodes.has(code) || !timestamp(time)) continue;
    const sentCode=!local && localAgentCodes.has(code) ? 'agent_install_failed' : code;
    recent.push({code:sentCode,time});
    if (recent.length>12) recent.shift();
  }
  return {schema,platform,arch,osVersion:systemVersion(osVersion),base:version(base),components:version(components),
    agents:{codex:status(agents.codex),claude:status(agents.claude)},
    tools:{python,node,pandoc,office},access,events:recent,time};
}

function summary(report,locale='en') {
  const recent = [...new Set(report.events.map(event=>event?.code).filter(code=>described.has(code)))].slice(-4);
  return recent.map(code=>message(messages,locale,code)).join(' · ') || message(messages,locale,'installation');
}

async function collect({base, componentVersion, appRoot, extensionsRoot, accessState, events}) {
  let installed = [];
  try {
    const entries = JSON.parse(await fs.readFile(path.join(extensionsRoot, 'extensions.json'), 'utf8'));
    if (Array.isArray(entries)) installed = entries;
  } catch { /* A first launch has no user extensions yet. */ }
  const agents = {};
  for (const [name,id] of Object.entries(agentIds)) {
    const item = installed.find(entry => entry?.identifier?.id === id);
    agents[name] = item ? version(item.version) : 'missing';
  }
  const windows = process.platform === 'win32';
  const tools = {};
  for (const [name,relative] of Object.entries({
    python:windows ? 'python/python.exe':'python/bin/python3',
    node:windows ? 'node/node.exe':'node/node',
    pandoc:windows ? 'pandoc/pandoc.exe':'pandoc/pandoc',
    office:windows ? 'office/program/soffice.exe':'office/LibreOffice.app/Contents/MacOS/soffice'
  })) {
    tools[name] = await fs.stat(path.join(appRoot,'editorlm-runtime',relative)).then(s=>s.isFile(),()=>false);
  }
  return technicalReport({schema:1,platform:windows?'windows':'macos',arch:process.arch,osVersion:os.release(),
    base,components:componentVersion || base,agents,tools,access:accessState,
    events,time:Math.floor(Date.now()/1000)}, true);
}

// An older intake rejects unknown codes before storing a report. Retry only
// that rejection, with a subset of the same approved fields. An ambiguous
// delivery (network, timeout or server error) must never duplicate a report.
async function sendReport(report, send) {
  report = technicalReport(report);
  // Keep the approved snapshot private even if the first transport mutates its copy.
  try { return await send(structuredClone(report)); }
  catch (error) {
    if (error?.status !== 400 || !report.events.some(e => updateCodes.has(e.code))) throw error;
    const events = report.events.filter(e => !updateCodes.has(e.code));
    return send({...report, events});
  }
}

function diagnosticAction({collectReport,dialog,send}) {
  let busy = false;
  return async function showDiagnostics(requested) {
    if (busy) return;
    const locale = isLocale(requested) ? requested : 'en';
    const t = key => message(messages,locale,key);
    busy = true;
    try {
      const local = technicalReport(await collectReport(),true);
      const report = technicalReport(local);
      const json = JSON.stringify(report,null,2);
      const save = async () => {
        const result = await dialog.showSaveDialog({defaultPath:'EditorLM-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]});
        if (result.filePath && !result.canceled) await fs.writeFile(result.filePath,json+'\n',{mode:0o600});
      };
      const options = {type:'question', ...approval(locale),
        buttons:[t('send'), t('save'), t('cancel'), t('view')], defaultId:2, cancelId:2};
      let answer = await dialog.showMessageBox(options);
      if (answer.response === 3) answer = await dialog.showMessageBox({...options,
        message:options.message+'\n'+t('local')+' — '+summary(local,locale),
        detail:json,buttons:options.buttons.slice(0,3)});
      if (answer.response === 1) return await save();
      if (answer.response !== 0) return;
      let supportNumber;
      try {
        supportNumber = (await sendReport(report, send))?.supportNumber;
        if (typeof supportNumber !== 'string' || !/^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(supportNumber))
          throw Error('Invalid receipt');
      } catch {
        const choice = await dialog.showMessageBox({type:'warning',
          message:t('noReceipt'), buttons:[t('saveReport'),t('close')],defaultId:1,cancelId:1});
        if (choice.response === 0) await save();
        return;
      }
      await dialog.showMessageBox({type:'info',message:t('received'),detail:supportNumber});
    } catch {
      await dialog.showMessageBox({type:'warning',
        message:t('saveFailed')});
    } finally { busy = false; }
  };
}
module.exports = {collect,diagnosticAction,issueCode,summary,sendReport,agentFailureCode};
