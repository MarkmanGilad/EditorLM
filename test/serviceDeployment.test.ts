import assert from "node:assert/strict";
import { readFileSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { parseServiceDeployment, parseOcrDeployment } from "../src/gateway/serviceDeployment.js";

const manifest = () => ({ schemaVersion: 1, target: "dedicated-test",
  accountDeployment: { name: "credits-new-azure", projectRef: "abcdefghijklmnopqrst",
    origin: "https://billing-test.editorlm.com", ledgerUnit: "microcredits" },
  publishableKey: "sb_publishable_fixture", skillsOrigin: "https://billing-skills-test.editorlm.com" });

test("operator deployment accepts only complete, distinct isolated service destinations", () => {
  const valid = manifest(), target = parseServiceDeployment(valid);
  assert.equal(target.origins.account, "https://abcdefghijklmnopqrst.supabase.co");
  assert.equal(target.ledgerUnit, "microcredits");
  assert.ok(Object.isFrozen(target) && Object.isFrozen(target.origins));
  for (const origin of ["https://app.editorlm.com", "https://skills.editorlm.com", "https://test-cloud.editorlm.com",
    "https://editor.user.test-workspaces.editorlm.com", "https://outside.example", "http://billing-test.editorlm.com",
    valid.accountDeployment.origin + "/", valid.accountDeployment.origin + ":443", "https://x@billing-test.editorlm.com"])
    assert.throws(() => parseServiceDeployment({ ...valid, accountDeployment: { ...valid.accountDeployment, origin } }));
  for (const value of [null, [], { ...valid, extra: true }, { ...valid, target: "production" },
    { ...valid, skillsOrigin: valid.accountDeployment.origin }, { ...valid, publishableKey: "secret" },
    { ...valid, accountDeployment: { ...valid.accountDeployment, ledgerUnit: "tokens" } },
    { ...valid, accountDeployment: { ...valid.accountDeployment, projectRef: "kggaqypblwbpttlovtns" } }])
    assert.throws(() => parseServiceDeployment(value), /editorlm_service_deployment_invalid/);
});

test("the controller-generated manifest is accepted by the actual credit client parser", () => {
  const value = manifest();
  const configuration = { deploymentTarget: value.target, accountDeployment: value.accountDeployment,
    publishableKey: value.publishableKey, skillsOrigin: value.skillsOrigin };
  const source = "import sys,json;sys.path.insert(0,'infrastructure/azure');from workspace_billing_guest import service_manifest;print(json.dumps(service_manifest(json.load(sys.stdin))))";
  const generated = JSON.parse(execFileSync("python", ["-c", source], { input: JSON.stringify(configuration), encoding: "utf8" }));
  assert.deepEqual(parseServiceDeployment(generated), parseServiceDeployment(value));
});

function loader(options: { platform?: string; file?: object; parent?: object; read?: string; openError?: string } = {}) {
  const files = new Map<string, unknown>(), handles = new Map<number, string>();
  let opened = 0, closed = 0;
  const filename = join(__dirname, "../src/gateway/serviceDeployment.js"), exports: Record<string, any> = {};
  runInNewContext(readFileSync(filename, "utf8"), { exports, URL, Error, __dirname: join(__dirname, "../src/gateway"), process: { platform: options.platform ?? "linux", env: {} },
    require: (name: string) => {
      if (name === "node:path") return { join };
      assert.equal(name, "node:fs");
      return { constants: { ...constants, O_NOFOLLOW: 131072 },
        openSync: (file: string, flags: number) => {
          assert.ok(flags & 131072, "do not follow symlinks");
          if (options.openError || !files.has(file)) throw Object.assign(Error("fixture"), { code: options.openError ?? "ENOENT" });
          const handle = ++opened; handles.set(handle, file); return handle;
        },
        fstatSync: () => ({ isFile: () => true, uid: 0, nlink: 1, mode: 0o100644, size: 100, ...options.file }),
        lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => false, uid: 0, mode: 0o40755, ...options.parent }),
        readFileSync: (fd: number | string) => {
          const file = typeof fd === "string" ? fd : handles.get(fd)!;
          if (!files.has(file)) throw Object.assign(Error("fixture"), { code: "ENOENT" });
          return options.read ?? JSON.stringify(files.get(file));
        },
        closeSync: (fd: number) => { assert.ok(handles.delete(fd)); closed++; },
      };
    } });
  return { files, api: exports, get openHandles() { return opened - closed; } };
}
const markerPath = "/etc/editorlm/deployment.json", configPath = "/etc/editorlm/service-deployment.json";

