import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import { join, isAbsolute, basename, dirname } from "node:path";
import { createHash, verify } from "node:crypto";
import { atomicReplace } from "../shared/atomicReplace.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { boundedJson, transportOptions, trustedServiceUrl } from "../gateway/transportPolicy.js";
import { accountWebOrigin } from "../gateway/serviceDeployment.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";

const first = "0.8.2";
const pattern = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
const limit = 2_000_000;
const header = "[mcp_servers.editorlm_school]";
const files = ["package.json","school.cjs","access.cjs","portal.cjs","vault.cjs","local.cjs","webtop.cjs","classroom.cjs",
  "classroom.html","classroom.js","transfer.cjs","gradebook.cjs","search.cjs","view.html","view.js","START.txt","NOTICE.txt"].sort();
type Manifest = {kind:string; version:string; bytes:number; sha256:string; signature:string};
type Release = {manifest:unknown; bundle:unknown; keys:ReadonlyMap<string,string>};
function check(ok:unknown, message="school_integrity"): asserts ok { if (!ok) throw Error(message); }
function older(a:string,b:string) {
  const aa=a.split(".").map(Number), bb=b.split(".").map(Number);
  return (aa[0]-bb[0] || aa[1]-bb[1] || aa[2]-bb[2]) < 0;
}
function authenticate(value:unknown, keys:ReadonlyMap<string,string>):Manifest {
  const m = value as Manifest;
  check(m?.kind==="editorlm.school-mcp.v1" && typeof m.version==="string" && pattern.test(m.version)
    && !older(m.version,first) && typeof m.sha256==="string" && /^[a-f0-9]{64}$/.test(m.sha256)
    && Number.isSafeInteger(m.bytes) && m.bytes>0 && m.bytes<=limit);
  const payload=Buffer.from([m.kind,m.version,m.sha256,m.bytes].join("\n"));
  check(typeof m.signature==="string" && [...keys.values()].some(key=>verify(null,payload,key,Buffer.from(m.signature,"base64"))));
  return m;
}
export function verifySchoolRelease(release:Release) {
  const m=authenticate(release.manifest,release.keys), raw=release.bundle as Record<string,string>;
  check(raw && typeof raw==="object" && !Array.isArray(raw) && JSON.stringify(Object.keys(raw).sort())===JSON.stringify(files));
  const bytes=Buffer.from(JSON.stringify(raw,files));
  check(bytes.length===m.bytes && createHash("sha256").update(bytes).digest("hex")===m.sha256);
  const entries=files.map(name=>{
    check(typeof raw[name]==="string");
    const content=Buffer.from(raw[name],"base64");
    check(content.length>0 && content.toString("base64")===raw[name]);
    return {name,content};
  });
  const pkg=JSON.parse(Buffer.from(raw["package.json"],"base64").toString("utf8"));
  check(pkg.name==="editorlm-school-mcp" && pkg.version===m.version && pkg.main==="school.cjs");
  return {version:m.version,entries};
}

export async function permittedSchoolVersion(session:{userId:string;accessToken:string;expiresAt:number},request:typeof fetch=fetch) {
  try {
    if (!session.accessToken || !session.userId || !(session.expiresAt>Date.now())) return undefined;
    const base=trustedServiceUrl(accountWebOrigin(),"account-web");
    const response=await request(new URL("/download/school-mcp/access",base),{
      ...transportOptions(4500),headers:{Authorization:"Bearer "+session.accessToken,"Cache-Control":"no-store"}
    });
    if (response.status!==200 || !response.headers.get("content-type")?.startsWith("application/json")) {
      await response.body?.cancel();
      return undefined;
    }
    const grant=await boundedJson(response,1024) as Record<string,unknown>;
    return grant.kind==="editorlm.school-access.v1" && grant.allowed===true && grant.subject===session.userId
      && typeof grant.version==="string" && pattern.test(grant.version) && !older(grant.version,first)
      && session.expiresAt>Date.now() ? grant.version : undefined;
  } catch { return undefined; }
}

export async function checkSchoolAccess(session:{userId:string;accessToken:string;expiresAt:number},request:typeof fetch=fetch) {
  return !!await permittedSchoolVersion(session,request);
}

