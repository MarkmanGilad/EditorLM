'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { findReports, describe, relevance } = require('./search.cjs');
const { gradeEditor } = require('./transfer.cjs');
const { visibleGrades, assessmentPage } = require('./gradebook.cjs');
const origin = 'https://webtop.smartschool.co.il';
const gradesOrigin = 'https://www.smartschool.co.il';

function chromePath() {
  const locations = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
       path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
    : [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
        .filter(Boolean).map(root => path.join(root,'Google','Chrome','Application','chrome.exe'));
  const found = locations.find(p => path.isAbsolute(p) && fs.existsSync(p));
  if (!found) throw Error('chrome');
  return found;
}

// Runs only after the user returns from the official site and clicks Continue.
// The browser enforces its own session and origin rules. Return selected fields,
// never authentication responses, headers, storage, form fields or page HTML.
async function schoolData(operation, args) {
  if (location.origin !== 'https://webtop.smartschool.co.il') return {error:'sign_in'};
  const routes = {
    connection: 'dashboard/InitDashboard', students: 'dashboard/InitDashboard', homework: 'dashboard/GetHomeWork',
    messages: 'messageBox/GetMessagesInbox', behavior: 'dashboard/GetPupilDiciplineEvents',
    schedule: 'PupilCard/GetPupilScheduale'
  };
  if (!Object.hasOwn(routes, operation)) return {error:'section'};
  const response = await fetch('https://webtopserver.smartschool.co.il/server/api/' + routes[operation], {
    credentials:'include', method:'POST', redirect:'error', cache:'no-store',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(args),
    signal:AbortSignal.timeout(15000)
  });
  if ([401,403].includes(response.status)) return {error:'sign_in'};
  if (!response.ok || !response.body) return {error:'portal'};
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, raw = '';
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 4194304) { await reader.cancel(); return {error:'format'}; }
    raw += decoder.decode(value, {stream:true});
  }
  const json = JSON.parse(raw + decoder.decode());
  if (json?.status === false || json?.Status === false) return {error:'sign_in'};
  let data = json?.data ?? json?.Data;
  if (data == null) return {error:'sign_in'};
  if (operation === 'connection') {
    // Check dashboard availability inside the browser. No records leave this context.
    const overview = /ריכוז\s+מידע/u;
    const visible = overview.test(document.title) ||
      [...document.querySelectorAll('h1,h2,h3,[role="heading"],[aria-current="page"]')]
        .some(el => el.checkVisibility() && overview.test(el.innerText));
    if (typeof data !== 'object' || !Object.keys(data).length) return {error:'format'};
    if ((json.status ?? json.Status) !== true && !visible) return {error:'sign_in'};
    return {data:visible ? 'overview' : 'dashboard'};
  }
  if (operation === 'students') {
    data = Array.isArray(data) ? data : data.childrens ?? data.children ?? data.students;
    if (!Array.isArray(data)) return {error:'student_format'};
  }
  if (operation === 'behavior' || operation === 'homework') data = data.dataTable ?? data;
  if (operation === 'behavior') data = data.diciplineEvents ?? data.disciplineEvents ?? data;
  if (operation === 'schedule') data = data.schedule ?? data.hours ?? data;
  if (!Array.isArray(data)) return {error:'format'};
  const fields = {
    students: 'id studentId firstName lastName privateName familyName classCode classNum classNumber',
    messages: 'sendingDate sendTime senderName student_F_name student_L_name subject',
    behavior: 'eventType eventName title eventDate date subjectName subject justifiedReason remark',
    homework: 'lesson subject subjectName title name homeworkData homework remark dueDate date lessonDate description details',
    schedule: 'day dayOfWeek dayNum hour hourNum lesson lessonNum subject lessonName subjectName room classRoom teacherName teacher teacherPrivateName teacherLastName'
  }[operation].split(' ');
  if (operation === 'schedule') {
    data = data.flatMap(row => Array.isArray(row.hoursData) ? row.hoursData.flatMap(hour =>
      (hour.scheduale ?? hour.schedule ?? []).map(entry => ({
        ...entry, day:entry.day ?? row.dayIndex, hour:entry.hour ?? hour.hour ?? hour.hourNum
      }))) : [row]);
  }
  return {data:data.slice(0,operation === 'messages' ? 20 : 250).map(row =>
    Object.fromEntries(fields.filter(key => ['string','number'].includes(typeof row?.[key]))
      .map(key => [key, row[key]])))};
}

