'use strict';
// Operator tool. The Azure CLI handles sign-in. The VM returns counters or a limited receipt, never the report.
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const labels = {
  account_unavailable:'שירות החשבון אינו זמין', sign_in_required:'נדרשה כניסה לחשבון',
  subscription_required:'נדרש מנוי', update_failed:'עדכון', agent_install_failed:'התקנת סוכן',
  update_window_failed:'פתיחת חלון העדכון נכשלה', update_save_incomplete:'שמירה לפני עדכון לא הושלמה',
  update_windows_waiting:'ממתינים לפתיחת המתקין ב־Windows', update_wait_cancelled:'המתנה לפתיחת המתקין בוטלה',
  update_windows_timeout:'אין מענה מ־Windows לפתיחת המתקין', update_windows_stopped:'פתיחת המתקין נעצרה ב־Windows',
  project_setup_failed:'הכנת פרויקט', source_locked:'קובץ נעול', source_registry_failed:'רישום מסמך',
  source_ocr_consent:'נדרש אישור לזיהוי טקסט', source_ocr_allowance:'מכסת זיהוי טקסט',
  source_ocr_failed:'זיהוי טקסט', source_index_failed:'הכנה לחיפוש', source_review_failed:'בדיקת מסמך',
  source_pdf_failed:'מסמך PDF', source_office_failed:'מסמך Office', source_email_failed:'הודעת דואר',
  source_text_failed:'מסמך טקסט', source_other_failed:'עיבוד מסמך אחר',
};
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const validVersion = value => /^(windows|macos)\/(unknown|\d{1,8}(?:\.\d{1,8}){1,3})$/.test(value);
const versionLabel = value => value.replace('windows/','Windows ').replace('macos/','macOS ').replace('unknown','(גרסה לא ידועה)');

function response(stdout) {
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('{'));
  if (lines.length !== 1) throw Error('missing_summary');
  return JSON.parse(lines[0]);
}

function parseSummary(stdout, days) {
  const {days:period, received, versions, reports_by_issue:issues, unreadable} = response(stdout);
  if (period !== days || !validCount(received) || !validCount(unreadable) ||
      [versions, issues].some(table => !table || Array.isArray(table) || typeof table !== 'object') ||
      Object.entries(versions).some(([key,n]) => !validVersion(key) || !validCount(n)) ||
      Object.values(versions).reduce((total,n) => total+n, 0) !== received ||
      Object.entries(issues).some(([key,n]) => !Object.hasOwn(labels,key) || !validCount(n) || n > received))
    throw Error('invalid_summary');
  return {days,received,versions,issues,unreadable};
}

function readSummary(args, run=spawnSync) {
  if (args.length && (args.length !== 2 || args[0] !== '--days' || !/^(?:[1-9]|[1-8]\d|90)$/.test(args[1])))
    throw Error('bad_days');
  const days = Number(args[1] || 30);
  return parseSummary(invoke('desktop_diagnostics.py --days '+days, run),days);
}

function invoke(operation, run) {
  const azure = path.join(process.env.ProgramFiles || 'C:\\Program Files','Microsoft SDKs','Azure','CLI2','python.exe');
  const usePython = process.platform === 'win32' && fs.existsSync(azure);
  const command = 'cd /opt/editorlm-accounts/current/site && /opt/editorlm-accounts/venv/bin/python -B '+operation;
  const result = run(usePython ? azure : 'az', [
    ...(usePython ? ['-IBm','azure.cli'] : []), 'vm','run-command','invoke',
    '--resource-group','RG-EDITORLM-BILLING-TEST-ILC','--name','editorlm-billing-test',
    '--command-id','RunShellScript','--scripts',command,'--only-show-errors','--query','value[0].message','-o','tsv',
  ],{encoding:'utf8',timeout:120000,windowsHide:true,stdio:['ignore','pipe','pipe']});
  if (result.error || result.status !== 0) throw Error('support_service_unavailable');
  return result.stdout;
}

function ticketDigest(number) {
  const id = number.replace(/[\u200e\u200f\u2066-\u2069]/g,'').trim().replace(/[\u05be\u2010-\u2014]/g,'-');
  if (!/^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$/i.test(id)) throw Error('bad_ticket');
  return createHash('sha256').update(id.toUpperCase(),'ascii').digest('hex');
}

