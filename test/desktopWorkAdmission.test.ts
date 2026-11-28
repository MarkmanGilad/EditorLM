import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { FundingWorkAdmission, StorageWorkAdmission, type AutomaticWorkAdmission } from "../src/core/automaticWorkAdmission.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";

function load(platform: string, funding: () => {state:string}, storage: () => {state:string}) {
  const exports: Record<string,any> = {};
  runInNewContext(readFileSync(path.resolve(__dirname,"../src/gateway/automaticCloudWork.js"),"utf8"), {
    exports, process:{platform}, require:(name:string) => {
      const dependencies: Record<string,unknown> = {
        "../core/automaticWorkAdmission.js":{FundingWorkAdmission,StorageWorkAdmission},
        "./serviceDeployment.js":{serviceDeployment:()=>({name:"credits-new-azure",id:"synthetic"})},
        "./cloudFundingReader.js":{createReader:()=>funding},
        "./cloudStorage.js":{cloudStorageState:storage},
      };
      assert.ok(Object.hasOwn(dependencies,name)); return dependencies[name];
    },
  });
  return {gate:exports.automaticCloudWork as AutomaticWorkAdmission, fence:exports.registerAutomaticWorkFence};
}

for (const platform of ["win32","darwin"]) test(`${platform} registers local sources and reconciles timestamp-only changes without cloud grants`,async()=>{
  const {gate}=load(platform,()=>{assert.fail("Desktop must not inspect cloud funding");},()=>{assert.fail("Desktop must not inspect cloud storage");});
  assert.equal(gate.canStart(),true); gate.begin()!(); gate.beginRecovery!()!();
  const root=await fs.mkdtemp(path.join(tmpdir(),"elm-desktop-admission-"));
  try {
    await fs.mkdir(path.join(root,"sources"));
    await writeProjectSettings(root,{conversation:"English",artifact:"English",layoutVersion:2});
    const file=path.join(root,"sources","sample.txt"); await fs.writeFile(file,"Synthetic local source\n");
    assert.equal((await processExistingBasicTextSources(root,undefined,gate))[0].outcome,"processed");
    const before=(await readSourceRegistry(root)).sources["sources/sample.txt"];
    const log=await fs.readFile(path.join(root,".editorlm/state/processing-log.jsonl"),"utf8");
    const later=new Date(Date.now()+10000); await fs.utimes(file,later,later);
    assert.equal((await processExistingBasicTextSources(root,undefined,gate))[0].outcome,"processed");
    const after=(await readSourceRegistry(root)).sources["sources/sample.txt"];
    assert.equal(after.sourceSha256,before.sourceSha256);
    assert.equal(after.lastProcessed!.canonicalTextSha256,before.lastProcessed!.canonicalTextSha256);
    assert.equal(after.lastProcessed!.sourceModifiedAtMs,(await fs.stat(file)).mtimeMs);
    assert.equal(await fs.readFile(path.join(root,".editorlm/state/processing-log.jsonl"),"utf8"),log);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test("Linux credit work still requires funding, cloud storage and an active native fence",()=>{
  let funding="unknown",storage="available",active=0;
  const {gate,fence}=load("linux",()=>({state:funding}),()=>({state:storage}));
  assert.equal(gate.canStart(),false); assert.equal(gate.begin(),undefined);
  funding="funded"; assert.equal(gate.begin(),undefined);
  const registration=fence(()=>{active++;return()=>{active--;};});
  const release=gate.begin()!;assert.equal(active,1);
  funding="draining";assert.equal(gate.begin(),undefined);release();assert.equal(active,0);
  funding="funded";storage="unknown";assert.equal(gate.begin(),undefined);
  storage="full";assert.equal(gate.begin(),undefined);
  storage="available";gate.begin()!();registration.dispose();assert.equal(gate.begin(),undefined);
});

for (const platform of ["win32","darwin"]) test(`${platform} never starts the cloud idle/stop adapter`,()=>{
  const exports:Record<string,any>={};
  runInNewContext(readFileSync(path.resolve(__dirname,"../src/integrations/cloudIdleSession.js"),"utf8"),{
    exports,process:{platform},require:(name:string)=>name==="../gateway/serviceDeployment.js"
      ?{serviceDeployment:()=>({name:"credits-new-azure",id:"synthetic"})}: {},
  });
  const context={subscriptions:[]};
  exports.registerCloudIdleSession(context,()=>assert.fail("No cloud worker on desktop"));
  assert.deepEqual(context.subscriptions,[]);
});