// A private pipe to a fresh child process. No listening browser port and no
// connection to any running personal profile. No page access during sign-in.
async function openWebtop({regular = false, grades = false, batch = false} = {}) {
  const entry = grades ? gradesOrigin + '/login.aspx?mode=&auto=0' : origin + '/';
  const exe = chromePath();
  const tmp = fs.realpathSync(os.tmpdir());
  if (/[\\/]([^\\/]*\bDropbox\b[^\\/]*)[\\/]/i.test(tmp + path.sep) || tmp.startsWith('\\\\')) throw Error('temp');
  const profile = fs.mkdtempSync(path.join(tmp,'editorlm-webtop-'));
  const cleanup = async () => {
    if (path.dirname(profile) !== tmp || !path.basename(profile).startsWith('editorlm-webtop-')) return;
    await fs.promises.rm(profile,{force:true,recursive:true,maxRetries:8,retryDelay:200});
  };
  let child;
  try {
    if (regular) {
      // Only the new temporary profile. Never write to an existing Chrome profile.
      const dir = path.join(profile, 'Default');
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir,'Preferences'), JSON.stringify({
        credentials_enable_service:false, profile:{password_manager_enabled:false},
        autofill:{profile_enabled:false,credit_card_enabled:false}
      }), {flag:'wx',mode:0o600});
    }
    child = spawn(exe, ['--user-data-dir=' + profile, '--no-first-run','--no-default-browser-check',
      '--disable-sync','--disable-background-networking','--remote-debugging-pipe',
      ...(regular ? [] : ['--incognito']),entry],
      {stdio:['ignore','ignore','ignore','pipe','pipe']});
  } catch { await cleanup(); throw Error('chrome'); }
  let seq = 0, stopped = false, buffer = Buffer.alloc(0);
  const pending = new Map();
  const [writer,reader] = child.stdio.slice(3);
  function disconnect() {
    stopped = true;
    for (const cb of pending.values()) cb();
    pending.clear();
  }
  const exited = new Promise(resolve => child.once('close', () => {
    disconnect();
    cleanup().then(resolve, () => {
      console.error('Could not remove temporary Webtop profile:',profile);
      resolve();
    });
  }));
  child.on('error', disconnect);
  writer.on('error', disconnect);
  reader.on('error', disconnect);
  reader.on('data', chunk => {
    buffer = Buffer.concat([buffer,chunk]);
    let end;
    while ((end = buffer.indexOf(0)) >= 0) {
      const line = buffer.subarray(0,end);
      buffer = buffer.subarray(end + 1);
      try {
        const message = JSON.parse(line.toString());
        if (message.id) pending.get(message.id)?.(message.result);
      } catch { disconnect(); }
    }
    if (buffer.length > 8*1024*1024) disconnect();
  });
  function send(method,params={},sessionId,ms=20000) {
    if (stopped) return Promise.reject(Error('closed'));
    return new Promise((resolve,reject) => {
      const id = ++seq;
      const timer = setTimeout(() => pending.get(id)?.(),ms);
      pending.set(id, result => {
        clearTimeout(timer);
        pending.delete(id);
        if (result) resolve(result); else reject(Error('closed'));
      });
      writer.write(JSON.stringify({method,params,sessionId,id}) + '\0');
    });
  }
  let closing;
  async function shutdown() {
    if (!stopped) await send('Browser.close',{},undefined,1500).catch(() => {});
    await Promise.race([exited, delay(3000,undefined,{ref:false})]);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
  let target,uncertain;
  function close() { return closing ??= shutdown(); }
  try { await send('Browser.getVersion',{},undefined,8000); }
  catch { await close(); throw Error('chrome'); }
  return {
    close,
    async read(operation,args) {
      const {targetInfos} = await send('Target.getTargets');
      const reading = grades && operation === 'teacher_grades';
      const assessments=batch && reading && ['batch-scan','batch-create','batch-write'].includes(args.mode);
      if (batch && !assessments) throw Error('batch_book');
      const allowed=assessments ? [gradesOrigin,origin] : [grades ? gradesOrigin : origin];
      const pages=targetInfos.filter(p=>p.type==='page' && allowed.some(host=>p.url.startsWith(host+'/')));
      if (assessments && pages.length!==1) throw Error('batch_book');
      if (reading && !assessments && (pages.length !== 1 || !['tables','selection','search','editor','fill'].includes(args.mode))) throw Error('grade_page');
      if (grades && !reading && (operation !== 'grades_connection' || pages.length !== 1 ||
          new URL(pages[0].url).pathname !== '/default.aspx')) throw Error('grades_home');
      if (pages.length !== 1) throw Error('sign_in');
      const expected=new URL(pages[0].url).origin;
      const {sessionId} = await send('Target.attachToTarget',{targetId:pages[0].targetId,flatten:true});
      try {
        const {frameTree} = await send('Page.getFrameTree',{},sessionId);
        if (frameTree.frame.securityOrigin !== expected || frameTree.frame.unreachableUrl) throw Error('sign_in');
        // A navigation check only. No gradebook requests or access to page content.
        if (grades && !reading) {
          if (new URL(frameTree.frame.url).pathname !== '/default.aspx') throw Error('grades_home');
          return 'grades_home';
        }
        if (reading && args.mode==='editor') target=[pages[0].targetId,frameTree.frame.loaderId];
        if (assessments) {
          const current=[pages[0].targetId,frameTree.frame.loaderId,expected];
          if (uncertain && current.every((v,i)=>uncertain[i]===v)) throw Error('batch_reload');
          if (args.mode==='batch-scan' && args.initial) {target=current;uncertain=undefined;}
          else if (!target || current.some((v,i)=>target[i]!==v)) throw Error('batch_stale');
        }
        if (reading && args.mode==='fill') {
          const previous=target; target=undefined;
          if (!previous || previous[0]!==pages[0].targetId || previous[1]!==frameTree.frame.loaderId) throw Error('stale');
        }
        const {executionContextId} = await send('Page.createIsolatedWorld',{frameId:frameTree.frame.id},sessionId);
        const expression = assessments
          ? '('+assessmentPage.toString()+')('+JSON.stringify(expected)+','+JSON.stringify(args)+')'
          : reading && ['editor','fill'].includes(args.mode)
          ? '(' + gradeEditor.toString() + ')(' + JSON.stringify(expected) + ',' + JSON.stringify(args.mode==='fill' ? args.plan : null) + ')'
          : reading && args.mode === 'search'
          ? '(' + findReports.toString() + ')(' + [JSON.stringify(expected),JSON.stringify(describe(args.question)),
            String(args.links === true),visibleGrades.toString(),describe.toString(),relevance.toString()].join(',') + ')'
          : reading
          ? '(' + visibleGrades.toString() + ')(' + JSON.stringify(args.mode) + ',' + JSON.stringify(expected) + ')'
          : '(' + schoolData.toString() + ')(' + JSON.stringify(operation) + ',' +
          JSON.stringify(args) + ')';
        // After an interrupted edit the visible inputs may not be persisted.
        // Do not count that page as evidence on a retry until it is reloaded.
        if (assessments && args.mode!=='batch-scan') uncertain=target;
        const {result,exceptionDetails} = await send('Runtime.evaluate',
          {expression,contextId:executionContextId,returnByValue:true,awaitPromise:true},sessionId,assessments?65000:20000);
        if (exceptionDetails || !result.value) throw Error('portal');
        if (assessments && (!result.value.error || result.value.error==='batch_before_save')) uncertain=undefined;
        if (result.value.error) throw Error(result.value.error);
        return result.value.data;
      } finally { await send('Target.detachFromTarget',{sessionId}).catch(() => {}); }
    }
  };
}
module.exports = { openWebtop };
