// Authorized manual native-host acceptance. Never run as part of npm test.
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
(async()=>{
  const [supplied,turn='classify',model,suppliedBinary]=process.argv.slice(2),repo=path.resolve(__dirname,'..');
  if(model!==undefined)assert.match(model,/^[a-z0-9][a-z0-9.-]+$/);
  const root=await fs.realpath(supplied),base=await fs.realpath(path.join(repo,'.test-runtime'));
  assert.equal(path.dirname(root).toLowerCase(),base.toLowerCase());
  assert.match(path.basename(root),/^plan14-host-codex-06-/);assert.match(turn,/^[a-z0-9-]+$/);
  const tmp=path.join(root,'.editorlm/tmp'),prompt=await fs.readFile(path.join(tmp,`prompt-${turn}.txt`),'utf8');
  const cli=path.join(process.env.APPDATA,'npm/node_modules/@openai/codex/bin/codex.js');
  const executable=suppliedBinary?await fs.realpath(suppliedBinary):process.execPath;
  if(suppliedBinary)assert.match(path.basename(executable),/^codex(?:\.exe)?$/i);
  const config=path.join(process.env.CODEX_HOME||path.join(process.env.USERPROFILE,'.codex'),'config.toml');
  const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const before=await hash(config),startedAt=new Date().toISOString();
  const toolNames=[...new Set([...((await fs.readFile(path.join(repo,'src/mcp/server.ts'),'utf8')).matchAll(/tool\("([a-z_]+)"/g))].map(m=>m[1]))];
  assert.ok(toolNames.length>=28);
  const args=[...(suppliedBinary?[]:[cli]),'exec','--ignore-user-config','--skip-git-repo-check','--sandbox','workspace-write','--json','-C',root,
    ...(model?['--model',model,'-c','model_reasoning_effort="medium"']:[]),
    ...(process.platform==='win32'?['-c','windows.sandbox="elevated"']:[]),
    '--enable','code_mode','--disable','apps','--disable','plugins','--disable','multi_agent','--disable','browser_use','--disable','computer_use','--disable','image_generation',
    '-c','web_search="disabled"','-c','approval_policy="never"',
    '-c','mcp_servers.editorlm.command='+JSON.stringify(process.execPath),
    '-c','mcp_servers.editorlm.args='+JSON.stringify([path.join(repo,'test/plan14_host_bridge.cjs'),'--project-root',root,'--host','codex']),
    '-c','mcp_servers.editorlm.required=true',
    ...toolNames.flatMap(n=>['-c',`mcp_servers.editorlm.tools.${n}.approval_mode="approve"`]),'-'];
  const logPath=path.join(tmp,`codex-${turn}.jsonl`),log=await fs.open(logPath,'wx'),err=await fs.open(path.join(tmp,`codex-${turn}.stderr.log`),'wx');
  await fs.writeFile(path.join(tmp,`codex-${turn}-launch.json`),JSON.stringify({startedAt,executable,args,promptSha256:createHash('sha256').update(prompt).digest('hex'),serverSha256:await hash(path.join(repo,'out/src/mcp/server.js')),configSha256:before},null,2));
  const child=spawn(executable,args,{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let writes=Promise.resolve(),errors=Promise.resolve();
  child.stdout.on('data',b=>{writes=writes.then(()=>log.write(b));});child.stderr.on('data',b=>{errors=errors.then(()=>err.write(b));});
  child.stdin.end(prompt);
  console.log(JSON.stringify({root,pid:child.pid,startedAt,logPath,model:model??'host default; record actual model from rollout'}));
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  await Promise.all([writes,errors]);await log.close();await err.close();
  const unchanged=before===await hash(config);
  const events=(await fs.readFile(logPath,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const result={code,startedAt,finishedAt:new Date().toISOString(),configUnchanged:unchanged,threadId:events.find(e=>e.type==='thread.started')?.thread_id,
    final:events.filter(e=>e.type==='item.completed'&&e.item?.type==='agent_message').at(-1)?.item?.text};
  await fs.writeFile(path.join(tmp,`codex-${turn}-result.json`),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
  assert.ok(unchanged,'Global configuration changed during acceptance; this observation does not identify the writer. The completed transcript and result were retained.');
  if(code!==0)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
