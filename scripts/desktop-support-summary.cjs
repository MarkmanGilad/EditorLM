'use strict';
// Operator tool. The Azure CLI handles sign-in. The VM returns counters only.
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const labels = {
  account_unavailable:'שירות החשבון אינו זמין', sign_in_required:'נדרשה כניסה לחשבון',
  subscription_required:'נדרש מנוי', update_failed:'עדכון', agent_install_failed:'התקנת סוכן',
  project_setup_failed:'הכנת פרויקט', source_locked:'קובץ נעול', source_registry_failed:'רישום מסמך',
  source_ocr_consent:'נדרש אישור לזיהוי טקסט', source_ocr_allowance:'מכסת זיהוי טקסט',
  source_ocr_failed:'זיהוי טקסט', source_index_failed:'הכנה לחיפוש', source_review_failed:'בדיקת מסמך',
  source_pdf_failed:'מסמך PDF', source_office_failed:'מסמך Office', source_email_failed:'הודעת דואר',
  source_text_failed:'מסמך טקסט', source_other_failed:'עיבוד מסמך אחר',
};
const validCount = n => Number.isSafeInteger(n) && n >= 0;

function parseSummary(stdout, days) {
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('{'));
  if (lines.length !== 1) throw Error('missing_summary');
  const {days:period, received, versions, reports_by_issue:issues, unreadable} = JSON.parse(lines[0]);
  if (period !== days || !validCount(received) || !validCount(unreadable) ||
      [versions, issues].some(table => !table || Array.isArray(table) || typeof table !== 'object') ||
      Object.entries(versions).some(([key,n]) => !/^(windows|macos)\/\d{1,8}(?:\.\d{1,8}){1,3}$/.test(key) || !validCount(n)) ||
      Object.values(versions).reduce((total,n) => total+n, 0) !== received ||
      Object.entries(issues).some(([key,n]) => !Object.hasOwn(labels,key) || !validCount(n) || n > received))
    throw Error('invalid_summary');
  return {days,received,versions,issues,unreadable};
}

function readSummary(args, run=spawnSync) {
  if (args.length && (args.length !== 2 || args[0] !== '--days' || !/^(?:[1-9]|[1-8]\d|90)$/.test(args[1])))
    throw Error('bad_days');
  const days = Number(args[1] || 30);
  const azure = path.join(process.env.ProgramFiles || 'C:\\Program Files','Microsoft SDKs','Azure','CLI2','python.exe');
  const usePython = process.platform === 'win32' && fs.existsSync(azure);
  const command = 'cd /opt/editorlm-accounts/current/site && /opt/editorlm-accounts/venv/bin/python -B desktop_diagnostics.py --days '+days;
  const result = run(usePython ? azure : 'az', [
    ...(usePython ? ['-IBm','azure.cli'] : []), 'vm','run-command','invoke',
    '--resource-group','RG-EDITORLM-BILLING-TEST-ILC','--name','editorlm-billing-test',
    '--command-id','RunShellScript','--scripts',command,'--only-show-errors','--query','value[0].message','-o','tsv',
  ],{encoding:'utf8',timeout:120000,windowsHide:true,stdio:['ignore','pipe','pipe']});
  if (result.error || result.status !== 0) throw Error('support_service_unavailable');
  return parseSummary(result.stdout,days);
}

function formatSummary({days,received,versions,issues,unreadable}) {
  const lines = ['דיווחי תקלות של EditorLM למחשב', 'ב־'+days+' הימים האחרונים התקבלו '+received+' דוחות.'];
  const descending = table => Object.entries(table).sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]));
  if (received) {
    lines.push('', 'לפי מערכת וגרסת רכיבים');
    for (const [key,n] of descending(versions)) lines.push('  '+key.replace('windows/','Windows ').replace('macos/','macOS ')+'   '+n);
    lines.push('', 'מספר הדוחות שבהם נרשם כל אירוע');
    for (const [key,n] of descending(issues)) lines.push('  '+labels[key]+'   '+n);
    if (!Object.keys(issues).length) lines.push('לא נרשמו אירועים נוספים.');
  }
  if (unreadable) lines.push('דוחות שלא ניתן לקרוא   '+unreadable);
  lines.push('', 'דוח יכול לכלול כמה אירועים. מספר הדוחות אינו מעיד על מספר המשתמשים.');
  return lines.join('\n');
}

if (require.main === module) {
  try {
    console.error('בודק את מספר הדוחות שהתקבלו. הבדיקה עשויה להימשך כדקה.');
    console.log(formatSummary(readSummary(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message === 'bad_days' ? 'יש לציין מספר ימים בין 1 ל־90 באמצעות ‎--days.' :
      'לא ניתן לקבל את סיכום הדוחות. בדוק את החיבור ל־Azure CLI ואת הרשאות הניהול, ונסה שוב.');
    process.exitCode = 1;
  }
}
module.exports = {readSummary, formatSummary};
