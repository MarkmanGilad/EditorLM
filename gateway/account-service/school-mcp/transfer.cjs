'use strict';
// Only explicit local controls can select a destination or approve writing.
function propose(records, grid, nameColumn, gradeColumn, maxPoints, replace) {
  if (nameColumn === gradeColumn || ![nameColumn,gradeColumn].every(n=>Number.isInteger(n) && n>=0 && n<grid.headers.length)
      || !grid.headers[gradeColumn] || /(?:תעודת|זהות|טלפון|נייד|מזהה|\b(?:id|phone)\b)/i.test(grid.headers[gradeColumn]) || !(maxPoints > 0 && Number.isFinite(maxPoints))) throw Error('columns');
  const key = s=>String(s || '').normalize('NFC').replace(/[\u200e\u200f]/g,'').trim().replace(/\s+/g,' ').toLowerCase();
  const rows = grid.rows.map(r=>key(r.cells[nameColumn]));
  const names = records.map(r=>key(r.name));
  const changes = [], skipped = [];
  for (const [n,record] of records.entries()) {
    const name = names[n], index = rows.indexOf(name);
    const reject = why=>skipped.push((record.name || '—') + ' · ' + why);
    if (!name || index<0 || rows.lastIndexOf(name)!==index || names.indexOf(name)!==names.lastIndexOf(name)) {
      reject('אין התאמה יחידה'); continue;
    }
    const row = grid.rows[index], before = row.cells[gradeColumn];
    if (!row.editable.includes(gradeColumn)) { reject('תא לא ניתן לעריכה'); continue; }
    if (!Number.isFinite(record.grade) || record.grade<0 || record.grade>maxPoints) { reject('ציון חסר או מחוץ לטווח'); continue; }
    const value = String(Math.round(record.grade / maxPoints * 10000)/100);
    if (before!=='' && Number(before)===Number(value)) { reject('ללא שינוי'); continue; }
    if (before!=='' && (!replace || !/^\d{1,3}(?:\.\d+)?$/.test(before))) { reject('ציון קיים'); continue; }
    changes.push({index,name:record.name,before,value});
  }
  return {changes,skipped,gradeColumn};
}

