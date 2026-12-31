'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {temp,school,largeSchool,session,root}=require('./school-batch-fixture.cjs');
const {calendarDate}=require(path.join(root,'classroom.cjs'));

test('one teacher approval for three separate events; repeat from a new process state changes only one assigned mark',async t=>{
  const s=school(),dir=temp(t),first=await session(s,dir);
  await first.open();
  const p=await first.plan();
  assert.equal(p.count,11);
  assert.equal(p.creates,3);
  assert.equal(p.overview[2].skipped.length,1);
  assert.equal(s.history.length,0);
  assert.deepEqual(fs.readdirSync(dir),[]);
  assert.deepEqual(await first.apply(p),{created:3,updated:11,finished:3,remaining:0,stopped:false});
  await assert.rejects(first.apply(p));
  await first.close();
  assert.deepEqual(s.book.events.map(e=>e.title),['פונקציות','לולאות','תנאים']);
  assert.deepEqual(s.book.students.map(s=>s.grades),[[50,80,90],[80,90,100],[null,0,50],[90,100,70]]);
  const [scope]=fs.readdirSync(dir);
  assert.match(scope,/^[0-9a-f]{64}$/);
  const files=fs.readdirSync(path.join(dir,scope));
  assert.equal(files.length,3);
  for(const f of files){
    assert.match(f,/^[0-9a-f]{64}\.json$/);
    const text=fs.readFileSync(path.join(dir,scope,f),'utf8');
    assert.doesNotMatch(text,/[\u0590-\u05ff]|access_token|assignedGrade|userId|courseId|2026-11|app_secret/);
    assert.deepEqual(Object.keys(JSON.parse(text)),['column','ref','scores']);
  }
  let next=await session(s,dir);
  await next.open();
  const empty=await next.plan();
  assert.equal(empty.ticket,undefined);
  assert.equal(empty.count,0);
  assert.equal(empty.creates,0);
  assert.equal(s.history.length,14);
  await assert.rejects(next.apply(empty));
  await next.close();
  s.grades[1][0]=82;
  s.works[1].title='כותרת חדשה בקלאסרום';
  s.works[1].dueDate.day=9;
  next=await session(s,dir,{mode:'grades',localOnly:true});
  await next.open();
  const changes=await next.plan();
  assert.equal(changes.creates,0);
  assert.equal(changes.count,1);
  assert.equal(changes.overview[1].title,'לולאות');
  assert.equal(changes.overview[1].changes[0].before,80);
  assert.equal((await next.apply(changes)).updated,1);
  assert.deepEqual(s.history.slice(14),[{mode:'grade',title:'לולאות',row:0,grade:82}]);
  assert.equal((await next.plan()).ticket,undefined);
  assert.equal(s.book.events.length,3);
  await next.close();
});

test('a saved event whose response was lost is reused, never created again; partial grade save only fills gaps',async t=>{
  for(const point of ['create','partial','ack']){
    const s=school(),dir=temp(t),api=await session(s,dir);
    await api.open();
    if(point==='partial')s.cell=()=>{throw Error('lost');};
    else s.after=r=>{if (r.mode===(point==='create'?'batch-create':'batch-write'))throw Error('lost');};
    const p=await api.plan();
    const failed=await api.apply(p);
    assert.equal(failed.stopped,true);
    assert.equal(failed.remaining,3);
    assert.equal(s.book.events.length,1);
    await assert.rejects(api.apply(p));
    await api.close();
    delete s.after;delete s.cell;
    const fresh=await session(s,dir);
    await fresh.open();
    const retry=await fresh.plan();
    assert.equal(retry.creates,2);
    const result=await fresh.apply(retry);
    assert.equal(result.stopped,false);
    assert.equal(s.book.events.length,3);
    assert.equal(s.history.filter(h=>h.mode==='create').length,3);
    assert.equal(s.history.filter(h=>h.mode==='grade').length,11);
    assert.equal((await fresh.plan()).ticket,undefined);
    await fresh.close();
  }
});

test('reserve once across windows; block an uncertain save with no visible match, allow confirmed pre-save failure',async t=>{
  for(const error of ['unknown','batch_before_save']){
    const s=school(),dir=temp(t),a=await session(s,dir),b=await session(s,dir);
    await a.open();await b.open();
    s.before=()=>{throw Error(error);};
    const p=await a.plan(),other=await b.plan();
    assert.equal((await a.apply(p)).stopped,true);
    delete s.before;
    if(error==='unknown') {
      await assert.rejects(a.plan(),/batch_unresolved/);
      await assert.rejects(b.apply(other),/batch_stale/);
      assert.equal(s.history.length,0);
    } else {
      assert.equal((await a.apply(await a.plan())).updated,11);
      await assert.rejects(b.apply(other),/batch_stale/);
    }
  }
});