test("new-target marker without a manifest fails closed; successful selection is frozen until restart", () => {
  const f = loader(); f.files.set(markerPath, { target: "dedicated-test" });
  assert.throws(() => f.api.serviceDeployment(), /invalid/);
  assert.equal(f.openHandles, 0);
  f.files.set(configPath, manifest());
  const target = f.api.serviceDeployment();
  f.files.set(configPath, { corrupt: true });
  assert.equal(f.api.serviceDeployment(), target);
  assert.equal(f.api.protectedAccountConfiguration().publishableKey, manifest().publishableKey);
  assert.equal(f.openHandles, 0);
  assert.equal(loader().api.serviceDeployment().name, "legacy");
  const desktop = loader({ platform: "win32" }); desktop.files.set(configPath, manifest());
  assert.equal(desktop.api.serviceDeployment().name, "legacy");
});

test("untrusted manifest metadata and I/O errors never fall back to production", () => {
  for (const options of [
    { file: { uid: 1000 } }, { file: { mode: 0o100664 } }, { file: { nlink: 2 } },
    { file: { size: 4097 } }, { file: { isFile: () => false } },
    { parent: { uid: 1000 } }, { parent: { mode: 0o40777 } }, { parent: { isSymbolicLink: () => true } },
    { read: "{" }, { openError: "EACCES" }, { openError: "ELOOP" },
  ]) {
    const f = loader(options); f.files.set(configPath, manifest());
    assert.throws(() => f.api.serviceDeployment(), /editorlm_service_deployment_invalid/);
    assert.equal(f.openHandles, 0);
  }
});

test("production transport uses the protected target even with hostile workspace configuration", () => {
  const filename = join(__dirname, "../src/gateway/transportPolicy.js"), exports: Record<string, any> = {};
  const realRequire = createRequire(filename), deployment = parseServiceDeployment(manifest());
  runInNewContext(readFileSync(filename, "utf8"), { exports, URL, Error,
    require: (name: string) => name === "./serviceDeployment.js" ? { serviceDeployment: () => deployment } : realRequire(name) });
  for (const kind of ["account", "account-web", "skills"] as const) {
    assert.equal(exports.configuredServiceUrl("https://attacker.example", kind).origin, deployment.origins[kind]);
    assert.throws(() => exports.trustedServiceUrl("https://app.editorlm.com", kind), /origin_invalid/);
    assert.throws(() => exports.trustedServiceUrl(deployment.origins[kind] + "/redirect", kind), /origin_invalid/);
  }
});

const ocrPath = "/etc/editorlm/ocr-deployment.json";
const ocrManifest = () => ({schemaVersion:1, deploymentId:parseServiceDeployment(manifest()).id,
  origin:"https://billing-ocr-test.editorlm.com"});

