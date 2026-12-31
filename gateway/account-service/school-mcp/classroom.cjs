'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {propose,assessmentStore,locateTasks,prepareBatch,applyBatch} = require('./transfer.cjs');
const api = 'https://classroom.googleapis.com/v1/';
const drive = 'https://www.googleapis.com/drive/v3/files/';
const scope = 'https://www.googleapis.com/auth/';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const mask = s=>String(s ?? '').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
const id = s=>{
  if (typeof s!=='string' || !/^[a-zA-Z0-9_-]{1,180}$/.test(s)) throw Error('id');
  return s;
};
async function request(url, init, text=false) {
  const response=await fetch(url,{...init,redirect:'error',cache:'no-store',
    signal:AbortSignal.any([init.signal,AbortSignal.timeout(25000)])});
  if (!response.ok) { await response.body?.cancel(); throw Error('google'); }
  const parts=[]; let length=0;
  for await (const part of response.body) {
    length+=part.length;
    if (length>4000000) throw Error('size');
    parts.push(part);
  }
  const value=Buffer.concat(parts).toString('utf8');
  return text ? value : JSON.parse(value);
}
async function pages(get, path, field) {
  let token='', result=[];
  for (let n=0;n<100;n++) {
    const url=new URL(path,api);
    url.searchParams.set('pageSize','100');
    if (token) url.searchParams.set('pageToken',token);
    const data=await get(url.href);
    result.push(...(data[field] || []));
    token=data.nextPageToken;
    if (!token) return result;
  }
  throw Error('limit');
}
// Accept the downloaded Classroom grades CSV or a two-column UTF-8 file.
// The user selects columns locally. Never interpret formulas.
function csv(text) {
  const rows=[]; let row=[], value='', quoted=false;
  if (typeof text!=='string'||text.length>1000000) throw Error('csv');
  text=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')+'\n';
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"' && quoted && text[i+1]==='"'){value+='"';i++;continue;}
    if(ch==='"'){quoted=!quoted;continue;}
    if(!quoted && (ch===','||ch==='\n')){
      row.push(mask(value));value='';
      if(row.length>500) throw Error('csv');
      if(ch==='\n'){if(row.some(Boolean)) rows.push(row);row=[];}
    } else value+=ch;
  }
  if(quoted || rows.some(row=>row.length!==rows[0].length) || rows.length<2 || rows.length>2000 || rows[0].length<2) throw Error('csv');
  return rows;
}
// Desktop application identity only. Never load user tokens, account hints,
// scopes, redirect targets or authorization endpoints from these files.
async function desktopClient(root) {
  const folder=root ?? (process.platform==='win32'
    ? path.join(process.env.LOCALAPPDATA,'EditorLM','School')
    : path.join(os.homedir(),'Library','Application Support','EditorLM','School'));
  if (!path.isAbsolute(folder) || folder.startsWith('\\\\')) throw Error('local');
  const files=[path.join(folder,'classroom-oauth.json')];
  const managed=path.dirname(__dirname);
  if(!root && path.basename(managed)==='school-mcp' && path.basename(path.dirname(managed))==='codex'
      && path.basename(path.dirname(path.dirname(managed)))==='agents')
    files.push(path.join(managed,'classroom-service.json'));
  for (const file of files) {
    try {
      const dir=await fs.lstat(path.dirname(file)), stat=await fs.lstat(file);
      if(!dir.isDirectory() || !stat.isFile() || stat.size>8192) throw Error('client');
      const data=JSON.parse(await fs.readFile(file,'utf8'));
      const item=data?.installed;
      if (!item || data.web || data.refresh_token || data.access_token || item.refresh_token || item.access_token
          || typeof item.client_id!=='string' || !/^[a-z0-9-]{5,200}\.apps\.googleusercontent\.com$/.test(item.client_id)
          || typeof item.client_secret!=='string' || !/^[a-zA-Z0-9_-]{1,512}$/.test(item.client_secret)) throw Error('client');
      return {client_id:item.client_id,client_secret:item.client_secret};
    } catch(e) { if(e.code!=='ENOENT') throw e; }
  }
  return undefined;
}
// Classroom dates with a clock are UTC. Keep date-only values as calendar days.
function calendarDate(work) {
  const d=work.dueDate, t=work.dueTime;
  const date=d ? new Date(Date.UTC(d.year,d.month-1,d.day,t?.hours || 0,t?.minutes || 0)) :
    new Date(work.scheduledTime || work.creationTime);
  if (!Number.isFinite(date.getTime())) return '';
  const parts=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',
    timeZone:d && !t ? 'UTC' : 'Asia/Jerusalem'}).formatToParts(date);
  return ['year','month','day'].map(type=>parts.find(p=>p.type===type).value).join('-');
}
function batchChoices(works) {
  return works.map((w,index)=>({index,title:mask(w.title),date:calendarDate(w),due:!!w.dueDate,max:w.maxPoints,
    enabled:w.state==='PUBLISHED' && Number.isFinite(w.maxPoints) && w.maxPoints>0 && !!mask(w.title)}));
}
function validSelection(choices,works) {
  if (!Array.isArray(choices) || !choices.length || choices.length>works.length) throw Error('batch_settings');
  const available=batchChoices(works), ids=new Set();
  return choices.map(c=>{
    if (!Number.isInteger(c?.index) || !available[c.index]?.enabled || typeof c.date!=='string' ||
        !/^20\d\d-\d\d-\d\d$/.test(c.date) || !Number.isFinite(Date.parse(c.date)) ||
        new Date(c.date).toISOString().slice(0,10)!==c.date) throw Error('batch_settings');
    const work=works[c.index], workId=id(work.id);
    if (ids.has(workId)) throw Error('batch_ambiguous');
    ids.add(workId);
    if (c.title!==undefined && typeof c.title!=='string') throw Error('batch_settings');
    const title=mask(c.title ?? work.title).normalize('NFC').replace(/[\u200e\u200f]/g,'').replace(/\s+/gu,' ').trim();
    if (!title || title.length>200) throw Error('batch_title');
    return {id:workId,title,date:c.date,max:work.maxPoints,original:available[c.index].title,
      originalDate:available[c.index].date};
  });
}