// Runs inside Chrome's isolated world on the single official teacher tab.
// Never execute selectors or scripts supplied by a tool, a file or a web page.
function gradeEditor(origin, plan, root = document) {
  if (root.location.origin !== origin) return {error:'origin'};
  const grids = [], targets = [];
  const visible = el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const clean = text=>text.replace(/\s+/g,' ').trim().slice(0,300);
  function scan(doc, depth) {
    if (depth>4 || doc.location.origin!==origin) return;
    for (const table of doc.querySelectorAll('table')) {
      if (!visible(table) || table.rows.length>501 || table.rows.length<2 || table.querySelector('table')) continue;
      const inputs = [], rows = [];
      const trs = [...table.rows].filter(visible);
      if (!trs.length) continue;
      const headers = [...trs[0].cells].map(c=>clean(c.innerText));
      if (headers.length>80 || trs.some(r=>r.cells.length!==headers.length ||
          [...r.cells].some(c=>c.colSpan!==1 || c.rowSpan!==1))) continue;
      for (const tr of trs.slice(1)) {
        const editable = [], elements = [];
        const cells = [...tr.cells].map((cell,i)=>{
          if (!visible(cell)) return '';
          const fields = [...cell.querySelectorAll('input')].filter(visible);
          if (!fields.length) return clean(cell.innerText);
          const field = fields[0];
          if (fields.length!==1 || field.matches(':disabled') || field.readOnly || !['number','text','tel'].includes(field.type)
              || !/^(?:\d{1,3}(?:\.\d+)?)?$/.test(field.value)) return '';
          elements[i]=field; editable.push(i);
          return field.value;
        });
        rows.push({cells,editable}); inputs.push(elements);
      }
      if (!rows.some(r=>r.editable.length)) continue;
      if (grids.length>=12) throw Error('limit');
      grids.push({headers,rows,title:clean(table.caption?.innerText || doc.title),page:doc.location.pathname});
      targets.push(inputs);
    }
    for (const frame of doc.querySelectorAll('iframe,frame')) {
      if (visible(frame) && frame.contentDocument) scan(frame.contentDocument,depth+1);
    }
  }
  scan(root,0);
  if (!plan) return {data:grids};
  const {target,grid,changes,gradeColumn} = plan;
  if (!grid || JSON.stringify(grids[target])!==JSON.stringify(grid)) return {error:'stale'};
  const fields = changes.map(c=>targets[target][c.index][gradeColumn]);
  if (!fields.length || new Set(fields).size!==fields.length || fields.some((f,i)=>{
    if (!f || f.value!==changes[i].before || !/^\d{1,3}(?:\.\d{1,2})?$/.test(changes[i].value)) return true;
    const clone=f.cloneNode(); clone.value=changes[i].value;
    return !clone.checkValidity() || clone.maxLength>=0 && clone.value.length>clone.maxLength;
  })) return {error:'invalid'};
  let count=0;
  for (const [i,field] of fields.entries()) {
    const change=changes[i];
    if (!field.isConnected || field.value!==change.before || !visible(field) ||
        clean(field.closest('tr').cells[plan.nameColumn].innerText)!==grid.rows[change.index].cells[plan.nameColumn]) break;
    field.value=change.value;
    for (const type of ['input','change']) field.dispatchEvent(new Event(type,{bubbles:true}));
    if (!field.isConnected || field.value!==change.value) break;
    count++;
  }
  // Site-specific persistence stays under teacher control. Never click Submit.
  return {data:{count,total:fields.length}};
}
// Batch transfers run on the teacher's computer. The browser is never given
// Google identifiers, credentials, submissions or an instruction from the agent.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const {setTimeout:delay} = require('node:timers/promises');
const path = require('node:path');
const os = require('node:os');
const hash = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const normalized = value => String(value ?? '').normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'')
  .replace(/\s+/gu,' ').trim().toLowerCase();
const titleKey = value => normalized(value).replace(/[־–—]/gu,'-').replace(/\s*-\s*/gu,'-');
const dayKey = date => date.slice(-5);
const sameDate = (a,b) => a.length === b.length ? a === b : dayKey(a) === dayKey(b);
const eventKey = event => hash('column',titleKey(event.title),dayKey(event.date));
const titleMatches = (event,title) => [event.title,event.raw].some(t=>t && titleKey(t)===titleKey(title));
const columnMatches = (event,key) => eventKey(event)===key ||
  !!event.raw && eventKey({...event,title:event.raw})===key;
const eventRef = event => event.uid ? hash('event',event.uid) : '';
const {isDeepStrictEqual:same} = require('node:util');
const activeTransfers = new Set();