// Report only the public failure code, never a row, path or account.
function transferOutcome(result) {
  if(result.status==='fulfilled') return result.value.stopped ? result.value.problem : 'completed';
  return /^batch_[a-z_]+$/.test(result.reason?.message) ? result.reason.message : 'unexpected_failure';
}

test('simultaneous attempts by two sessions can reserve at most one copy of each event',async t=>{
  const s=school(),dir=temp(t),a=await session(s,dir),b=await session(s,dir);
  await a.open();await b.open();
  const [p,q]=await Promise.all([a.plan(),b.plan()]);
  const results=await Promise.allSettled([a.apply(p),b.apply(q)]);
  assert.equal(results.filter(r=>r.status==='fulfilled' && !r.value.stopped).length,1,results.map(transferOutcome).join(', '));
  assert.equal(s.book.events.length,3);
  assert.equal(s.history.length,14);
});

test('a temporarily busy receipt is replaced without a second save or extra approval',async t=>{
  const s=school(),dir=temp(t),a=await session(s,dir);
  await a.open();
  const old=fs.promises.rename;
  const locks=process.platform==='win32' ? ['EPERM','EACCES','EBUSY'] : ['EBUSY','EBUSY','EBUSY'];
  let saved=0;
  const stub=t.mock.method(fs.promises,'rename',async function(file,dest){
    if(!file.startsWith(dir+path.sep) || !file.endsWith('.tmp')) return old.call(this,file,dest);
    if(locks.length) throw Object.assign(Error('brief lock'),{code:locks.shift()});
    await old.call(this,file,dest);
    saved++;
  });
  try {
    const result=await a.apply(await a.plan());
    assert.equal(result.stopped,false);
    assert.equal(locks.length,0);
    assert.equal(saved,6);
    assert.equal(s.history.length,14);
    assert.equal(s.book.events.length,3);
    assert.equal((await a.plan()).ticket,undefined);
  } finally {
    stub.mock.restore();
    await a.close();
  }
});

test('a modified receipt is never replaced after a sharing violation',async t=>{
  const s=school(),dir=temp(t),a=await session(s,dir);
  await a.open();
  const old=fs.promises.rename;
  let calls=0,other,saved;
  const stub=t.mock.method(fs.promises,'rename',async function(file,dest){
    if(file.startsWith(dir+path.sep) && file.endsWith('.tmp') && ++calls===1) {
      other=dest;
      saved=await fs.promises.readFile(dest,'utf8')+'\n';
      await fs.promises.writeFile(dest,saved);
      throw Object.assign(Error('changed during lock'),{code:'EBUSY'});
    }
    return old.call(this,file,dest);
  });
  try {
    const result=await a.apply(await a.plan());
    assert.equal(result.stopped,true);
    assert.equal(result.problem,'batch_store');
    assert.equal(calls,1);
    assert.equal(await fs.promises.readFile(other,'utf8'),saved);
    assert.equal(s.history.length,1);
  } finally {
    stub.mock.restore();
    await a.close();
  }
});

test('a receipt write failure stops concurrent transfers and a fresh preview only fills missing changes',async t=>{
  // Before reservation, after creating an event, after saving a set of
  // grades, and after the very last save. No writes go to a real service.
  for(const [operation,n,code] of [
    ['writeFile',1,'EACCES'],['link',1,'ENOSPC'],['rename',1,'EBUSY'],
    ['rename',2,'ENOSPC'],['rename',6,'ENOSPC']
  ]) {
    const s=school(),dir=temp(t),a=await session(s,dir),b=await session(s,dir);
    await a.open();await b.open();
    const [p,q]=await Promise.all([a.plan(),b.plan()]);
    let count=0;
    const original=fs.promises[operation];
    const stub=t.mock.method(fs.promises,operation,async function(file,...args){
      if(typeof file==='string' && file.startsWith(dir+path.sep) && file.endsWith('.tmp') && ++count>=n)
        throw Object.assign(Error('receipt failed'),{code});
      return original.call(this,file,...args);
    });
    try {
      const attempts=await Promise.allSettled([a.apply(p),b.apply(q)]);
      assert.deepEqual(attempts.map(transferOutcome).sort(),['batch_busy','batch_store']);
      if(code==='EBUSY') assert.ok(count>n && count<=n+8);
      else assert.equal(count,n);
    } finally {
      stub.mock.restore();
      await a.close();await b.close();
    }
    const fresh=await session(s,dir);
    try {
      await fresh.open();
      const next=await fresh.plan();
      if(next.ticket) assert.equal((await fresh.apply(next)).stopped,false);
      assert.equal(s.book.events.length,3);
      assert.equal(s.history.length,14);
      assert.deepEqual(s.book.students.map(row=>row.grades),[[50,80,90],[80,90,100],[null,0,50],[90,100,70]]);
      assert.equal((await fresh.plan()).ticket,undefined);
      s.grades[1][0]=82;
      const delta=await fresh.plan();
      assert.equal(delta.creates,0);
      assert.equal(delta.count,1);
      assert.equal((await fresh.apply(delta)).updated,1);
      assert.deepEqual(s.history.slice(14),[{mode:'grade',title:'לולאות',row:0,grade:82}]);
    } finally { await fresh.close(); }
  }
});

