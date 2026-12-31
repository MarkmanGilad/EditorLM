'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { login, connectWebtop, sections } = require('./portal.cjs');
const { openWebtop } = require('./webtop.cjs');
const { validQuestion, describe, rankTables } = require('./search.cjs');
const { snapshot } = require('./gradebook.cjs');
const { schoolVault } = require('./vault.cjs');
const { schoolAccess } = require('./access.cjs');
const { batchError } = require('./transfer.cjs');

const closed = 'No school content shared.';
const pending = new Set();
const cooldown = new Map();

function launch(url) {
  const win = process.platform === 'win32';
  const executable = win ? path.join(process.env.SystemRoot, 'System32', 'rundll32.exe') : '/usr/bin/open';
  const args = win ? ['url.dll,FileProtocolHandler', url] : [url];
  return new Promise((resolve, reject) => {
    execFile(executable, args, { windowsHide: true, timeout: 10000 },
      err => err ? reject(Error('browser')) : resolve());
  });
}

function webtopFailure(err) {
  return ['question','grade_columns','grade_tables','grade_selection','grade_page','grade_limit','grades_home','children','format','student_format','sign_in','closed'].includes(err?.message) ? err.message : 'portal';
}

async function present(section, signal, options = {}) {
  const google = section==='classroom' && ['grades','review','transfer'].includes(options.mode);
  const stop = new AbortController();
  let classroom;
  if ((!google && !sections.includes(section)) || pending.size || signal?.aborted) throw Error('unavailable');
  const authorize = options.authorize ?? schoolAccess;
  const permitted = async () => {
    try { return await authorize() === true && !signal?.aborted && !stop.signal.aborted; }
    catch { return false; }
  };
  if (!await permitted() || pending.size) throw Error('unavailable');
  const teacher = section === 'teacher_grades';
  const question = teacher && validQuestion(options.question) ? options.question : '';
  const grades = teacher || section === 'grades_connection';
  let gradeReady = false, captured;
  const checking = grades || section === 'connection';
  const ttl = options.ttl ?? (options.localOnly || teacher || google ? 600000 : 180000);
  const expiresAt = Date.now() + ttl;
  const store = options.store ?? schoolVault();
  let token = crypto.randomBytes(32).toString('hex');
  let complete, timer, origin, session, site, preview, browser, busy = false, ended = false;
  const result = new Promise(resolve => { complete = resolve; });
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const reply = (status, value, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      });
      res.end(type === 'application/json' ? JSON.stringify(value) : value);
    };
    if (ended || !origin || 'http://' + req.headers.host !== origin) return reply(403, {});
    if (google && req.method==='GET' && req.url.startsWith('/callback?')) {
      if (busy) return reply(409,{});
      busy=true;
      try {
        if (!await permitted()) { reply(403,{}); return finish(); }
        await classroom.callback(new URL(req.url,origin));
        if (ended) return reply(410,{});
        // A fresh ticket invalidates the pre-login tab and any prior preview.
        token=crypto.randomBytes(32).toString('hex');
        preview=undefined;
        res.writeHead(303,{'Location':origin+'/#'+token,'Cache-Control':'no-store',
          'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
        return res.end();
      } catch { return reply(400,'הכניסה לא הושלמה. לחצו שוב על חיבור ל־Google Classroom ב־EditorLM.','text/plain'); }
      finally { busy=false; }
    }
    if (req.method === 'GET' && ['/', '/view.js'].includes(req.url)) {
      const js = req.url === '/view.js';
      return reply(200, fs.readFileSync(path.join(__dirname, (google ? 'classroom' : 'view') + (js ? '.js' : '.html'))),
        js ? 'text/javascript' : 'text/html');
    }
    if (req.method !== 'POST' || req.url !== '/local' || req.headers.origin !== origin ||
        req.headers['x-school-request'] !== token || req.headers['content-type'] !== 'application/json')
      return reply(403, {});
    if (google && req.headers['x-school-progress']==='yes') {
      req.resume();
      return reply(200,{progress:classroom.progress() || null});
    }
    if (busy) {
      if (req.headers['x-school-cancel'] === 'yes') {
        reply(200, {});
        return finish();
      }
      return reply(409, {});
    }
    busy = true;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (google ? 3000000 : 8192)) return reply(413, {});
        chunks.push(chunk);
      }
      if (ended) return reply(410, {});
      const input = JSON.parse(Buffer.concat(chunks).toString());
      const action = input.action;
      if (action === 'cancel') {
        reply(200, {});
        return finish();
      }
      // Recheck after a tab has been left open. Never reuse the authorization
      // from discovery, download or a previous preview.
      if (!await permitted()) { reply(403,{}); return finish(); }
      if (action === 'approve' && !options.localOnly && preview && input.ticket === preview.ticket) {
        reply(200, {});
        return finish(preview.text);
      }
      if (google) {
        if(action==='approve') return reply(403,{});
        preview=undefined;
        let value;
        try { value=await classroom.run(input); }
        catch (err) {
          if (typeof action==='string' && action.startsWith('batch'))
            return reply(400,{error:batchError(err)});
          throw err;
        }
        if (ended) return reply(410,{});
        if(value.preview) {
          preview={text:value.preview,ticket:crypto.randomBytes(32).toString('hex')};
          return reply(200,preview);
        }
        return reply(200,{...value,expiresAt,localOnly:!!options.localOnly});
      }
      if (action === 'read' && session) {
        preview = undefined;
        const index = input.index;
        let lines;
        try { lines = await session.read(section, index); }
        catch (err) {
          if (browser) return reply(502, {error:webtopFailure(err)});
          throw err;
        }
        if (ended) return reply(410, {});
        // The student selector stays local. Never add names to other sections.
        const text = lines.filter(Boolean).join('\n');
        if (!text) return reply(200, { empty: true });
        preview = { ticket: crypto.randomUUID(), text: text.length > 24000 ? text.slice(0,23995) + '\n…' : text };
        return reply(200, preview);
      }
      site = input.site;
      if (!['mashov','webtop'].includes(site) || session) return reply(400, {});
      if (teacher && gradeReady && site === 'webtop' && browser && ['search','scan','preview'].includes(action)) {
        preview = undefined;
        try {
          if (action === 'search') {
            captured = undefined;
            const request = question || input.question;
            if (!validQuestion(request)) throw Error('question');
            const found = await browser.read('teacher_grades',{
              mode:'search',question:request,links:input.links === true
            });
            if (ended) return reply(410, {});
            const ranked = rankTables(found.entries, request, input.names === true);
            const summary = {
              checked:found.checked, unavailable:found.unavailable, limited:found.limited,
              ambiguous:ranked.length > 1 && ranked[0].score === ranked[1].score
            };
            if (!ranked.length) return reply(200,{choices:[],summary});
            captured = snapshot(ranked.map(t=>t.rows),false);
            const choices = captured.choices.map((item,i)=>{
              const {title,columns,linked,missingNames,groupFiltered,verifyGroup,verifyDate} = ranked[i];
              return {...item,title,suggested:columns,linked,missingNames,groupFiltered,verifyGroup,verifyDate};
            });
            return reply(200,{choices,summary});
          }
          if (action === 'scan') {
            captured = undefined;
            if (!['tables','selection'].includes(input.mode)) return reply(400, {});
            const data = await browser.read('teacher_grades', {mode:input.mode});
            if (ended) return reply(410, {});
            captured = snapshot(data, input.mode === 'selection');
            return reply(200, {choices:captured.choices});
          }
          if (!captured) return reply(400, {});
          preview = {ticket:crypto.randomUUID(), text:captured.preview(input)};
          return reply(200, preview);
        } catch (err) { return reply(502, {error:webtopFailure(err)}); }
      }
      if (checking) {
        if (site !== 'webtop' || !['state','open','connect'].includes(action)) return reply(400, {});
        if (action === 'state') return reply(200, {section, expiresAt, localOnly:!!options.localOnly, saved:false,
          ...(teacher ? {question,names:describe(question).names} : {})});
        gradeReady = false;
        captured = preview = undefined;
      }
      if (site === 'webtop' && section === 'exams') return reply(400, {});
      if (browser && (site !== 'webtop' || action === 'open')) {
        await browser.close();
        browser = undefined;
      }
      if (ended) return reply(410, {});
      if (action === 'open' && site === 'webtop') {
        try { browser = await (options.openWebtop ?? openWebtop)({regular:input.regular === true, grades}); }
        catch { return reply(502, {error:'chrome'}); }
        if (ended) { await browser.close(); return reply(410, {}); }
        return reply(200, {opened:true});
      }
      if (action === 'connect' && site === 'webtop') {
        if (!browser) return reply(409, {});
        try {
          if (checking) {
            const code = await browser.read(teacher ? 'grades_connection' : section, {});
            if (ended) return reply(410, {});
            if (grades ? code !== 'grades_home' : code !== 'overview' && code !== 'dashboard') throw Error('format');
            if (teacher) {
              gradeReady = true;
              return reply(200, {ready:true});
            }
            const text = grades ? 'זוהה עמוד הבית של מערכת הציונים בסמארטסקול. לא נקראו ציונים.'
              : code === 'overview'
              ? 'החיבור לסמארטסקול הצליח. זוהה מסך ״ריכוז מידע״ והתקבלה תשובה מהלוח הראשי.'
              : 'החיבור לסמארטסקול הצליח. התקבלה תשובה מהלוח הראשי.';
            preview = { ticket: crypto.randomUUID(), text };
            return reply(200, preview);
          }
          const account = await connectWebtop(browser);
          if (ended) return reply(410, {});
          session = account;
          return reply(200, {students:session.students});
        } catch (err) {
          return reply(502, {error:webtopFailure(err)});
        }
      }
      if (action === 'remove') {
        try { await store.remove(site); }
        catch { return reply(503, {}); }
      }
      if (action === 'state' || action === 'remove') {
        const state = { section, expiresAt, localOnly: !!options.localOnly };
        try { return reply(200, { ...state, saved: await store.exists(site) }); }
        catch { return reply(200, { ...state, saved: false, unavailable: true }); }
      }
      if (action !== 'login' || site !== 'mashov') return reply(400, {});
      if ((cooldown.get(site) ?? 0) > Date.now()) return reply(429, {});
      if (typeof input.saved !== 'boolean') return reply(400, {});
      let credentials;
      if (input.saved) {
        try { credentials = await store.read(site); }
        catch { return reply(503, {}); }
      } else {
        credentials = { username: input.username, password: input.password, semel: input.semel };
      }
      if (ended) return reply(410, {});
      cooldown.set(site, Date.now() + 60000);
      const account = await (options.login ?? login)(site, credentials);
      cooldown.delete(site);
      if (ended) return reply(410, {});
      let saveFailed = false;
      if (!input.saved && input.remember === true) {
        try { await store.store(site, credentials); }
        catch { saveFailed = true; }
      }
      if (ended) return reply(410, {});
      session = account;
      reply(200, { students: session.students, saveFailed });
    } catch {
      reply(400, { error: 'unavailable' });
    } finally { busy = false; }
  });
  function abort() { finish(); }
  function finish(value = closed) {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    pending.delete(server);
    captured = preview = session = undefined;
    server.close();
    server.closeIdleConnections();
    stop.abort();
    if (classroom) classroom.close().then(()=>complete(value),()=>complete(value));
    else if (browser) browser.close().then(() => complete(value), () => complete(value));
    else complete(value);
  }
  pending.add(server);
  server.on('error', abort);
  server.listen(0, '127.0.0.1', async () => {
    if (ended) return;
    origin = 'http://127.0.0.1:' + server.address().port;
    if (google) classroom=require('./classroom.cjs').classroom({mode:options.mode,origin,signal:stop.signal,
      localOnly:!!options.localOnly,receiptDir:options.receiptDir,
      authorize:permitted,loadClient:options.loadClient,openBrowser:options.openWebtop ?? openWebtop,fetcher:options.fetcher});
    try {
      let url=origin + (checking || options.webtop ? '/#webtop-' : '/#') + token;
      if(google && options.localOnly && options.autoGoogle && (await classroom.run({action:'state'})).configured)
        url=(await classroom.run({action:'authorize'})).login;
      if(!ended) await (options.launch ?? launch)(url);
    }
    catch { finish(); }
  });
  timer = setTimeout(abort, ttl);
  signal?.addEventListener('abort', abort, { once: true });
  return result;
}
module.exports = { present, closed };
