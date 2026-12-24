import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,mkdir,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {classroomEntry,changeSchool,downloadSchool,schoolVersion,verifySchoolRelease} from "../src/integrations/schoolMcp.js";
import {ownedCodexSection} from "../src/integrations/codexMcpOwnership.js";

function pkg(testVersion?:string) {
  const command=process.platform==="win32"?"python":"python3";
  const raw=execFileSync(command,["-B","-c","import school_package as p,json; print(json.dumps([p.manifest(),json.loads(p.bundle())]))"],
    {cwd:join(process.cwd(),"gateway/account-service"),encoding:"utf8",windowsHide:true});
  const [manifest,bundle]=JSON.parse(raw);
  // Use current source throughout. Relabel a signed test fixture to exercise
  // the previous installation state without executing an old add-on.
  if (testVersion) {
    const metadata=JSON.parse(Buffer.from(bundle["package.json"],"base64").toString());
    metadata.version=manifest.version=testVersion;
    bundle["package.json"]=Buffer.from(JSON.stringify(metadata)).toString("base64");
    const bytes=Buffer.from(JSON.stringify(bundle));
    manifest.bytes=bytes.length;
    manifest.sha256=createHash("sha256").update(bytes).digest("hex");
  }
  const pair=generateKeyPairSync("ed25519");
  const signed=Buffer.from([manifest.kind,manifest.version,manifest.sha256,manifest.bytes].join("\n"));
  manifest.signature=sign(null,signed,pair.privateKey).toString("base64");
  const keys=new Map([["test",String(pair.publicKey.export({type:"spki",format:"pem"}))]]);
  return {manifest,bundle,keys};
}
test("signed school package, bearer on both calls, no redirects or untrusted paths",async()=>{
  const p=pkg();
  assert.throws(()=>verifySchoolRelease({...p,keys:new Map()}));
  assert.throws(()=>verifySchoolRelease({...p,manifest:{...p.manifest,signature:""}}));
  assert.throws(()=>verifySchoolRelease({...p,manifest:{...p.manifest,version:"0.7.0"}}));
  const calls:string[]=[];
  const release=await downloadSchool("example",p.keys,async(url,init)=>{
    const path=new URL(String(url)).pathname;
    calls.push(path);
    assert.equal(init?.redirect,"error");
    assert.equal((init?.headers as any).Authorization,"Bearer example");
    return Response.json(path.endsWith("manifest")?p.manifest:p.bundle);
  });
  assert.equal(verifySchoolRelease(release).version,"0.8.0");
  assert.deepEqual(calls,["/download/school-mcp/manifest","/download/school-mcp/bundle"]);
  await assert.rejects(downloadSchool("token",p.keys,async()=>new Response(null,{status:403})),/school_denied/);
  assert.throws(()=>verifySchoolRelease({...p,bundle:{...p.bundle,"../escaped":"MQ=="}}));
  assert.throws(()=>verifySchoolRelease({...p,bundle:{...p.bundle,"school.cjs":"MQ=="}}));
});
test("opt-in, idempotence, signature, upgrade, downgrade protection and private config ownership",async t=>{
  const home=await mkdtemp(join(tmpdir(),"school-home-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const file=join(home,"config.toml"), original='[mcp_servers.editorlm]\r\ncommand = "user"\r\n[other]\r\nx=1\r\n';
  await writeFile(file,original);
  const command=process.execPath,release=pkg("0.7.1");
  assert.equal(await schoolVersion(home),"");
  assert.equal((await changeSchool(home,{release,command})).changed,true);
  assert.equal(await schoolVersion(home),"0.7.1");
  assert.equal(ownedCodexSection(await readFile(file,"utf8")),ownedCodexSection(original));
  assert.equal((await changeSchool(home,{release,command})).changed,false);
  const newer=pkg();
  const invalid={...newer,manifest:{...newer.manifest,signature:release.manifest.signature}};
  await assert.rejects(changeSchool(home,{release:invalid,command}));
  assert.equal(await schoolVersion(home),"0.7.1");
  await changeSchool(home,{release:newer,command});
  assert.equal(await schoolVersion(home),"0.8.0");
  assert.equal((await changeSchool(home,{release:newer,command})).changed,false);
  await assert.rejects(changeSchool(home,{release,command}),/downgrade/);
  await writeFile(join(home,"school-mcp","0.8.0","school.cjs"),"tampered");
  await assert.rejects(changeSchool(home,{release:newer,command}),/integrity/);
  await changeSchool(home);
  assert.equal((await readFile(file,"utf8")).trim(),original.trim());
  for (const line of ['[mcp_servers."editorlm_school"]','[mcp_servers.editorlm_school]','mcp_servers = {}']) {
    const user=original+line+'\ncommand="personal"\n';
    await writeFile(file,user);
    await assert.rejects(changeSchool(home,{release,command}),/school_conflict/);
    await assert.rejects(changeSchool(home),/school_conflict/);
    assert.equal(await readFile(file,"utf8"),user);
  }
});

test('verified launch and provisioning of app identity without account or secret in registration',async t=>{
  const home=await mkdtemp(join(tmpdir(),"classroom-user-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const release=pkg(), command=process.execPath;
  const client={client_id:"123-demo.apps.googleusercontent.com",client_secret:"example"};
  release.manifest.classroom={installed:client};
  await changeSchool(home,{release,command});
  const entry=await classroomEntry(home,release.keys);
  assert.equal(entry,join(home,"school-mcp","0.8.0","school.cjs"));
  assert.doesNotMatch(await readFile(join(home,"config.toml"),"utf8"),/example|client_id/);
  assert.deepEqual(JSON.parse(await readFile(join(home,"school-mcp","classroom-service.json"),"utf8")),{installed:client});
  release.manifest.classroom={installed:{...client,refresh_token:"bad"}};
  await assert.rejects(changeSchool(home,{release,command}));
  await writeFile(entry,"tampered");
  await assert.rejects(classroomEntry(home,release.keys));
  await changeSchool(home);
  await assert.rejects(classroomEntry(home,release.keys));
});

test("a changed or withdrawn Classroom app never reuses stale settings or rewrites personal settings", async t=>{
  const home=await mkdtemp(join(tmpdir(),"classroom-managed-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const command=process.execPath,release=pkg(), managed=join(home,"school-mcp","classroom-service.json");
  const personal=join(home,"classroom-oauth.json"), config=join(home,"config.toml");
  await writeFile(personal,"private local override");
  const identity=(n:string)=>({installed:{client_id:"123-"+n+".apps.googleusercontent.com",client_secret:"example"}});
  release.manifest.classroom=identity("first");
  assert.equal((await changeSchool(home,{release,command})).classroomChanged,true);
  const before=await readFile(config,"utf8");
  const repeat=await changeSchool(home,{release,command});
  assert.equal(repeat.changed,false);
  assert.equal(repeat.classroomChanged,false);
  release.manifest.classroom=identity("second");
  const rotate=await changeSchool(home,{release,command});
  assert.equal(rotate.changed,false);
  assert.equal(rotate.classroomChanged,true);
  assert.deepEqual(JSON.parse(await readFile(managed,"utf8")),identity("second"));
  for (const unavailable of [null,undefined]) {
    release.manifest.classroom=unavailable;
    const removed=await changeSchool(home,{release,command});
    assert.equal(removed.changed,false);
    assert.equal(removed.classroomChanged,true);
    await assert.rejects(readFile(managed),{code:"ENOENT"});
    assert.equal(await readFile(config,"utf8"),before);
    release.manifest.classroom=identity("again");
    await changeSchool(home,{release,command});
  }
  await changeSchool(home);
  await assert.rejects(readFile(managed),{code:"ENOENT"});
  assert.equal(await schoolVersion(home),"");
  assert.equal(await readFile(personal,"utf8"),"private local override");
});

test("a malformed Classroom app does not leave an installed package or partial registration",async t=>{
  const home=await mkdtemp(join(tmpdir(),"classroom-malformed-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const release=pkg(),command=process.execPath;
  release.manifest.classroom={installed:{client_id:"invalid",client_secret:"example"}};
  await assert.rejects(changeSchool(home,{release,command}));
  await assert.rejects(readFile(join(home,"config.toml")),{code:"ENOENT"});
  await assert.rejects(readFile(join(home,"school-mcp","0.8.0","school.cjs")),{code:"ENOENT"});
});

test("disconnect succeeds without overwriting or deleting unrecognized local Classroom configuration",async t=>{
  for (const shape of ["user","directory"]) {
    const home=await mkdtemp(join(tmpdir(),"classroom-foreign-"));
    t.after(()=>rm(home,{recursive:true,force:true}));
    const release=pkg(),command=process.execPath,managed=join(home,"school-mcp","classroom-service.json");
    await changeSchool(home,{release,command});
    if (shape==="directory") await mkdir(managed);
    const file=shape==="directory"?join(managed,"keep"):managed;
    await writeFile(file,"not service data");
    release.manifest.classroom={installed:{client_id:"123-demo.apps.googleusercontent.com",client_secret:"example"}};
    await assert.rejects(changeSchool(home,{release,command}),/school_conflict/);
    assert.equal(await schoolVersion(home),"0.8.0");
    const removed=await changeSchool(home);
    assert.equal(removed.changed,true);
    assert.equal(removed.classroomPreserved,true);
    assert.equal(await schoolVersion(home),"");
    assert.equal(await readFile(file,"utf8"),"not service data");
  }
});