test('preview is one-use, exact, local and bound to the source, destination and teacher selection',async t=>{
  for(const change of ['course','source','roster','group','gradebook','newScan','reset','cancel']){
    const s=school(),dir=temp(t),api=await session(s,dir);
    await api.open();
    const plan=await api.plan();
    await assert.rejects(api.run('batchApply',{ticket:plan.ticket}));
    await assert.rejects(api.run('batchApply',{ticket:'invalid',confirm:true}));
    await assert.rejects(api.run('batchApply',{ticket:plan.ticket,confirm:true,changes:[]}));
    if(change==='course')s.works[0].title='other';
    if(change==='source')s.grades[0][0]=8;
    if(change==='roster')s.people[0].profile.name.fullName='Other';
    if(change==='group')s.context.group.label='כיתה אחרת';
    if(change==='gradebook')s.book.students[0].name='תלמיד אחר';
    if(change==='newScan')await api.scan();
    if(change==='reset')await api.run('authorize');
    if(change==='cancel')api.controller.abort();
    await assert.rejects(api.apply(plan));
    assert.equal(s.history.length,0);
    assert.equal(fs.readdirSync(dir,{recursive:true}).filter(n=>n.endsWith('.json') || n.endsWith('.active')).length,0);
    await api.close();
  }
});

test('existing events are matched by full title and date even without local receipts; ambiguous matches stop',async t=>{
  const s=school(),dir=temp(t),api=await session(s,dir);
  await api.open();
  s.book.events=[{title:'תנאים',date:'11-03',weight:25,uid:'first'}];
  s.book.students.forEach((student,i)=>student.grades=[i===0?90:null]);
  const plan=await api.plan();
  assert.equal(plan.creates,2);
  assert.equal(plan.count,10);
  assert.equal(plan.overview[0].unchanged,1);
  s.book.events[0].date='11-04';
  await assert.rejects(api.plan(),/batch_ambiguous/);
  s.book.events[0].date='11-03';
  s.book.events.push({...s.book.events[0],uid:'second'});
  await assert.rejects(api.plan(),/batch_ambiguous/);
  s.book.events.length=0;
  s.works[1].title=s.works[0].title;
  s.works[1].dueDate=s.works[0].dueDate;
  const other=await session(s,dir);
  await other.open();
  await assert.rejects(other.plan(),/batch_ambiguous/);
  assert.equal(s.history.length,0);
});

test('a teacher edit, a missing grade, a duplicate or unmatched name and an outlier are never overwritten',async t=>{
  const s=school(),dir=temp(t),api=await session(s,dir);
  await api.open();
  await api.apply(await api.plan());
  s.book.students[1].grades[1]=75;
  s.book.students[3].grades[0]=null;
  s.grades[1][1]=95;
  s.grades[2][2]=50;
  s.grades[0][1]=undefined;
  s.grades[0][0]=22;
  const plan=await api.plan();
  assert.equal(plan.count,1);
  assert.equal(plan.overview[1].skipped[0].reason,'ציון שונה ידנית בוובטופ');
  assert.equal((await api.apply(plan)).updated,1);
  assert.equal(s.book.students[1].grades[1],75);
  assert.equal(s.book.students[3].grades[0],null);
  assert.equal(s.book.students[2].grades[0],100);
  assert.equal((await api.plan()).ticket,undefined);
  const fresh=school();
  fresh.book.students[1].name=fresh.book.students[0].name;
  fresh.people[3].profile=fresh.people[2].profile;
  const b=await session(fresh,temp(t));await b.open();
  await assert.rejects(b.plan(),/batch_roster/);
  fresh.people[3].profile={name:{fullName:'ניסוי דלת'}};
  const partial=await b.plan();
  assert.equal(partial.count,5); // Two distinct students, three tasks, one missing assigned grade.
  assert.deepEqual(partial.overview.map(v=>v.changes.length),[2,2,1]);
  assert.ok(partial.overview.every(v=>v.changes.every(c=>c.name.startsWith('ניסוי'))));
});