test("OCR destination must be isolated and bound to the exact new accounting deployment", () => {
  const target=parseServiceDeployment(manifest()), value=ocrManifest();
  assert.equal(parseOcrDeployment(value,target),value.origin);
  for (const origin of ["https://ocr.editorlm.com", target.origins["account-web"],target.origins.skills,
    target.origins.account,"https://outside.example","http://billing-ocr-test.editorlm.com",
    "https://test-cloud.editorlm.com",value.origin+"/",value.origin+":443"]) {
    assert.throws(()=>parseOcrDeployment({...value,origin},target),/invalid/);
  }
  for(const data of [undefined,null,{}, {...value,extra:true},{...value,schemaVersion:2},
    {...value,deploymentId:"another-deployment"}]) assert.throws(()=>parseOcrDeployment(data,target),/invalid/);
  assert.throws(()=>parseOcrDeployment(value,{...target,name:"legacy"}),/invalid/);
});

test("OCR configuration has no fallback and freezes only after a valid protected selection", () => {
  const f=loader();f.files.set(configPath,manifest());
  assert.throws(()=>f.api.ocrServiceOrigin(),/invalid/);
  f.files.set(ocrPath,{...ocrManifest(),deploymentId:"wrong"});
  assert.throws(()=>f.api.ocrServiceOrigin(),/invalid/);
  f.files.set(ocrPath,ocrManifest());
  assert.equal(f.api.ocrServiceOrigin(),ocrManifest().origin);
  f.files.set(ocrPath,{corrupt:true});
  assert.equal(f.api.ocrServiceOrigin(),ocrManifest().origin);
  assert.equal(f.openHandles,0);
  const legacy=loader();legacy.files.set(ocrPath,ocrManifest());
  assert.throws(()=>legacy.api.ocrServiceOrigin(),/invalid/);
  const desktop=loader({platform:"win32"});desktop.files.set(configPath,manifest());desktop.files.set(ocrPath,ocrManifest());
  assert.throws(()=>desktop.api.ocrServiceOrigin(),/invalid/);assert.equal(desktop.openHandles,0);
});

test("unsafe OCR configuration cannot select a destination after account configuration was cached", () => {
  for(const bad of [{file:{uid:1000}}, {file:{nlink:2}}, {file:{mode:0o100664}},
    {file:{size:4097}}, {parent:{isSymbolicLink:()=>true}}, {openError:"EACCES"}]) {
    const options:{file?:object;parent?:object;openError?:string}={};
    const f=loader(options);f.files.set(configPath,manifest());f.api.serviceDeployment();
    Object.assign(options,bad);f.files.set(ocrPath,ocrManifest());
    assert.throws(()=>f.api.ocrServiceOrigin(),/invalid/);assert.equal(f.openHandles,0);
  }
});

test("real OCR transport refuses missing configuration before obtaining tokens and uses only the protected origin", async () => {
  const deployment=loader();deployment.files.set(configPath,manifest());
  const filename=join(__dirname,"../src/gateway/ocrGatewayClient.js"), exports:Record<string,any>={};
  const realRequire=createRequire(filename), calls:{url:string;init:RequestInit}[]=[];
  const transport=async(url:string,init:RequestInit)=>{calls.push({url,init});return new Response(JSON.stringify({status:"running"}));};
  runInNewContext(readFileSync(filename,"utf8"),{exports,fetch:transport,AbortSignal,Error,URL,
    require:(name:string)=>name==="./serviceDeployment.js"?deployment.api:realRequire(name)});
  let tokens=0;
  const client=new exports.OcrGatewayClient({async getActiveAccessToken(){tokens++;return "synthetic";}});
  const id="77000000-0000-4000-8000-000000000001", signal=new AbortController().signal;
  await assert.rejects(client.poll(id,signal),/azure_ocr_configuration_invalid/);
  assert.equal(tokens,0);assert.equal(calls.length,0);
  deployment.files.set(ocrPath,ocrManifest());
  await client.poll(id,signal);
  assert.equal(tokens,1);assert.equal(calls.length,1);
  assert.equal(calls[0]!.url,`${ocrManifest().origin}/v1/jobs/${id}`);
  assert.equal(calls[0]!.init.method,"GET");assert.equal(calls[0]!.init.body,undefined);
  assert.equal(calls[0]!.init.redirect,"error");
});