// Store only opaque fingerprints, outside both the school package and the project.
// Reserve an event BEFORE clicking Save. A lost response never implies a failed save.
function assessmentStore(directory,context) {
  const owner=process.env.EDITORLM_DESKTOP_OWNER;
  if (!directory && !owner) throw Error('batch_unavailable');
  const base = directory ?? path.join(process.platform === 'win32' ? process.env.LOCALAPPDATA :
    path.join(os.homedir(),'Library','Application Support'),'EditorLM','School','assessments',hash('desktop',owner));
  const scope=hash('scope',context.group.value,context.period.value,context.year);
  const root=path.join(base,scope);
  const digest = /^[0-9a-f]{64}$/;
  if (!path.isAbsolute(root) || root.startsWith('\\\\') || /[\\/][^\\/]*\bDropbox\b/i.test(root)) throw Error('local');
  async function check(create) {
    if (create) await fs.mkdir(root,{recursive:true,mode:0o700});
    if (!(await fs.lstat(root)).isDirectory() || path.resolve(await fs.realpath(root)).toLowerCase() !==
        path.resolve(root).toLowerCase()) throw Error('local');
  }
  function file(key) {
    if (!digest.test(key)) throw Error('local');
    return path.join(root,key+'.json');
  }
  async function read(key) {
    try {
      const name=file(key), st=await fs.lstat(name);
      if (!st.isFile() || st.size>160000) throw Error('local');
      const row=JSON.parse(await fs.readFile(name,'utf8'));
      if (typeof row.column!=='string' || !digest.test(row.column) || typeof row.ref!=='string' ||
          (row.ref!=='' && !digest.test(row.ref)) || Object.keys(row).length!==3 ||
          !Array.isArray(row.scores) || !row.scores.every(v=>Array.isArray(v) && [2,3].includes(v.length) &&
            v.every(s=>typeof s==='string' && digest.test(s)))) throw Error('local');
      return row;
    } catch (err) { if (err.code!=='ENOENT') throw Error('batch_store'); }
  }
  async function records() {
    const result=new Map();
    try {
      await check(false);
      for (const name of await fs.readdir(root)) {
        if (!name.endsWith('.json')) continue;
        const key=name.slice(0,-5), row=await read(key);
        if (!row) throw Error('batch_stale');
        result.set(key,row);
      }
    } catch(err) { if (err.code!=='ENOENT') throw Error('batch_store'); }
    return result;
  }
  // The standalone add-on may be active in multiple Desktop windows. Publish
  // our own marker before checking peers. A process that died cannot hold a lock.
  async function exclusive(operation) {
    if (activeTransfers.has(root)) throw Error('batch_busy');
    activeTransfers.add(root);
    const own=process.pid+'-'+crypto.randomUUID()+'.active';
    let published=false;
    try {
      await check(true);
      await fs.writeFile(path.join(root,own),'',{flag:'wx',mode:0o600});
      published=true;
      for (const name of await fs.readdir(root)) {
        const match=/^([1-9]\d{0,9})-[\da-f-]{36}\.active$/.exec(name);
        if (!match || name===own) continue;
        try { process.kill(Number(match[1]),0); }
        catch(e) {
          if(e.code==='ESRCH') {await fs.unlink(path.join(root,name)).catch(()=>{});continue;}
        }
        throw Error('batch_busy');
      }
      return await operation();
    } finally {
      activeTransfers.delete(root);
      if (published) await fs.unlink(path.join(root,own)).catch(()=>{});
    }
  }
  async function identity(name) {
    const st=await fs.lstat(name,{bigint:true});
    if (!st.isFile()) throw Error('batch_store');
    return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.nlink];
  }
  // Some Windows readers briefly deny replacing an existing receipt. Keep
  // the scope lock and retry only the atomic rename, never a browser action.
  async function replaceReceipt(tmp,dest,source) {
    const target=await identity(dest);
    const delays=[50,120,230,400,800,1600];
    for (let i=0;;i++) {
      try { return await fs.rename(tmp,dest); }
      catch (error) {
        const busy=error.code==='EBUSY' ||
          (process.platform==='win32' && ['EPERM','EACCES'].includes(error.code));
        if (!busy || i>=delays.length) throw error;
        await delay(delays[i]);
        await check(false);
        if (!same(source,await identity(tmp)) || !same(target,await identity(dest)))
          throw Error('batch_store');
      }
    }
  }
  async function write(key,record,first) {
    await check(true);
    const dest=file(key);
    const tmp=path.join(root,crypto.randomUUID()+'.tmp');
    let source,cleanup=true,written=false;
    try {
      await fs.writeFile(tmp,JSON.stringify(record),{flag:'wx',mode:0o600,flush:true});
      written=true;
      // link never replaces an existing reservation from another teacher window.
      if (first) await fs.link(tmp,dest);
      else {
        source=await identity(tmp);
        await replaceReceipt(tmp,dest,source);
        cleanup=false;
      }
    } catch (err) {
      if (err.code==='EEXIST' && !written) cleanup=false;
      throw Error(err.code==='EEXIST'?'batch_stale':'batch_store');
    } finally {
      if (cleanup) {
        try {
          await check(false);
          if (!source || same(source,await identity(tmp))) await fs.unlink(tmp);
        } catch { /* Leave unverifiable files alone. */ }
      }
    }
  }
  return {records,write,exclusive,async release(key,reservation){
    if (same(await read(key),reservation)) await fs.unlink(file(key));
  }};
}