export async function downloadSchool(token:string,keys:ReadonlyMap<string,string>,request:typeof fetch=fetch):Promise<Release> {
  const base=trustedServiceUrl(accountWebOrigin(),"account-web");
  async function get(name:string,max:number) {
    const response=await request(new URL("/download/school-mcp/"+name,base),{...transportOptions(30000),
      headers:{Authorization:"Bearer "+token,"Cache-Control":"no-store"}});
    if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
      await response.body?.cancel();
      throw Error(response.status===403 ? "school_denied" : "school_unavailable");
    }
    return boundedJson(response,max);
  }
  const manifest=authenticate(await get("manifest",4096),keys);
  return {manifest,bundle:await get("bundle",limit),keys};
}
export async function desktopSchoolNode() {
  const runtime=process.env.EDITORLM_DESKTOP_RUNTIME;
  check(runtime && isAbsolute(runtime) && process.env.EDITORLM_DESKTOP_SESSION_FILE);
  const command=join(runtime,"node",process.platform==="win32"?"node.exe":"node");
  check((await fs.lstat(join(runtime,"node","node-receipt.json"))).isFile());
  check(await findSqliteCapableNodeRuntime({includeCodexRuntime:false})===command);
  return command;
}
export function desktopSchoolHome() {
  const home=process.env.CODEX_HOME;
  check(home && isAbsolute(home) && /[\\/]agents[\\/]codex$/.test(home) && process.env.EDITORLM_DESKTOP_SESSION_FILE);
  return home;
}
// Track just the separator we add when the original TOML has no final newline.
// On disconnect only remove it if our section still ends the file.
const insertedLine = "# EditorLM School inserted the preceding line break";
function section(home:string, version:string, command:string, inserted:boolean) {
  check(isAbsolute(command) && ["node","node.exe"].includes(basename(command)));
  return [header,"# EditorLM School "+version,...(inserted ? [insertedLine] : []),"command = "+JSON.stringify(command),
    "args = "+JSON.stringify([join(home,"school-mcp",version,"school.cjs")]),
    ...(older(version,first) ? [] : ['env_vars = ["EDITORLM_DESKTOP_SESSION_FILE", "EDITORLM_DESKTOP_OWNER"]']),
    "tool_timeout_sec = 660"].join("\n");
}
async function readConfig(home:string) {
  check(isAbsolute(home) && (await fs.lstat(home)).isDirectory());
  const config=join(home,"config.toml");
  const stat=await fs.lstat(config).catch(e=>{if(e.code!=="ENOENT") throw e;});
  check(!stat || stat.isFile(),"school_conflict");
  const raw=stat ? await fs.readFile(config,"utf8") : "";
  // Never claim quoted, inline, duplicate, nested or user-edited tables.
  check(!/^[ \t]*(?:["']?mcp_servers["']?\s*=|\[\s*["']?mcp_servers["']?\s*\][\s\S]*?^\s*["']?editorlm_school["']?\s*=)/m.test(raw),"school_conflict");
  const hits=[...raw.matchAll(/^[ \t]*(?:\[[^\r\n]*\beditorlm_school\b|[^#\r\n]*\beditorlm_school\b[^\r\n]*=|[ \t]*mcp_servers\s*=).*$/gm)];
  if (!hits.length) return {raw,config,version:"",start:raw.length,end:raw.length,inserted:!!raw && !raw.endsWith("\n")};
  const start=hits[0].index!;
  check(hits.length===1 && hits[0][0]===header,"school_conflict");
  const rest=raw.slice(start+header.length);
  const next=rest.search(/^[ \t]*\[/m);
  const block=raw.slice(start,next===-1?raw.length:start+header.length+next).trimEnd();
  const text=block.replace(/\r\n/g,"\n");
  const version=/^# EditorLM School ([0-9.]+)$/m.exec(text)?.[1];
  const command=/^command = (.*)$/m.exec(text)?.[1];
  const inserted=text.split("\n").includes(insertedLine);
  check(version && pattern.test(version) && command && section(home,version,JSON.parse(command),inserted)===text,"school_conflict");
  return {raw,config,version,start,end:start+block.length,inserted};
}
export async function schoolVersion(home:string) { return (await readConfig(home)).version; }
// Never allow a downloaded identity to specify a teacher, endpoint, token or scope.
function appIdentity(input:unknown) {
  const item=(input as {installed?:{client_id?:unknown; client_secret?:unknown}})?.installed;
  check(item && typeof item.client_id==="string" && /^[0-9]+-[a-z0-9-]{1,160}\.apps\.googleusercontent\.com$/.test(item.client_id)
    && typeof item.client_secret==="string" && /^[a-zA-Z0-9_-]{1,512}$/.test(item.client_secret)
    && Object.keys(item).length===2 && Object.keys(input as object).length===1);
  return {installed:{client_id:item.client_id,client_secret:item.client_secret}};
}
export async function classroomEntry(home:string,keys:ReadonlyMap<string,string>) {
  const version=await schoolVersion(home);
  check(version && !older(version,first),"school_update_required");
  const root=join(home,"school-mcp"), dir=join(root,version);
  check((await fs.lstat(root)).isDirectory() && (await fs.lstat(dir)).isDirectory());
  const receipt=join(root,version+".manifest.json");
  const info=await fs.lstat(receipt);
  check(info.isFile() && info.size<=4096);
  const manifest=authenticate(JSON.parse(await fs.readFile(receipt,"utf8")),keys);
  check(manifest.version===version && (await fs.readdir(dir)).length===files.length);
  const bundle:Record<string,string>={};
  for (const name of files) {
    const f=join(dir,name),stat=await fs.lstat(f);
    check(stat.isFile() && stat.size<=limit);
    bundle[name]=(await fs.readFile(f)).toString("base64");
  }
  verifySchoolRelease({manifest,bundle,keys});
  return join(dir,"school.cjs");
}
export async function launchClassroom(home:string,keys:ReadonlyMap<string,string>) {
  const entry=await classroomEntry(home,keys), node=await desktopSchoolNode();
  const child=spawn(node,[entry,"classroom"],{cwd:dirname(entry),windowsHide:true,stdio:"ignore"});
  await new Promise<void>((resolve,reject)=>{
    child.once("error",reject);
    child.once("spawn",resolve);
  });
  child.unref();
}

// Only this file belongs to the managed service. A separately supplied
// classroom-oauth.json and personal sign-ins are outside the package.
async function syncClassroomApp(root:string, app:ReturnType<typeof appIdentity> | undefined) {
  const file=join(root,"classroom-service.json");
  const info=await fs.lstat(file).catch(error=>{
    if ((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;
    return undefined;
  });
  let previous:string|undefined;
  if (info) {
    check(info.isFile() && info.size<=8192,"school_conflict");
    previous=await fs.readFile(file,"utf8");
    // Previous service installs write only this exact shape. Leave any other file intact.
    try {appIdentity(JSON.parse(previous));} catch {throw Error("school_conflict");}
  }
  if (!app) {
    if (!info) return false;
    await fs.unlink(file);
    return true;
  }
  const text=JSON.stringify(app);
  if (previous===text) return false;
  await atomicReplace(file,text);
  return true;
}

export async function changeSchool(home:string,install?:{release:Release; command:string}) {
  const target=install && verifySchoolRelease(install.release);
  // Reject an invalid application identity before staging a newer version.
  const identity=(install?.release.manifest as {classroom?:unknown}|undefined)?.classroom;
  const app=identity==null ? undefined : appIdentity(identity);
  check(isAbsolute(home) && (await fs.lstat(home)).isDirectory());
  const lock=await acquireOwnedFileLock(join(home,"config.toml.editorlm.lock"),"school-registration");
  try {
    const {raw,config,version,start,end,inserted}=await readConfig(home);
    const eol=raw.includes("\r\n")?"\r\n":"\n";
    let replacement="";
    let classroomChanged=false;
    if (target && install) {
      replacement=section(home,target.version,install.command,inserted).replaceAll("\n",eol);
      const root=join(home,"school-mcp");
      await fs.mkdir(root,{recursive:true,mode:0o700});
      check((await fs.lstat(root)).isDirectory());
      const previous=await fs.readdir(root);
      check(!older(target.version,version || first) && !previous.some(v=>pattern.test(v) && older(target.version,v)),"school_downgrade");
      const dir=join(root,target.version);
      if (!previous.includes(target.version)) {
        const temp=await fs.mkdtemp(join(root,".install-"));
        try {
          for (const {name,content} of target.entries) await fs.writeFile(join(temp,name),content,{flag:"wx",mode:0o600});
          await fs.rename(temp,dir);
        } finally { await fs.rm(temp,{recursive:true,force:true}); }
      }
      check((await fs.lstat(dir)).isDirectory() && (await fs.readdir(dir)).length===files.length);
      for (const {name,content} of target.entries) {
        const file=join(dir,name);
        check((await fs.lstat(file)).isFile() && (await fs.readFile(file)).equals(content));
      }
      const {kind,sha256,bytes,signature}=install.release.manifest as Manifest;
      await atomicReplace(join(root,target.version+".manifest.json"),
        JSON.stringify({kind,version:target.version,sha256,bytes,signature}));
      classroomChanged=await syncClassroomApp(root,app);
      if (!version) replacement=(inserted ? eol : "")+replacement+eol;
    }
    let prefix=raw.slice(0,start), suffix=raw.slice(end);
    if (!install && version) {
      if (inserted && suffix===eol && prefix.endsWith(eol)) prefix=prefix.slice(0,-eol.length);
      suffix=suffix.replace(/^\r?\n/,"");
    }
    const after=prefix+replacement+suffix;
    check((await readConfig(home)).raw===raw,"school_conflict");
    if (after!==raw) await atomicReplace(config,after);
    // Removing the registration must still work if the optional app file was moved or edited.
    let classroomPreserved=false;
    if (!install && version) {
      const root=join(home,"school-mcp");
      try {
        check((await fs.lstat(root)).isDirectory(),"school_conflict");
        classroomChanged=await syncClassroomApp(root,undefined);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code!=="ENOENT") classroomPreserved=true;
      }
    }
    return {changed:after!==raw,classroomChanged,classroomPreserved,version:target?.version};
  } finally {await lock.release();}
}