// Read only the selected assignments. Never request answers, attachments, draft
// grades, comments or Drive access for a transfer. Keep the order stable across pages.
async function batchSource(get,course,selected) {
  const courseId=id(course.id), base='courses/'+courseId;
  const fields='nextPageToken,courseWork(id,title,state,dueDate,dueTime,creationTime,scheduledTime,maxPoints)';
  const list=await pages(get,base+'/courseWork?courseWorkStates=PUBLISHED&fields='+fields,'courseWork');
  const current=new Map(list.map(w=>[w.id,w]));
  if (current.size!==list.length) throw Error('batch_source');
  for (const item of selected) {
    const w=current.get(item.id);
    if (!w || w.state!=='PUBLISHED' || mask(w.title)!==item.original || w.maxPoints!==item.max ||
        calendarDate(w)!==item.originalDate) throw Error('batch_stale');
  }
  const people=await pages(get,base+'/students?fields=nextPageToken,students(userId,profile(name))','students');
  const byId=(a,b)=>a.id.localeCompare(b.id,'en');
  const roster=people.map(s=>{
    const n=s.profile?.name || {};
    const names=[mask(n.fullName)];
    if (n.givenName && n.familyName) names.push(mask(n.givenName+' '+n.familyName),mask(n.familyName+' '+n.givenName));
    return {id:id(s.userId),names:[...new Set(names.filter(Boolean))]};
  }).sort(byId);
  if (new Set(roster.map(s=>s.id)).size!==roster.length) throw Error('batch_source');
  const tasks=[];
  for (let start=0; start<selected.length; start+=3) {
    const chunk=selected.slice(start,start+3);
    tasks.push(...await Promise.all(chunk.map(async task=>{
      const endpoint=base+'/courseWork/'+id(task.id)+'/studentSubmissions';
      const entries=await pages(get,endpoint+'?fields=nextPageToken,studentSubmissions(courseId,courseWorkId,userId,assignedGrade)','studentSubmissions');
      const seen=new Set();
      const grades=entries.map(e=>{
        const user=id(e.userId);
        if (seen.has(user) || e.courseWorkId!==task.id || e.courseId!==courseId) throw Error('batch_source');
        seen.add(user);
        return [user,e.assignedGrade ?? null];
      }).sort(([a],[b])=>a.localeCompare(b,'en'));
      return {...task,grades};
    })));
  }
  return {courseId,roster,tasks};
}

