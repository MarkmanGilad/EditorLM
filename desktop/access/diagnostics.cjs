'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

// Application and extension metadata use the updater's three-part version
// format. Only the OS release may have a fourth component.
const version = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value) ? value : 'unknown';
const systemVersion = value => typeof value === 'string' && /^\d{1,8}(?:\.\d{1,8}){1,3}$/.test(value) ? value : 'unknown';
const agentIds = {codex:'openai.chatgpt', claude:'anthropic.claude-code'};
const issues = Object.freeze({
  source_locked:'קובץ נעול או בשמירה', source_registry_failed:'תקלה ברישום מסמכים',
  source_ocr_consent:'חסר אישור OCR', source_ocr_allowance:'מגבלת עמודים לזיהוי טקסט',
  source_ocr_failed:'תקלה בזיהוי טקסט', source_index_failed:'תקלה בהכנה לחיפוש',
  source_review_failed:'תקלה בבדיקת מקור', source_pdf_failed:'תקלה בעיבוד PDF',
  source_office_failed:'תקלה בעיבוד מסמך Office', source_email_failed:'תקלה בעיבוד דואר',
  source_text_failed:'תקלה בעיבוד טקסט', source_other_failed:'תקלה בעיבוד מסמך',
  project_setup_failed:'תקלה בהכנת הפרויקט',
});
function issueCode(route) {
  if (typeof route !== 'string' || !route.startsWith('/issue-')) return;
  const code = route.slice(7);
  if (Object.hasOwn(issues, code)) return code;
}
// Only the desktop gate can add these classifications. Never include a path,
// shell exception, URL or free text from the editor in a support event.
const updateLabels = Object.freeze({
  update_window_failed:'חלון העדכון לא נפתח',
  update_save_incomplete:'השמירה לפני עדכון לא הושלמה',
  update_windows_waiting:'ממתינים לפתיחת המתקין ב־Windows',
  update_wait_cancelled:'ההמתנה לפתיחת המתקין בוטלה',
  update_windows_timeout:'לא התקבלה תשובה מ־Windows לפתיחת המתקין',
  update_windows_stopped:'פתיחת המתקין נעצרה ב־Windows',
});
// Keep the local diagnosis precise while preserving the server's fixed schema.
const localAgentLabels = Object.freeze({
  agent_engine_timeout:'בדיקת הפעלת Codex לא הסתיימה בזמן',
  agent_registration:'רישום הסוכן או אימות הקבצים נכשלו',
});
function agentFailureCode(reason) {
  return typeof reason === 'string' && Object.hasOwn(localAgentLabels, reason) ? reason : 'agent_install_failed';
}
const labels = {...issues, ...updateLabels, ...localAgentLabels, account_unavailable:'שירות החשבון לא זמין', sign_in_required:'נדרשת כניסה',
  subscription_required:'נדרש מנוי', update_failed:'עדכון נכשל', agent_install_failed:'הכנת סוכן נכשלה'};

// Keep local-only classifications for the optional explanation. Rebuild
// the intake schema field by field before preview, save or either delivery.
const allowedCodes = new Set([...Object.keys(labels),'startup','workbench_ready','workspace_ready']);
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
    const sentCode=!local && Object.hasOwn(localAgentLabels,code) ? 'agent_install_failed' : code;
    recent.push({code:sentCode,time});
    if (recent.length>12) recent.shift();
  }
  return {schema,platform,arch,osVersion:systemVersion(osVersion),base:version(base),components:version(components),
    agents:{codex:status(agents.codex),claude:status(agents.claude)},
    tools:{python,node,pandoc,office},access,events:recent,time};
}

const english = {
  source_locked:'File locked or being saved',source_registry_failed:'Document registration failed',
  source_ocr_consent:'OCR permission needed',source_ocr_allowance:'OCR page limit reached',
  source_ocr_failed:'OCR failed',source_index_failed:'Search preparation failed',
  source_review_failed:'Source review failed',source_pdf_failed:'PDF processing failed',
  source_office_failed:'Office document processing failed',source_email_failed:'Email processing failed',
  source_text_failed:'Text processing failed',source_other_failed:'Document processing failed',
  project_setup_failed:'Project setup failed',account_unavailable:'Account service unavailable',
  sign_in_required:'Sign-in required',subscription_required:'Subscription required',update_failed:'Update failed',
  agent_install_failed:'Assistant setup failed',agent_engine_timeout:'Codex startup check timed out',
  agent_registration:'Assistant registration or file verification failed',
  update_window_failed:'Update window unavailable',update_save_incomplete:'Save did not finish',
  update_windows_waiting:'Waiting for the Windows installer',update_wait_cancelled:'Installer wait cancelled',
  update_windows_timeout:'Windows installer timed out',update_windows_stopped:'Windows installer stopped',
};
function summary(report,he=true) {
  const names=he ? labels : english;
  const recent = [...new Set(report.events.map(event=>allowedCodes.has(event?.code) && names[event.code]).filter(Boolean))].slice(-4);
  return recent.join(' · ') || (he ? 'בדיקת התקנה והפעלה' : 'Installation and startup check');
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
    if (error?.status !== 400 || !report.events.some(e => Object.hasOwn(updateLabels,e.code))) throw error;
    const events = report.events.filter(e => !Object.hasOwn(updateLabels,e.code));
    return send({...report, events});
  }
}

function diagnosticAction({collectReport,dialog,send}) {
  let busy = false;
  return async function showDiagnostics(locale='he') {
    if (busy) return;
    const he=/^(he|iw)(-|$)/i.test(locale);
    const t=(en,hebrew)=>he ? hebrew : en;
    busy = true;
    try {
      const local = technicalReport(await collectReport(),true);
      const report = technicalReport(local);
      const json = JSON.stringify(report,null,2);
      const save = async () => {
        const result = await dialog.showSaveDialog({defaultPath:'EditorLM-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]});
        if (result.filePath && !result.canceled) await fs.writeFile(result.filePath,json+'\n',{mode:0o600});
      };
      const options = {type:'question',message:t('Send a report to EditorLM Support?', 'לשלוח דוח תקלה לתמיכת EditorLM?'),
        detail:t('The report contains technical data only. It excludes personal details and the contents of documents and chats.',
          'הדוח כולל מידע טכני בלבד. לא נשלחים מסמכים, תוכן שיחות או פרטים אישיים.'),
        buttons:he ? ['שלח לתמיכה','שמור במחשב','ביטול','הצג את הדוח המלא'] :
          ['Send to Support','Save locally','Cancel','View full report'],defaultId:2,cancelId:2};
      let answer = await dialog.showMessageBox(options);
      if (answer.response === 3) answer = await dialog.showMessageBox({...options,
        message:options.message+'\n'+t('Local diagnosis — ','אבחון מקומי — ')+summary(local,he),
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
          message:t('Support did not confirm receipt.', 'לא התקבל אישור קליטה מהתמיכה.'),
          buttons:he ? ['שמור דוח במחשב','סגור'] : ['Save report locally','Close'],defaultId:1,cancelId:1});
        if (choice.response === 0) await save();
        return;
      }
      await dialog.showMessageBox({type:'info',message:t('Support received your report','הדוח התקבל בתמיכה'),detail:supportNumber});
    } catch {
      await dialog.showMessageBox({type:'warning',
        message:t('Could not prepare or save the diagnostic report.','לא ניתן להכין או לשמור את דוח האבחון.')});
    } finally { busy = false; }
  };
}
module.exports = {collect,diagnosticAction,issueCode,summary,sendReport,agentFailureCode};
