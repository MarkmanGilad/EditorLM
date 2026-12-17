import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {classroomEntry,changeSchool,downloadSchool,schoolVersion,verifySchoolRelease} from "../src/integrations/schoolMcp.js";
import {ownedCodexSection} from "../src/integrations/codexMcpOwnership.js";

function pkg() {
  const command=process.platform==="win32"?"python":"python3";
  const raw=execFileSync(command,["-B","-c","import school_package as p,json; print(json.dumps([p.manifest(),json.loads(p.bundle())]))"],
    {cwd:join(process.cwd(),"gateway/account-service"),encoding:"utf8",windowsHide:true});
  const [manifest,bundle]=JSON.parse(raw);
  return {manifest,bundle,keys:new Map<string,string>()};
}
test("pinned school package, bearer on both calls, no redirects or untrusted paths",async()=>{
  const p=pkg();
  const calls:string[]=[];
  const release=await downloadSchool("example",p.keys,async(url,init)=>{
    const path=new URL(String(url)).pathname;
    calls.push(path);
    assert.equal(init?.redirect,"error");
    assert.equal((init?.headers as any).Authorization,"Bearer example");
    return Response.json(path.endsWith("manifest")?p.manifest:p.bundle);
  });
  assert.equal(verifySchoolRelease(release).version,"0.7.0");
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
  const command=process.execPath,release=pkg();
  assert.equal(await schoolVersion(home),"");
  assert.equal((await changeSchool(home,{release,command})).changed,true);
  assert.equal(ownedCodexSection(await readFile(file,"utf8")),ownedCodexSection(original));
  assert.equal((await changeSchool(home,{release,command})).changed,false);
  const newer=pkg();
  const meta=JSON.parse(Buffer.from(newer.bundle["package.json"],"base64").toString());
  meta.version=newer.manifest.version="0.7.1";
  newer.bundle["package.json"]=Buffer.from(JSON.stringify(meta)).toString("base64");
  const bytes=Buffer.from(JSON.stringify(newer.bundle));
  const m=newer.manifest;
  m.bytes=bytes.length;m.sha256=createHash("sha256").update(bytes).digest("hex");
  const pair=generateKeyPairSync("ed25519");
  newer.keys.set("key",String(pair.publicKey.export({type:"spki",format:"pem"})));
  await assert.rejects(changeSchool(home,{release:newer,command}));
  m.signature=sign(null,Buffer.from([m.kind,m.version,m.sha256,m.bytes].join("\n")),pair.privateKey).toString("base64");
  await changeSchool(home,{release:newer,command});
  assert.equal(await schoolVersion(home),"0.7.1");
  await assert.rejects(changeSchool(home,{release,command}),/downgrade/);
  await writeFile(join(home,"school-mcp","0.7.1","school.cjs"),"tampered");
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
  assert.equal(entry,join(home,"school-mcp","0.7.0","school.cjs"));
  assert.doesNotMatch(await readFile(join(home,"config.toml"),"utf8"),/example|client_id/);
  assert.deepEqual(JSON.parse(await readFile(join(home,"school-mcp","classroom-service.json"),"utf8")),{installed:client});
  release.manifest.classroom={installed:{...client,refresh_token:"bad"}};
  await assert.rejects(changeSchool(home,{release,command}));
  await writeFile(entry,"tampered");
  await assert.rejects(classroomEntry(home,release.keys));
  await changeSchool(home);
  await assert.rejects(classroomEntry(home,release.keys));
});