function readTicket(number, run=spawnSync) {
  // Only a fixed-length hex digest is interpolated. Never pass the user's
  // input to a shell, put the support number in VM logs, or fetch a report.
  const digest = ticketDigest(number);
  const program = fs.readFileSync(path.join(__dirname,'desktop-support-ticket.py'),'utf8').replace(/\r\n/g,'\n');
  const data = response(invoke("- "+digest+" <<'ELM_TICKET'\n"+program+"\nELM_TICKET",run));
  if (data.state === 'missing' || data.state === 'unreadable') return {state:data.state};
  const {version, received, issues} = data;
  if (data.state !== 'received' || typeof version !== 'string' || !validVersion(version) ||
      !validCount(received) || received>4102444800 || !Array.isArray(issues) || issues.length>12 ||
      issues.some(key => typeof key !== 'string' || !Object.hasOwn(labels,key))) throw Error('invalid_ticket');
  return {state:'received',version,received,issues:[...new Set(issues)]};
}

function formatTicket(ticket) {
  if (ticket.state === 'missing') return 'הפנייה לא נמצאה. יש לבדוק את המספר או אם תקופת השמירה הסתיימה.';
  if (ticket.state === 'unreadable') return 'הפנייה נמצאה, אך אי אפשר לקרוא את פרטי האבחון.';
  const when = new Date(ticket.received*1000).toLocaleString('he-IL',{timeZone:'Asia/Jerusalem',dateStyle:'short',timeStyle:'short'});
  return ['הפנייה התקבלה בשירות התמיכה.', 'מועד הקליטה בשעון ישראל   '+when, versionLabel(ticket.version),
    ticket.issues.length ? 'אירועים בדוח   '+ticket.issues.map(key=>labels[key]).join(' · ') : 'בדוח לא נרשם סוג תקלה מפורט.'].join('\n');
}

function formatSummary({days,received,versions,issues,unreadable}) {
  const lines = ['דיווחי תקלות של EditorLM למחשב', 'ב־'+days+' הימים האחרונים התקבלו '+received+' דוחות.'];
  const descending = table => Object.entries(table).sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]));
  if (received) {
    lines.push('', 'לפי מערכת וגרסת רכיבים');
    for (const [key,n] of descending(versions)) lines.push('  '+versionLabel(key)+'   '+n);
    lines.push('', 'מספר הדוחות שבהם נרשם כל אירוע');
    for (const [key,n] of descending(issues)) lines.push('  '+labels[key]+'   '+n);
    if (!Object.keys(issues).length) lines.push('לא נרשמו אירועים נוספים.');
  }
  if (unreadable) lines.push('דוחות שלא ניתן לקרוא   '+unreadable);
  lines.push('', 'דוח יכול לכלול כמה אירועים. מספר הדוחות אינו מעיד על מספר המשתמשים.');
  return lines.join('\n');
}

async function main(args) {
  try {
    if (args.length===1 && args[0]==='--ticket') {
      const input = require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout});
      let number;
      try { number = await input.question('הדבק את מספר הפנייה המתחיל ב־ELM ולחץ Enter. לביטול לחץ Enter בלבד.\n'); }
      finally { input.close(); }
      if (!number.trim()) return;
      ticketDigest(number);
      console.error('בודק אם הפנייה התקבלה. הבדיקה עשויה להימשך כדקה.');
      console.log(formatTicket(readTicket(number)));
      return;
    }
    console.error('בודק את מספר הדוחות שהתקבלו. הבדיקה עשויה להימשך כדקה.');
    console.log(formatSummary(readSummary(args)));
  } catch (error) {
    console.error(error.message === 'bad_ticket' ? 'מספר הפנייה אמור להיות בתבנית ‎ELM-ABCD-2345‎.' :
      error.message === 'bad_days' ? 'יש לציין מספר ימים בין 1 ל־90 באמצעות ‎--days.' :
      'לא ניתן לקבל תשובה משירות התמיכה. בדוק את החיבור ל־Azure CLI ואת הרשאות הניהול, ונסה שוב.');
    process.exitCode = 1;
  }
}
if (require.main === module) main(process.argv.slice(2));
module.exports = {readSummary, formatSummary, readTicket, formatTicket};
