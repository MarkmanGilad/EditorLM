'use strict';
// All identities, responses and marks are synthetic. No account is read.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=process.env.EDITORLM_TEST_SCHOOL_DIR || path.join(__dirname,'../../gateway/account-service/school-mcp');
const {classroom}=require(path.join(root,'classroom.cjs'));
function temp(t) {
  const tmp=fs.realpathSync(os.tmpdir());
  assert.ok(process.env.EDITORLM_TEST_REPORT && !/dropbox/i.test(tmp));
  const dir=fs.mkdtempSync(path.join(tmp,'school-batch-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
  return dir;
}
function school() {
  const works=['תנאים','לולאות','פונקציות'].map((title,n)=>({id:'w'+n,title,maxPoints:[10,100,50][n],
    dueDate:{year:2026,month:11,day:[3,10,17][n]},state:'PUBLISHED'}));
  const people=[['אלף','בדיקה'],['בית','בדיקה'],['גימל','ניסוי'],['דלת','ניסוי']].map(([givenName,familyName],i)=>
    ({userId:'u'+i,profile:{name:{givenName,familyName,fullName:givenName+' '+familyName}}}));
  const grades=[[9,10,5,7],[80,90,0,100],[25,40,undefined,45]];
  const context={group:{value:'grp2',label:'קבוצת תכנות'},period:{value:'term1',label:'מחצית א'},year:'',
    types:[{value:'3',label:'תרגיל'}],weights:[1,5],defaultWeight:1};
  const book={students:people.map(s=>({name:s.profile.name.familyName+' '+s.profile.name.givenName,grades:[]})),events:[]};
  const history=[],google=[];
  const source={works,people,grades,context,book,history,google};
  const copy=()=>structuredClone({context,book});
  source.fetcher=async(url,opts)=>{
    if (opts.method==='POST') {
      assert.equal(url,'https://oauth2.googleapis.com/token');
      return {access_token:'test'};
    }
    assert.equal(opts.headers.Authorization,'Bearer test');
    const u=new URL(url);
    assert.equal(u.origin,'https://classroom.googleapis.com');
    assert.equal(u.searchParams.get('pageSize'),'100');
    google.push(u.pathname);
    if (u.pathname==='/v1/courses') {
      assert.equal(u.searchParams.get('teacherId'),'me');
      return {courses:[{id:'c1',name:'קורס לדוגמה'}]};
    }
    if (u.pathname==='/v1/courses/c1/courseWork') return {courseWork:structuredClone(works)};
    if (u.pathname==='/v1/courses/c1/students') return {students:structuredClone(people)};
    const match=/^\/v1\/courses\/c1\/courseWork\/w(\d+)\/studentSubmissions$/.exec(u.pathname);
    assert.ok(match);
    const fields=u.searchParams.get('fields');
    assert.match(fields,/assignedGrade/);
    assert.doesNotMatch(fields,/answer|attachment|draftGrade/i);
    const submissions=grades[+match[1]].map((grade,n)=>({userId:'u'+n,courseWorkId:'w'+match[1],courseId:'c1',
      assignedGrade:grade,draftGrade:44}));
    if (source.adjust) source.adjust(submissions);
    return u.searchParams.has('pageToken') ? {studentSubmissions:submissions.slice(2)} :
      {studentSubmissions:submissions.slice(0,2),nextPageToken:'next'};
  };
  source.openBrowser=async args=>{
    assert.deepEqual(args,{regular:true,grades:true,batch:true});
    return {close:async()=>{},read:async(operation,r)=>{
      assert.equal(operation,'teacher_grades');
      if (r.mode==='batch-scan') return copy();
      assert.deepEqual(r.sheet,copy());
      if (source.before) await source.before(r);
      if (r.mode==='batch-create') {
        history.push({mode:'create',title:r.event.title});
        // Deliberately insert at the beginning, as a reverse date ordering would.
        book.events.unshift({...r.event,raw:r.event.title,uid:'event'+book.events.length,weight:r.settings.weight});
        for(const student of book.students)student.grades.unshift(null);
      } else {
        assert.equal(r.mode,'batch-write');
        for(const change of r.changes) {
          const student=book.students[change.row];
          assert.equal(student.grades[r.column],change.before);
          assert.notEqual(change.value,change.before);
          history.push({mode:'grade',title:book.events[r.column].title,row:change.row,grade:change.value});
          student.grades[r.column]=change.value;
          if (source.cell)source.cell(change);
        }
      }
      if(source.after)source.after(r);
      return copy();
    }};
  };
  return source;
}
async function session(s,receiptDir,options={}) {
  const controller=new AbortController();
  const origin='http://127.0.0.1:3100';
  const api=classroom({mode:'transfer',loadClient:async()=>({client_id:'mock',client_secret:'demo'}),
    openBrowser:s.openBrowser,origin,signal:controller.signal,fetcher:s.fetcher,receiptDir,authorize:async()=>true,...options});
  const run=(action,values={})=>api.run({action,...values});
  const login=new URL((await run('authorize')).login);
  assert.doesNotMatch(login.searchParams.get('scope'),/drive/);
  await api.callback(new URL(origin+'/callback?code=fake&state='+login.searchParams.get('state')));
  await run('courses');
  const {assignments}=await run('works',{index:0});
  const selected=assignments?.filter(w=>w.enabled).map(({index,date})=>({index,date}));
  const open=()=>run('batchOpen');
  const scan=()=>run('batchScan');
  const plan=async(values={})=>{await scan();return run('batchPlan',{type:0,weight:1,selected,...values});};
  const apply=p=>run('batchApply',{ticket:p.ticket,confirm:true});
  return {open,scan,plan,apply,run,controller,close:api.close,assignments,selected};
}
function largeSchool(){
  const s=school();
  s.works.length=s.grades.length=s.people.length=s.book.students.length=0;
  for(let i=0;i<40;i++){
    const name='תלמיד בדיקה '+i;
    s.people.push({userId:'u'+i,profile:{name:{fullName:name}}});
    s.book.students.push({name,grades:[]});
  }
  for(let j=0;j<25;j++){
    s.works.push({id:'w'+j,title:'מטלה '+j,state:'PUBLISHED',maxPoints:100,
      dueDate:{year:2026,month:5,day:j+1}});
    s.grades.push(s.people.map((_,i)=>(j*17+i*13)%101));
  }
  return s;
}
module.exports={temp,school,largeSchool,session,root};
