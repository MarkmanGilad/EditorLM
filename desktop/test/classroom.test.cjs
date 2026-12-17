'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const root=process.env.EDITORLM_TEST_SCHOOL_DIR || path.join(__dirname,'../../gateway/account-service/school-mcp');
const {classroom,csv}=require(path.join(root,'classroom.cjs'));
const {propose}=require(path.join(root,'transfer.cjs'));
const {present,closed}=require(path.join(root,'local.cjs'));
const client={installed:{client_id:'test-1.apps.googleusercontent.com',client_secret:'example'}};
test('OAuth state, bounded read-only routes, pagination, no draft, selected work only',async()=>{
  let link,drive=false;
  const api=classroom({mode:'review',signal:new AbortController().signal,origin:'http://127.0.0.1:3123',
    launch:url=>{link=new URL(url);},fetcher:async(url,options)=>{
      if(options.method==='POST'){
        assert.equal(url,'https://oauth2.googleapis.com/token');
        const verifier=options.body.get('code_verifier');
        assert.equal(require('node:crypto').createHash('sha256').update(verifier).digest('base64url'),link.searchParams.get('code_challenge'));
        return {access_token:'secret'};
      }
      assert.equal(options.headers.Authorization,'Bearer secret');
      if(url.includes('pageToken=next'))return {courses:[{id:'a',name:'Math'}]};
      if(url.includes('/courses?'))return {nextPageToken:'next'};
      if(url.includes('/students?'))return {students:[{userId:'1',profile:{name:{fullName:'Example'}}}]};
      if(url.includes('studentSubmissions?'))return {studentSubmissions:[{userId:'1',state:'TURNED_IN',draftGrade:99,
        shortAnswerSubmission:{answer:'answer'},assignmentSubmission:{attachments:[{driveFile:{id:'doc',title:'work'}}]}}]};
      if(url.includes('/drive/v3/files/doc')){drive=true;return url.includes('export?')?'document':{mimeType:'application/vnd.google-apps.document'};}
      return {courseWork:[{id:'b',title:'Quiz',maxPoints:10}]};
    }});
  const run=(action,fields={})=>api.run({action,...fields});
  await run('authorize',{client,drive:true});
  await assert.rejects(api.callback(new URL('http://localhost/callback?code=bad&state=wrong')));
  const callback=new URL('http://127.0.0.1:3123/callback?code=sample&state='+link.searchParams.get('state'));
  await api.callback(callback);
  await assert.rejects(api.callback(callback));
  assert.deepEqual((await run('courses')).options,['Math']);
  await run('works',{index:0});
  assert.equal((await run('submissions',{index:0})).rows[0].grade,undefined);
  assert.equal(drive,false);
  assert.equal((await run('preview',{index:0,file:-1})).preview.includes('Example'),false);
  const {preview}=await run('preview',{index:0,names:true,file:0});
  assert.ok(preview.includes('Example') && preview.includes('answer') && preview.includes('document') && !preview.includes('secret'));
  await assert.rejects(run('apply',{confirm:true}));
  await api.close();
});
test('grades skip duplicates, outliers, blank, ambiguous and existing values, including zero',()=>{
  const grid={headers:['name','grade'],rows:['A','B','C','D','D','E','Z'].map(n=>({cells:[n,n==='B'?'70':''],editable:[1]}))};
  const records=['A','B','C','D','E','E','Z'].map((name,i)=>({name,grade:[0,10,undefined,7,5,3,11][i]}));
  const result=propose(records,grid,0,1,10,false);
  assert.deepEqual(result.changes.map(c=>c.value),['0']);
  assert.equal(result.skipped.length,6);
  assert.deepEqual(propose(records,grid,0,1,10,true).changes.map(c=>c.value),['0','100']);
  assert.throws(()=>propose(records,grid,1,1,10,true));
  assert.throws(()=>csv('Name,Grade\nX,0,9'));
  assert.equal(csv('Name,Grade\n"Last, First",0')[1][0],'Last, First');
});
test('local transfer never sends grades to host and cannot be forced, replayed or made into an approval',async()=>{
  let writes=0;
  const controller=new AbortController();
  let ready;
  const url=new Promise(r=>{ready=r;});
  const result=present('classroom',controller.signal,{mode:'transfer',launch:ready,openWebtop:async()=>({
    close:async()=>{},read:async(_,args)=>{
      if(args.mode==='editor')return [{title:'Test',headers:['Name','Grade'],rows:[{cells:['A',''],editable:[1]}]}];
      writes++;assert.equal(args.plan.changes[0].value,'80'); return {count:1,total:1};
    }})});
  try{
    const {origin,hash}=new URL(await url);
    async function post(action,fields={}){
      const response=await fetch(origin+'/local',{method:'POST',headers:{origin,'x-school-request':hash.slice(1),
        'Content-Type':'application/json'},body:JSON.stringify({action,...fields})});
      if(!response.ok)throw Error('rejected');
      return response.json();
    }
    await post('csv',{text:'Name,Score\nA,8'});await post('import',{name:0,second:-1,grade:1,max:10});
    await post('open');await post('tables');
    const {ticket}=await post('plan',{name:0,grade:1,target:0});
    await assert.rejects(post('approve',{ticket}));
    await assert.rejects(post('apply',{ticket:'wrong',confirm:true}));
    await assert.rejects(post('apply',{ticket}));
    assert.equal(writes,0);
    assert.equal((await post('apply',{ticket,confirm:true})).count,1);
    await assert.rejects(post('apply',{ticket,confirm:true}));
    assert.equal(writes,1);
    await post('cancel');assert.equal(await result,closed);
  } finally {controller.abort();}
});