// Match both given-family and family-given using Google's structured names.
// Every match must be unique in BOTH rosters, including students without a grade.
function matchRoster(roster,students) {
  const destinations=new Map();
  for (const [index,row] of students.entries()) {
    const name=normalized(row.name);
    if (name) destinations.set(name,[...(destinations.get(name) || []),index]);
  }
  const candidates=roster.map(person=>[...new Set(person.names.flatMap(n=>destinations.get(normalized(n)) || []))]);
  const counts=new Map();
  for (const i of candidates.flat()) counts.set(i,(counts.get(i) || 0)+1);
  return new Map(roster.map((p,n)=>{
    const [i]=candidates[n];
    return [p.id,candidates[n].length===1 && counts.get(i)===1 ? i : -1];
  }));
}

function findEvent(events,task,receipt,ownership) {
  const match=events.map((event,i)=>({event,i}));
  const result=receipt ? match.filter(({event})=>receipt.ref ? eventRef(event)===receipt.ref :
      columnMatches(event,receipt.column))
    : match.filter(({event})=>titleMatches(event,task.title) && sameDate(event.date,task.date));
  if (result.length>1) throw Error('batch_ambiguous');
  if (result.length) return result[0].i;
  if (receipt) throw Error('batch_unresolved');
  // A re-dated or truncated column can hide an existing event. Only ignore a
  // same-title column on another day when it is already bound to another task.
  if (ownership && events.some((event,i)=>!ownership[i] && (titleMatches(event,task.title) ||
      (/(?:…|\.{3})$/.test(event.title) && titleKey(task.title).startsWith(titleKey(event.title.replace(/(?:…|\.{3})$/,'')))))))
    throw Error('batch_ambiguous');
  return -1;
}

function scaled(grade,max) {
  if (!Number.isFinite(max) || max<=0 || !Number.isFinite(grade) || grade<0 || grade>max) return null;
  return Math.round(grade/max*10000)/100;
}

function locateTasks(courseId,tasks,events,records) {
  const taken=new Set(), seen=new Set();
  const ownership=events.map(event=>{
    const owners=[...records].filter(([,row])=>(row.ref && row.ref===eventRef(event)) ||
      columnMatches(event,row.column));
    if (owners.length>1) throw Error('batch_ambiguous');
    return owners[0]?.[0];
  });
  return tasks.map(task=>{
    const key=hash('work',courseId,task.id);
    const prior=records.get(key);
    if (!prior && titleKey(task.original)!==titleKey(task.title) &&
        events.some((e,i)=>!ownership[i] && titleMatches(e,task.original) && sameDate(e.date,task.date)))
      throw Error('batch_ambiguous');
    const index=findEvent(events,task,prior,ownership);
    if (index!==-1 && ownership[index] && ownership[index]!==key) throw Error('batch_bound');
    const event=index<0 ? {title:task.title,date:task.date} : events[index];
    const identity=index<0 ? 'new:'+eventKey(event) : 'existing:'+index;
    if (taken.has(identity) || seen.has(key)) throw Error('batch_ambiguous');
    seen.add(key); taken.add(identity);
    return {task,key,prior,index,event};
  });
}