function classroom({mode,origin,signal,openBrowser,authorize,fetcher=request,loadClient=desktopClient,localOnly=false,receiptDir}) {
  let oauth,access,withDrive=false,courses=[],works=[],course,work,records=[],grids=[],plan,browser,source;
  const allowBatch=mode==='transfer' || (mode==='grades' && localOnly);
  let sheet,batch,store,progress,batchBrowser=false;
  const get=(url,text=false)=>{
    if(!access || ![api,drive].some(prefix=>url.startsWith(prefix))) throw Error('access');
    return fetcher(url,{headers:{Authorization:'Bearer '+access},signal},text);
  };
  const select=(items,n)=>{
    if (!Number.isSafeInteger(n) || n<0 || n>=items.length) throw Error('selection');
    return items[n];
  };
  const data=()=>({title:[course.name,course.section,work.title].filter(Boolean).join(' · '),max:work.maxPoints,
    rows:records.map(r=>({name:r.name,grade:r.grade,state:r.state,late:r.late,
      files:r.files.map(f=>mask(f.title))}))});
  async function reset() {
    access=oauth=source=course=work=plan=undefined;
    sheet=batch=progress=undefined; batchBrowser=false;
    withDrive=false; courses=[]; works=[]; records=[]; grids=[];
    const previous=browser; browser=undefined;
    await previous?.close();
  }
  async function callback(url) {
    if (url.origin!==origin || url.pathname!=='/callback' || !oauth || signal.aborted || oauth.state!==url.searchParams.get('state') || !url.searchParams.get('code')) throw Error('oauth');
    const auth=oauth; oauth=undefined;
    const response=await fetcher(tokenEndpoint,{method:'POST',signal,body:new URLSearchParams({
      grant_type:'authorization_code',code:url.searchParams.get('code'),code_verifier:auth.verifier,
      client_id:auth.client,client_secret:auth.secret,redirect_uri:origin+'/callback'})});
    if (!response.access_token || signal.aborted) throw Error('oauth');
    access=response.access_token;
    withDrive=auth.drive;
  }
  async function run(input) {
    signal.throwIfAborted();
    const action=input.action;
    plan=action==='apply' ? plan : undefined;
    if (action!=='batchApply') batch=undefined;
    if (!action?.startsWith('batch') && batchBrowser) {
      sheet=undefined; batchBrowser=false;
      const old=browser; browser=undefined;
      await old.close();
    }
    if(action==='state') return {mode,ready:!!access,configured:!!await loadClient().catch(()=>undefined)};
    if(action==='authorize'){
      if (Object.keys(input).some(key=>!['action','drive'].includes(key))) throw Error('client');
      await reset();
      const item=await loadClient();
      if(!item || signal.aborted) throw Error('client');
      const client=item.client_id;
      const verifier=crypto.randomBytes(48).toString('base64url');
      const state=crypto.randomBytes(32).toString('hex');
      const scopes=['classroom.courses.readonly','classroom.rosters.readonly','classroom.coursework.students.readonly'];
      if(mode==='review' && input.drive===true) scopes.push('drive.readonly');
      oauth={state,client,secret:item.client_secret,verifier,drive:scopes.includes('drive.readonly')};
      const query=new URLSearchParams({client_id:client,redirect_uri:origin+'/callback',response_type:'code',
        scope:scopes.map(s=>scope+s).join(' '),state,access_type:'online',prompt:'select_account',
        code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')});
      return {login:'https://accounts.google.com/o/oauth2/v2/auth?'+query};
    }
    if(action==='courses'){
      courses=await pages(get,'courses?teacherId=me&courseStates=ACTIVE','courses');
      return {options:courses.map(c=>[c.name,c.section,c.room].filter(Boolean).join(' · '))};
    }
    if(action==='works'){
      course=select(courses,input.index); work=undefined; records=[]; works=[];
      works=await pages(get,'courses/'+id(course.id)+'/courseWork','courseWork');
      return {options:works.map(w=>w.title+' · '+String(w.creationTime || '').slice(0,10)),
        ...(allowBatch ? {assignments:batchChoices(works),courseName:[course.name,course.section].filter(Boolean).join(' · ')} : {})};
    }
    if (allowBatch && action?.startsWith('batch') && access && course && works.length) {
      if (action==='batchOpen') {
        sheet=progress=undefined; grids=[]; records=[]; batchBrowser=false;
        await browser?.close();
        browser=await openBrowser({regular:true,grades:true,batch:true});
        if (signal.aborted) {await browser.close();signal.throwIfAborted();}
        batchBrowser=true;
        return {opened:true};
      }
      if (!batchBrowser) throw Error('batch_book');
      if (action==='batchScan') {
        sheet=undefined;
        sheet=await browser.read('teacher_grades',{mode:'batch-scan',initial:true});
        store=assessmentStore(receiptDir,sheet.context);
        const creates=input.selected ? locateTasks(id(course.id),validSelection(input.selected,works),
          sheet.book.events,await store.records()).filter(t=>t.index<0).length : undefined;
        return {context:sheet.context,count:sheet.book.students.length,events:sheet.book.events.length,creates};
      }
      if (!sheet) throw Error('batch_stale');
      if (action==='batchPlan') {
        const selected=validSelection(input.selected,works);
        const settings={type:Number.isInteger(input.type) ? sheet.context.types[input.type] : undefined,weight:input.weight};
        const data=await batchSource(get,course,selected);
        const prepared=await prepareBatch(data,sheet,settings,store);
        const {overview,count,creates}=prepared;
        if (!creates && !count) return {overview,count,creates};
        const ticket=crypto.randomBytes(32).toString('hex');
        batch={ticket,selected,prepared};
        return {ticket,overview,count,creates};
      }
      if (action==='batchApply' && batch && input.ticket===batch.ticket && input.confirm===true &&
          Object.keys(input).every(k=>['action','ticket','confirm'].includes(k))) {
        const approved=batch;
        batch=sheet=undefined;
        progress={finished:0,remaining:approved.selected.length};
        try {
          return await applyBatch(approved.prepared,{browser,store,signal,authorize,
            refresh:()=>batchSource(get,course,approved.selected),onProgress:value=>{progress=value;}});
        } finally { progress=undefined; }
      }
      throw Error('action');
    }
    if(action==='submissions'){
      work=select(works,input.index); records=[];
      const base='courses/'+id(course.id);
      const students=await pages(get,base+'/students','students');
      const names=new Map(students.map(s=>[s.userId,mask(s.profile?.name?.fullName)]));
      const submissions=await pages(get,base+'/courseWork/'+id(work.id)+'/studentSubmissions','studentSubmissions');
      source=undefined;
      records=submissions.map(s=>({name:names.get(s.userId) || '',grade:s.assignedGrade,state:s.state,late:s.late,
        answer:s.shortAnswerSubmission?.answer ?? s.multipleChoiceSubmission?.answer,
        files:(s.assignmentSubmission?.attachments||[]).map(a=>a.driveFile || {title:'קישור חיצוני • פתיחה ב־Classroom בלבד'})}));
      return data();
    }
    if(action==='csv' && mode!=='review'){
      courses=[];works=[];
      const [headers,...rows]=csv(input.text); source={headers,rows}; records=[];
      return {options:headers};
    }
    if(action==='import' && source && mode!=='review'){
      const {headers,rows}=source;
      if(input.name===input.grade || input.second===input.grade || input.name===input.second
          || !Number.isFinite(input.max) || input.max<=0) throw Error('columns');
      select(headers,input.name);
      if(input.second!==-1) select(headers,input.second);
      course={name:'CSV'}; work={title:select(headers,input.grade),maxPoints:input.max};
      records=rows.map(row=>{
        const raw=row[input.grade];
        return {name:[row[input.name],row[input.second]].filter(Boolean).join(' '),
          grade:/^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : undefined,files:[],state:'CSV'};
      });
      return data();
    }
    if(action==='preview' && mode!=='transfer'){
      const lines=[data().title,'מקסימום נקודות '+(work.maxPoints ?? '—')];
      if(mode==='review'){
        const row=select(records,input.index);
        if (!['TURNED_IN','RETURNED'].includes(row.state)) throw Error('state');
        lines.push('הנחיות המטלה',work.description || '—',input.names===true ? row.name : 'הגשה '+(input.index+1));
        if(row.answer) lines.push(row.answer);
        if(input.file!==-1){
          const file=select(row.files,input.file);
          if(!withDrive || !file.id) throw Error('drive');
          const path=drive+id(file.id);
          const meta=await get(path+'?fields=mimeType');
          const format=meta.mimeType;
          if(format==='application/vnd.google-apps.document' || format==='application/vnd.google-apps.presentation')
            lines.push(await get(path+'/export?mimeType=text%2Fplain',true));
          else if(['text/plain','text/csv','text/markdown'].includes(format)) lines.push(await get(path+'?alt=media',true));
          else throw Error('format');
        } else if(!row.answer) throw Error('file');
      } else {
        records.forEach((r,n)=>lines.push([input.names===true ? r.name : '#'+(n+1),r.grade ?? '—',r.state,r.late?'באיחור':''].join('\t')));
      }
      const preview=lines.join('\n');
      if(preview.length>60000) throw Error('size');
      return {preview};
    }
    if(mode!=='transfer' || !records.length) throw Error('mode');
    if(action==='open'){
      if(browser) await browser.close();
      grids=[]; browser=await openBrowser({regular:true,grades:true});
      if(signal.aborted) await browser.close();
      return {};
    }
    if(action==='tables'){
      grids=await browser.read('teacher_grades',{mode:'editor'});
      return {tables:grids.map(g=>({title:g.title,headers:g.headers,count:g.rows.length,columns:g.headers.map((_,i)=>g.rows.some(r=>r.editable.includes(i)))}))};
    }
    if(action==='plan'){
      const grid=select(grids,input.target);
      const p=propose(records,grid,input.name,input.grade,work.maxPoints,input.replace===true);
      const ticket=crypto.randomBytes(32).toString('hex');
      plan={...p,ticket,target:input.target,nameColumn:input.name,grid};
      return {ticket,...p,source:data().title,destination:grid.title+' · '+grid.headers[input.grade]};
    }
    if(action==='apply' && plan && input.ticket===plan.ticket && input.confirm===true && plan.changes.length){
      const current=plan; plan=undefined; grids=[];
      signal.throwIfAborted();
      if (typeof authorize!=='function' || await authorize() !== true) throw Error('unavailable');
      signal.throwIfAborted();
      return browser.read('teacher_grades',{mode:'fill',plan:current});
    }
    throw Error('action');
  }
  return {run,callback,close:reset,progress:()=>progress};
}
module.exports={classroom,csv,pages,desktopClient,calendarDate};
