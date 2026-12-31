'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const version = value => typeof value === 'string' && /^\d{1,8}(?:\.\d{1,8}){1,3}$/.test(value) ? value : 'unknown';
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

function summary(report) {
  const recent = [...new Set(report.events.map(event=>labels[event.code]).filter(Boolean))].slice(-4);
  return [
    recent.length ? recent.join(' · ') : 'בדיקת התקנה והפעלה',
    'EditorLM ' + report.components + ' · ' + (report.platform === 'windows' ? 'Windows' : 'macOS'),
    'הדוח כולל גרסאות, זמני אירועים, מצב הכניסה, זמינות הכלים וסוגי תקלות.',
    'לא נשלחים מסמכים, שמות קבצים, נתיבים, כתובת דוא״ל או תוכן שיחות. אחרי השליחה יופיע מספר פנייה.',
  ].join('\n\n');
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
  return {schema:1,platform:windows?'windows':'macos', arch:process.arch, osVersion:version(os.release()),
    base:version(base), components:version(componentVersion || base), agents, tools, access:accessState,
    events:events.map(({code,time})=>({code,time})), time:Math.floor(Date.now()/1000)};
}

// An older intake rejects unknown codes before storing a report. Retry only
// that rejection, with a subset of the same approved fields. An ambiguous
// delivery (network, timeout or server error) must never duplicate a report.
async function sendReport(report, send) {
  const events = report.events.map(event => Object.hasOwn(localAgentLabels, event.code)
    ? {code:'agent_install_failed', time:event.time} : event);
  report = {...report, events};
  try { return await send(report); }
  catch (error) {
    if (error?.status !== 400 || !report.events.some(e => Object.hasOwn(updateLabels,e.code))) throw error;
    const events = report.events.filter(e => !Object.hasOwn(updateLabels,e.code));
    return send({...report, events});
  }
}

function diagnosticAction({collectReport,dialog,send}) {
  let busy = false;
  return async function showDiagnostics() {
    if (busy) return;
    busy = true;
    try {
      const report = await collectReport();
      const json = JSON.stringify(report,null,2);
      const save = async () => {
        const result = await dialog.showSaveDialog({defaultPath:'EditorLM-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]});
        if (result.filePath && !result.canceled) await fs.writeFile(result.filePath,json+'\n',{mode:0o600});
      };
      const options = {type:'question',message:'לשלוח דוח תקלה לתמיכת EditorLM?',
        detail:summary(report),buttons:['שלח לתמיכה','שמור במחשב','ביטול','הצג את הדוח המלא'],defaultId:2,cancelId:2};
      let answer = await dialog.showMessageBox(options);
      if (answer.response === 3) answer = await dialog.showMessageBox({...options,detail:json,buttons:options.buttons.slice(0,3)});
      if (answer.response === 1) return await save();
      if (answer.response !== 0) return;
      let receipt;
      try {
        receipt = await sendReport(report, send);
        if (!/^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(receipt?.supportNumber)) throw Error('Invalid receipt');
      } catch {
        const choice = await dialog.showMessageBox({type:'warning',message:'לא התקבל אישור קליטה מהתמיכה.',
          buttons:['שמור דוח במחשב','סגור'],cancelId:1});
        if (choice.response === 0) await save();
        return;
      }
      await dialog.showMessageBox({type:'info',message:'הדוח התקבל בתמיכה',detail:receipt.supportNumber});
    } catch {
      await dialog.showMessageBox({type:'warning',message:'לא ניתן להכין או לשמור את דוח האבחון.'});
    } finally { busy = false; }
  };
}
module.exports = {collect,diagnosticAction,issueCode,summary,sendReport,agentFailureCode};
