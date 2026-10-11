import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SourcePublicationMonitor } from "../src/sources/sourcePublicationMonitor.js";

test("missed watcher publications wake existing work once; failures retry and disposal stops", async () => {
  const root=await mkdtemp(join(tmpdir(),"editorlm-publication-"));let selected:string|undefined=root;
  let calls=0,fail=false;
  const monitor=new SourcePublicationMonitor(()=>selected,async observed=>{assert.equal(observed,root);calls++;if(fail)throw Error("temporary");});
  try {
    await monitor.check();assert.equal(calls,0);
    await mkdir(join(root,".editorlm/state"),{recursive:true});
    const file=join(root,".editorlm/state/source-registry.json");
    await writeFile(file,'{"revision":1}');await monitor.check();await monitor.check();assert.equal(calls,1);
    await writeFile(file,'{"revision":222}');fail=true;await assert.rejects(monitor.check());
    fail=false;await monitor.check();assert.equal(calls,3);
    selected=undefined;await monitor.check();selected=root;await monitor.check();assert.equal(calls,4);
    monitor.dispose();await writeFile(file,'{}');await monitor.check();assert.equal(calls,4);
  } finally {monitor.dispose();await rm(root,{recursive:true,force:true});}
});