async function prepareBatch(source,sheet,settings,store) {
  const {context,book}=sheet;
  const {events,students}=book;
  const rows=matchRoster(source.roster,students);
  if (![...rows.values()].some(n=>n>=0)) throw Error('batch_roster');
  const items=[], records=await store.records();
  for (const {task,key,prior,index,event} of locateTasks(source.courseId,source.tasks,events,records)) {
    const scores=new Map((prior?.scores || []).map(([learner,...values])=>[learner,values]));
    const inFlight=new Map();
    const changes=[], skipped=[];
    let unchanged=0;
    const inputs=new Map(task.grades);
    for (const student of source.roster) {
      const row=rows.get(student.id), grade=inputs.get(student.id);
      const name=student.names[0] || 'ללא שם';
      const value=scaled(grade,task.max);
      const skip=reason=>skipped.push({name,reason});
      if (value===null) { skip(grade==null ? 'אין ציון שפורסם' : 'ציון מחוץ לטווח'); continue; }
      if (row<0) { skip('אין התאמה יחידה בקבוצה'); continue; }
      const before=index<0 ? null : students[row].grades[index];
      if (before!==null && !Number.isFinite(before)) { skip('ערך קיים שאינו מספר'); continue; }
      // Retain no names, IDs or raw marks. A teacher edit in the destination
      // is never silently reverted when the Classroom value has not changed.
      const learner=hash('learner',source.courseId,task.id,student.id);
      const fingerprint=n=>hash('grade',source.courseId,task.id,student.id,n);
      if (before===value) { unchanged++; scores.set(learner,[fingerprint(value)]); continue; }
      if (scores.has(learner) && !scores.get(learner).includes(fingerprint(before))) {
        skip('ציון שונה ידנית בוובטופ'); continue;
      }
      inFlight.set(learner,fingerprint(before));
      scores.set(learner,[fingerprint(value)]);
      changes.push({row,name:students[row].name,before,value});
    }
    for (const [id,grade] of inputs) if (grade!=null && !rows.has(id))
      skipped.push({name:'ללא שיוך',reason:'התלמיד אינו ברשימת הקורס'});
    const create=index===-1;
    if (create && context.maxTitle>0 && task.title.length>context.maxTitle) throw Error('batch_title');
    if (create && (!context.types.some(type=>same(type,settings.type)) ||
        !Number.isFinite(settings.weight) || settings.weight<0 || settings.weight>100 ||
        (context.weights.length && !context.weights.includes(settings.weight)))) throw Error('batch_settings');
    const prints=[...scores].map(([learner,values])=>[learner,...values]);
    // If a save reply is lost, a subsequent transfer can recognise either the
    // exact approved update or its old value, but never a third, manual edit.
    const pending=prints.map(row=>inFlight.has(row[0]) ? [...row,inFlight.get(row[0])] : row);
    items.push({key,prior,task,event,create,changes,skipped,prints,pending,unchanged});
  }
  const overview=items.map(({task,event,create,changes,skipped,unchanged})=>({
    source:task.original,title:event.title,date:event.date,create,max:task.max,unchanged,skipped,
    changes:changes.map(({name,before,value})=>({name,before,value}))
  }));
  const count=items.reduce((n,i)=>n+i.changes.length,0);
  const creates=items.filter(i=>i.create).length;
  return {items,source,sheet,settings,overview,count,creates,records};
}

// Validate every visible column after a save, even if chronological sorting
// moved the new event. Never assume the last column belongs to the latest task.
function verifyChange(before,after,request) {
  const bad=()=>{throw Error('batch_verify');};
  if (!same(before.context,after.context)) bad();
  const old=before.book, next=after.book;
  const creating=request.mode==='batch-create';
  if (old.students.length!==next.students.length || next.events.length!==old.events.length+Number(creating))
    bad();
  const added=creating ? findEvent(next.events,request.event) : -1;
  if (creating && (added===-1 || (next.events[added].weight!=null &&
      next.events[added].weight!==request.settings.weight))) bad();
  const remaining=next.events.map((e,i)=>i).filter(i=>i!==added);
  const columns=old.events.map(event=>{
    const index=remaining.findIndex(i=>same(next.events[i],event));
    if (index===-1) bad();
    return remaining.splice(index,1)[0];
  });
  const edits=new Map((request.changes || []).map(c=>[c.row,c.value]));
  for (const [i,row] of old.students.entries()) {
    const updated=next.students[i];
    if (updated.name!==row.name || (creating && updated.grades[added]!==null)) bad();
    for (const [j,value] of row.grades.entries()) {
      const wanted=request.column===j && edits.has(i) ? edits.get(i) : value;
      if (updated.grades[columns[j]]!==wanted) bad();
    }
  }
  return added;
}