test('only eligible teacher routes, selected published coursework and complete paginated responses are accepted',async t=>{
  const s=school(),dir=temp(t);
  for (const mode of ['review','grades']) {
    const view=await session(s,dir,{mode});
    assert.equal(view.assignments,undefined);
    await assert.rejects(view.open());
  }
  s.works[0].state='DRAFT';
  s.works[1].maxPoints=0;
  const api=await session(s,dir);await api.open();
  assert.deepEqual(api.selected,[{index:2,date:'2026-11-17'}]);
  for (const selected of [[],[...api.selected,...api.selected],[{index:0,date:'2026-11-01'}],
    [{index:2,date:'2026-02-30'}],[{index:1,date:'2026-11-01'}]])await assert.rejects(api.plan({selected}));
  assert.equal((await api.plan()).count,3);
  assert.ok(s.google.filter(p=>p.endsWith('/studentSubmissions')).every(p=>p.includes('/w2/')));
  s.adjust=rows=>{rows[0].courseId='wrong';};
  await assert.rejects(api.plan(),/batch_source/);
  s.adjust=rows=>{rows[1].userId=rows[0].userId;};
  await assert.rejects(api.plan(),/batch_source/);
  assert.equal(s.history.length,0);
});

test('date suggestions use the school day, retain a date-only value, and never invent a date',()=>{
  const dueDate={year:2026,month:4,day:8};
  assert.equal(calendarDate({dueDate,dueTime:{hours:22}}),'2026-04-09');
  assert.equal(calendarDate({dueDate}),'2026-04-08');
  assert.equal(calendarDate({creationTime:'2026-04-01T23:30:00Z'}),'2026-04-02');
  assert.equal(calendarDate({}),'');
});

test('separate same-title assignments on different days survive reordering, partial saves and repeat runs',async t=>{
  const s=school(),dir=temp(t);
  s.works[1].title=s.works[0].title;
  const a=await session(s,dir);await a.open();
  const p=await a.plan();
  assert.equal(p.creates,3);
  s.after=r=>{if(r.mode==='batch-write')throw Error('lost');};
  assert.equal((await a.apply(p)).stopped,true);
  delete s.after;
  const b=await session(s,dir);await b.open();
  const next=await b.plan();
  assert.equal(next.creates,2);
  assert.equal((await b.apply(next)).finished,3);
  assert.equal((await b.plan()).ticket,undefined);
  assert.equal(s.book.events.length,3);
  s.grades[1][1]=84;
  assert.equal((await b.apply(await b.plan())).updated,1);
  assert.deepEqual(s.book.students[1].grades,[80,84,100]);
  assert.equal(s.history.filter(h=>h.mode==='create').length,3);
});

test('a task selected separately cannot take over a column already assigned to another Classroom task',async t=>{
  const s=school(),dir=temp(t);
  s.works[1].title=s.works[0].title;
  s.works[1].dueDate=s.works[0].dueDate;
  const a=await session(s,dir);await a.open();
  const p=await a.plan({selected:[a.selected[0]]});
  assert.equal((await a.apply(p)).updated,4);
  await assert.rejects(a.plan({selected:[a.selected[1]]}),/batch_bound/);
  assert.equal(s.book.events.length,1);
  assert.equal(s.history.length,5);
});

test('two same-day tasks can have separate event names; a later transfer needs no manual naming',async t=>{
  const s=school(),dir=temp(t);
  s.works[1].title=s.works[0].title;
  s.works[1].dueDate=s.works[0].dueDate;
  s.context.maxTitle=12;
  const a=await session(s,dir);await a.open();
  await assert.rejects(a.plan(),/batch_ambiguous/);
  const selected=structuredClone(a.selected);
  selected[1].title='שם ארוך מדי למערכת הציונים';
  await assert.rejects(a.plan({selected}),/batch_title/);
  assert.equal(s.history.length,0);
  selected[1].title='תנאים חלק ב';
  const p=await a.plan({selected});
  assert.equal(p.overview[1].source,s.works[0].title);
  assert.equal(p.overview[1].title,selected[1].title);
  assert.equal((await a.apply(p)).created,3);
  await a.close();
  const b=await session(s,dir);await b.open();
  assert.equal((await b.plan()).ticket,undefined);
  s.grades[1][1]=73;
  assert.equal((await b.apply(await b.plan())).updated,1);
  assert.deepEqual(s.history.at(-1),{mode:'grade',title:selected[1].title,row:1,grade:73});
  await b.close();
});

