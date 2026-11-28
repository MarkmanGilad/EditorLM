import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

function load(target: () => { name: string; id?: string }, create: (id: string) => () => { state: string }, platform = "linux") {
  const exports: Record<string, any> = {};
  const dependencies: Record<string, unknown> = {
    "./serviceDeployment.js": { serviceDeployment: target },
    "./cloudStorageReader.js": { createStorageReader: create },
  };
  runInNewContext(readFileSync(path.resolve(__dirname, "../src/gateway/cloudStorage.js"), "utf8"), {
    exports, process: {platform}, require: (name: string) => {
      assert.ok(Object.hasOwn(dependencies, name), "Quota lookup must not access a project, editor or provider");
      return dependencies[name];
    },
  });
  return () => JSON.parse(JSON.stringify(exports.cloudStorageState()));
}

test("cloud quota is read through one deployment-bound reader without a native editor dependency", () => {
  let selected=0,created=0,state="available";
  const read=load(()=>{selected++;return {name:"credits-new-azure",id:"synthetic-deployment"};},id=>{
    created++;assert.equal(id,"synthetic-deployment");return()=>({state});
  });
  assert.deepEqual(read(),{state:"available"});state="full";
  assert.deepEqual(read(),{state:"full"});assert.equal(selected,1);assert.equal(created,1);
});

for (const platform of ["win32", "darwin"]) test(`${platform} local storage does not require Azure disk metadata`, () => {
  const read=load(()=>({name:"credits-new-azure",id:"synthetic"}),()=>{throw Error("Desktop must not read cloud disk metadata");},platform);
  assert.deepEqual(read(),{state:"available"});
});

test("a storage reader or deployment failure stays unknown without a legacy fallback", () => {
  const failedDeployment=load(()=>{throw Error("private configuration");},()=>{throw Error("must not create");});
  assert.deepEqual(failedDeployment(),{state:"unknown"});
  const failedReader=load(()=>({name:"credits-new-azure",id:"synthetic"}),()=>()=>{throw Error("private metadata");});
  assert.deepEqual(failedReader(),{state:"unknown"});assert.deepEqual(failedReader(),{state:"unknown"});
});

test("historical deployment does not acquire a new cloud disk restriction", () => {
  const read=load(()=>({name:"legacy"}),()=>{throw Error("legacy has no cloud quota reader");});
  assert.deepEqual(read(),{state:"available"});
});
