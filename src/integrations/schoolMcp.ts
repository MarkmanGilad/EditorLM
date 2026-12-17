import * as fs from "node:fs/promises";
import { join, isAbsolute, basename } from "node:path";
import { createHash, verify } from "node:crypto";
import { atomicReplace } from "../shared/atomicReplace.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { boundedJson, transportOptions, trustedServiceUrl } from "../gateway/transportPolicy.js";
import { accountWebOrigin } from "../gateway/serviceDeployment.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";

const pinned = "0ea20caee0fd8cd753d74ed7caa1a40eafc3b901444257bafd3641a68dd5d02d";
const first = "0.6.0";
const pattern = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
const limit = 2_000_000;
const header = "[mcp_servers.editorlm_school]";
const files = ["package.json","school.cjs","portal.cjs","vault.cjs","local.cjs","webtop.cjs","classroom.cjs",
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
  if (m.version===first) check(m.sha256===pinned);
  else {
    const payload=Buffer.from([m.kind,m.version,m.sha256,m.bytes].join("\n"));
    check(typeof m.signature==="string" && [...keys.values()].some(key=>verify(null,payload,key,Buffer.from(m.signature,"base64"))));
  }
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
function section(home:string, version:string, command:string) {
  check(isAbsolute(command) && ["node","node.exe"].includes(basename(command)));
  return [header,"# EditorLM School "+version,"command = "+JSON.stringify(command),
    "args = "+JSON.stringify([join(home,"school-mcp",version,"school.cjs")]),"tool_timeout_sec = 660"].join("\n");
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
  if (!hits.length) return {raw,config,version:"",start:raw.length,end:raw.length};
  const start=hits[0].index!;
  check(hits.length===1 && hits[0][0]===header,"school_conflict");
  const rest=raw.slice(start+header.length);
  const next=rest.search(/^[ \t]*\[/m);
  const block=raw.slice(start,next===-1?raw.length:start+header.length+next).trimEnd();
  const text=block.replace(/\r\n/g,"\n");
  const version=/^# EditorLM School ([0-9.]+)$/m.exec(text)?.[1];
  const command=/^command = (.*)$/m.exec(text)?.[1];
  check(version && pattern.test(version) && command && section(home,version,JSON.parse(command))===text,"school_conflict");
  return {raw,config,version,start,end:start+block.length};
}
export async function schoolVersion(home:string) { return (await readConfig(home)).version; }
export async function changeSchool(home:string,install?:{release:Release; command:string}) {
  const target=install && verifySchoolRelease(install.release);
  check(isAbsolute(home) && (await fs.lstat(home)).isDirectory());
  const lock=await acquireOwnedFileLock(join(home,"config.toml.editorlm.lock"),"school-registration");
  try {
    const {raw,config,version,start,end}=await readConfig(home);
    const eol=raw.includes("\r\n")?"\r\n":"\n";
    let replacement="";
    if (target && install) {
      replacement=section(home,target.version,install.command).replaceAll("\n",eol);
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
      if (!version) replacement=(raw && !raw.endsWith("\n") ? eol : "")+replacement+eol;
    }
    const after=raw.slice(0,start)+replacement+raw.slice(end);
    check((await readConfig(home)).raw===raw,"school_conflict");
    if (after!==raw) await atomicReplace(config,after);
    return {changed:after!==raw,version:target?.version};
  } finally {await lock.release();}
}