async function applyBatch(plan,options) {
  const {store,signal,refresh}=options;
  signal.throwIfAborted();
  if (typeof options.authorize!=='function' || await options.authorize() !== true) throw Error('batch_unavailable');
  if (!same(plan.source,await refresh())) throw Error('batch_stale');
  return store.exclusive(async()=>{
    if (!same(plan.records,await store.records())) throw Error('batch_stale');
    return applyApproved(plan,options);
  });
}

async function applyApproved(plan,{browser,store,signal,onProgress,authorize}) {
  let sheet=plan.sheet;
  const result={created:0,updated:0,finished:0,remaining:plan.items.length};
  const read=async args=>{
    signal.throwIfAborted();
    const output=await browser.read('teacher_grades',args);
    signal.throwIfAborted();
    return output;
  };
  const mutate=async args=>{
    // A denied operation has not reached the adapter. A new reservation
    // for it may be safely released, unlike a lost response after Save.
    if (await authorize() !== true) throw Error('batch_before_save');
    signal.throwIfAborted();
    const after=await read({...args,sheet});
    const added=verifyChange(sheet,after,args);
    sheet=after;
    return added;
  };
  if (!same(sheet,await read({mode:'batch-scan'}))) throw Error('batch_stale');
  for (const item of plan.items) {
    let reserved=false;
    const pending={column:eventKey(item.event),ref:eventRef(item.event),scores:[]};
    try {
      signal.throwIfAborted();
      onProgress?.({...result});
      let column=findEvent(sheet.book.events,item.event,item.prior);
      if ((column===-1)!==item.create) throw Error('batch_stale');
      if (!item.prior) {
        await store.write(item.key,pending,true);
        reserved=true;
      }
      if (item.create) {
        try {
          column=await mutate({mode:'batch-create',event:item.event,settings:plan.settings});
          result.created++;
        } catch (err) {
          // Only the adapter knows that Save was never clicked. Timeouts, lost
          // responses and interrupted postbacks retain the durable reservation.
          if (reserved && err.message==='batch_before_save') await store.release(item.key,pending);
          throw err;
        }
      }
      const event=sheet.book.events[column];
      const record={column:eventKey(event),ref:eventRef(event),scores:item.prints};
      if (item.changes.length) {
        await store.write(item.key,{...record,scores:item.pending},false);
        await mutate({mode:'batch-write',column,changes:item.changes});
        result.updated+=item.changes.length;
      }
      if (item.changes.length || !same(record,item.prior)) await store.write(item.key,record,false);
      result.finished++; result.remaining--;
    } catch (e) {
      if (signal.aborted) throw e;
      return {...result,stopped:true,problem:batchError(e)};
    }
  }
  return {...result,stopped:false};
}
const batchCodes=new Set(['batch_stale','batch_store','batch_roster','batch_unresolved','batch_ambiguous',
  'batch_settings','batch_form','batch_book','batch_before_save','batch_verify','batch_source','batch_limit',
  'batch_published','batch_save','batch_busy','batch_bound','batch_filtered','batch_reload','batch_title','batch_unavailable']);
function batchError(e) {
  return batchCodes.has(e?.message) ? e.message : 'batch_unavailable';
}
module.exports = {propose,gradeEditor,assessmentStore,locateTasks,prepareBatch,applyBatch,batchError};