test('without a site event ID the title and date remain bound and a missing or corrupted receipt cannot cause retries',async t=>{
  const s=school(),dir=temp(t);
  s.after=()=>{for(const event of s.book.events)delete event.uid;};
  const a=await session(s,dir);await a.open();
  assert.equal((await a.apply(await a.plan())).updated,11);
  assert.equal((await a.plan()).ticket,undefined);
  s.works[1].title='שם חדש בגוגל';
  s.grades[1][2]=75;
  const b=await session(s,dir);await b.open();
  assert.equal((await b.apply(await b.plan())).updated,1);
  s.book.events[1].title=s.book.events[1].raw='אירוע ששמו שונה באתר';
  await assert.rejects(b.plan(),/batch_unresolved/);
  const scope=path.join(dir,fs.readdirSync(dir)[0]);
  fs.writeFileSync(path.join(scope,fs.readdirSync(scope)[0]),'invalid');
  await assert.rejects(b.plan(),/batch_store/);
  assert.equal(s.history.length,15);
  await a.close();await b.close();
});

test('after a lost update response, a later change is still applied and a manual edit is preserved',async t=>{
  const s=school(),dir=temp(t),a=await session(s,dir);await a.open();
  assert.equal((await a.apply(await a.plan())).updated,11);
  s.grades[0][0]=8;s.grades[0][1]=7;
  s.after=r=>{if(r.mode==='batch-write')throw Error('lost');};
  assert.equal((await a.apply(await a.plan())).stopped,true);
  delete s.after;
  assert.equal((await a.plan()).ticket,undefined);
  s.book.students[1].grades[2]=77;
  s.grades[0][0]=6;s.grades[0][1]=4;
  const next=await a.plan();
  assert.equal(next.count,1);
  assert.equal((await a.apply(next)).updated,1);
  assert.deepEqual(s.book.students.map(v=>v.grades[2]),[60,77,50,70]);
});

test('parallel sessions cannot apply the same change to an existing event twice',async t=>{
  const s=school(),dir=temp(t),a=await session(s,dir),b=await session(s,dir);
  await a.open();await b.open();
  await a.apply(await a.plan());
  s.grades[0][0]=8;
  const [p,q]=await Promise.all([a.plan(),b.plan()]);
  const results=await Promise.allSettled([a.apply(p),b.apply(q)]);
  assert.equal(results.filter(r=>r.status==='fulfilled' && !r.value.stopped).length,1,results.map(transferOutcome).join(', '));
  assert.equal(s.history.length,15);
  assert.equal((await b.plan()).ticket,undefined);
});

test('40 students × 25 assignments: no touches on repeat, exactly three after reordering rows and columns',async t=>{
  const s=largeSchool(),dir=temp(t);
  const a=await session(s,dir);await a.open();
  const p=await a.plan();
  assert.equal(p.count,1000);
  assert.deepEqual(await a.apply(p),{created:25,updated:1000,finished:25,remaining:0,stopped:false});
  await a.close();
  s.book.events.reverse();s.book.students.reverse();
  for(const row of s.book.students)row.grades.reverse();
  const b=await session(s,dir);await b.open();
  assert.equal((await b.plan({type:undefined,weight:undefined})).ticket,undefined);
  assert.equal(s.history.length,1025);
  s.grades[0][0]=90.75;s.grades[12][19]=0;s.grades[24][39]=92;
  const next=await b.plan({type:undefined,weight:undefined});
  assert.equal(next.creates,0);assert.equal(next.count,3);
  assert.equal((await b.apply(next)).updated,3);
  assert.deepEqual(s.history.slice(1025),[
    {mode:'grade',title:'מטלה 0',row:39,grade:90.75},
    {mode:'grade',title:'מטלה 12',row:20,grade:0},
    {mode:'grade',title:'מטלה 24',row:0,grade:92}
  ]);
  assert.equal((await b.plan()).ticket,undefined);
  await b.close();
});

test('a revoked grant stops changes and a refused create leaves no uncertain reservation',async t=>{
  const s=school(),dir=temp(t);
  let checks=0;
  const a=await session(s,dir,{authorize:async()=>++checks===1});
  await a.open();
  const failed=await a.apply(await a.plan());
  assert.equal(failed.stopped,true);
  assert.equal(s.history.length,0);
  await a.close();
  const b=await session(s,dir,{authorize:async()=>false});
  await b.open();
  await assert.rejects(b.apply(await b.plan()),/batch_unavailable/);
  assert.equal(s.history.length,0);
  await b.close();
  const c=await session(s,dir);
  await c.open();
  assert.equal((await c.apply(await c.plan())).created,3);
  await c.close();
});
