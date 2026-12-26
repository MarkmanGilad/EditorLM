// Private release QA only. The real retained MCP talks to a disposable account
// process on 127.0.0.1. The injected fetch refuses every non-fixture request.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, cp, readFile, writeFile, rm, readdir } = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { once } = require("node:events");
const packaged = process.env.EDITORLM_QA_COMPONENT;
const source = packaged ? path.resolve(packaged) : path.resolve(__dirname, "..");
const { installMcpRuntime } = require(path.join(source,"out/src/integrations/mcpRuntime.js"));

const service = `
import json, os, socket, sys, threading, secrets, time
from pathlib import Path
site=os.environ.get('EDITORLM_QA_SITE')
if site: sys.path.insert(0,site)
import uvicorn
from email_signin import EmailSignIn
from secret_records import RecordCipher
from support_store import support_for_desktop
from test_auth import FakeProvider, MemoryStore
from web_app import create_app

if site:
    for name in ("support_store","support_reports","web_app","support_routes"):
        module=__import__(name)
        assert Path(module.__file__).resolve().parent==Path(site).resolve()
sock = socket.socket()
sock.bind(("127.0.0.1",0))
origin = "http://127.0.0.1:"+str(sock.getsockname()[1])
key = secrets.token_bytes(32)
for k in list(os.environ):
    if k.startswith("EDITORLM_"): del os.environ[k]
os.environ["EDITORLM_DESKTOP_DIAGNOSTICS_ENABLED"]="true"
os.environ["EDITORLM_DESKTOP_DIAGNOSTIC_DIRECTORY"]=sys.argv[1]
store=MemoryStore(time.time)
store.cipher=RecordCipher("qa", {"qa": secrets.token_bytes(32)})
flow=EmailSignIn(store,FakeProvider(),key)
support=support_for_desktop(flow)
assert support is not None and not support.delivery_configured
app = create_app(flow, origin, support=support)
server = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False, proxy_headers=False))
thread = threading.Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True)
thread.start()
for i in range(300):
    if server.started: break
    if not thread.is_alive(): raise RuntimeError("support startup")
    time.sleep(.02)
assert server.started
print(json.dumps(sock.getsockname()[1]), flush=True)
for line in sys.stdin:
    if line.strip()=="stop": break
    rows=support.list()
    print(json.dumps([{"number":r["number"], "report":r["report"], "state":r["state"]} for r in rows]),flush=True)
server.should_exit=True
thread.join(5)
sock.close()
`;

async function browserReports(port, rows) {
  const puppeteer=require("../vendor/rtf-markdown-editor/node_modules/puppeteer-core");
  const {browserExecutable}=require("./qa-browser.cjs");
  const base="http://127.0.0.1:"+port;
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),
    args:["--disable-background-networking","--no-first-run"]});
  const report=process.env.EDITORLM_TEST_REPORT;
  try {
    const page=await browser.newPage();
    const outside=[],errors=[];
    page.setDefaultTimeout(9000);
    page.on("pageerror",e=>errors.push(e.message));
    await page.setRequestInterception(true);
    page.on("request",request=>{
      const url=new URL(request.url());
      if (url.origin===base || url.protocol==="data:" || url.href==="about:blank") return request.continue();
      outside.push(url.hostname);return request.abort();
    });
    let count=(await rows()).length;
    for (const lang of ["he","en"]) {
      const he=lang==="he";
      await page.setViewport(he ? {width:375,height:812} : {width:960,height:860});
      const res=await page.goto(base+"/support/report?lang="+lang+"&channel=vscode");
      assert.equal(res.status(),200);
      assert.deepEqual(await page.evaluate(()=>[document.documentElement.dir,
        [...document.querySelectorAll("form [required]")].map(x=>x.name),document.querySelector("form details").open]),
        [he?"rtl":"ltr",["title","description"],false]);
      const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
      assert(await fits(),"form too wide");
      if(report)await page.screenshot({path:path.join(report,"report-"+lang+".png"),fullPage:true});
      await page.click("form button");
      assert.equal((await rows()).length,count,"empty report submitted");
      await page.click("form details summary");
      assert(await fits(),"expanded form too wide");
      await page.click("form details summary");
      await page.focus("form #title");
      await page.keyboard.type(he?"המרת המסמך נעצרה":"Conversion stopped");
      await page.focus("#description");
      await page.keyboard.type((he?"העורך נעצר במהלך השמירה":"The editor stopped during save")+"\nwork/confidential.pdf\nnobody@example.invalid");
      const [posted]=await Promise.all([page.waitForNavigation(),page.click("form button")]);
      assert.equal(posted.status(),200);
      const text=await page.evaluate(()=>document.body.innerText);
      const id=text.match(/ELM-[A-Z2-7]{4}-[A-Z2-7]{4}/)?.[0];
      assert(id,"missing receipt");
      await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      });
      assert(await fits(),"receipt too wide");
      assert.deepEqual(await page.evaluate(()=>{
        const code=document.querySelector("code.support-number");
        const rect=code.getBoundingClientRect();
        return [code.innerText,getComputedStyle(code).direction,rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight];
      }),[id,"ltr",true]);
      if(report)await page.screenshot({path:path.join(report,"receipt-"+lang+".png")});
      const records=await rows();
      assert.equal(records.length,++count);
      const record=records.find(item=>item.number===id);
      assert.equal(record.report.channel,"vscode");
      assert.doesNotMatch(record.report.description,/confidential|nobody|example/);
    }
    assert.deepEqual(outside,[]);
    assert.deepEqual(errors,[]);
    console.log("Actual Hebrew and English browser forms delivered two sanitized reports without login. No outside requests.");
  } finally {await browser.close();}
}

test("installed MCP -> consent -> real isolated HTTP account service -> encrypted receipt after lost response", { timeout: 75_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "editorlm-support-e2e-"));
  const processes = [];
  function fixture(cmd, args, cwd) {
    const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["pipe","pipe","pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" } });
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity})[Symbol.asyncIterator]();
    let stderr = "";
    child.stderr.on("data", b => { stderr += b; });
    const closed = once(child, "close");
    processes.push({ child, closed });
    return { send: data => child.stdin.write(JSON.stringify(data) + "\n"),
      read: async () => {
        let timer;
        try {
          const line = await Promise.race([lines.next(), new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error("No response: " + stderr.slice(-500))), 15000);
          })]);
          if (line.done) throw Error("Early shutdown: " + stderr.slice(-500));
          return JSON.parse(line.value);
        } finally { clearTimeout(timer); }
      } };
  }
  try {
    const server = fixture(process.env.EDITORLM_TEST_SERVICE_PYTHON || "python", ["-B","-u","-c",service,root],
      path.resolve("gateway/account-service"));
    const port = await server.read();
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
    const rows = async () => { server.send("list"); return server.read(); };
    const ext = path.join(root, "installed"), project = path.join(root, "תיקייה & test");
    await mkdir(project);
    for (const sub of ["out/src","resources/runtime-dependencies/tiktoken","resources/project-shell/skills/stubs"]) {
      await cp(path.join(source,sub), path.join(ext, sub), { recursive: true });
    }
    const origin = "https://test-account.editorlm.com";
    const deployment = { schemaVersion:1,target:"dedicated-test",accountDeployment:{name:"credits-new-azure",
      origin,projectRef:"a".repeat(20),ledgerUnit:"microcredits"},skillsOrigin:"https://test-skills.editorlm.com",publishableKey:"sb_publishable_fixture" };
    if (packaged) {
      assert.equal(require(path.join(source,"package.json")).version,require("../package.json").version);
      await cp(path.join(source,"desktop-service.json"), path.join(ext,"desktop-service.json"));
    } else await writeFile(path.join(ext,"desktop-service.json"), JSON.stringify(deployment));
    // A project-local file can neither configure nor redirect support.
    await writeFile(path.join(project,"desktop-service.json"), JSON.stringify({ origin: "https://invalid.invalid" }));
    const info = { extensionPath: ext, extension:{packageJSON: require(path.join(source,"package.json"))}, globalStorageUri:{fsPath:path.join(root,"storage")} };
    const runtime = await installMcpRuntime(info);
    assert.equal(runtime.changed, true);
    assert.equal((await installMcpRuntime(info)).changed, false);
    assert.equal(await readFile(path.join(path.dirname(runtime.serverPath), "..", "support-origin"), "utf8"), origin);
    const hook = path.join(root, "loopback.cjs");
    await writeFile(hook, `
      const http = global.fetch;
      let lost = false;
      global.fetch = async (url,init) => {
        if (url !== "https://test-account.editorlm.com/api/support/reports" || init.method !== "POST" ||
            init.credentials !== "omit" || init.redirect !== "error" || Object.keys(init.headers).length !== 3) throw Error("unexpected transport");
        const reply = await http("http://127.0.0.1:${port}/api/support/reports", init);
        if (!lost) { lost=true; await reply.text(); throw Error("Simulated lost acknowledgement"); }
        return reply;
      };`);
    const agent = fixture(process.execPath, ["--require",hook,runtime.serverPath,"--agent-host","codex","--project-root",project,"--bridge-registry",path.join(root,"no-bridge")],project);
    let id=0;
    const call = (method,params) => agent.send({ jsonrpc:"2.0",id:++id,method,params });
    const tool = (name,args) => call("tools/call",{name,arguments:args});
    const result = async () => {
      const reply = await agent.read();
      assert.equal(reply.id,id);
      assert.ok(!reply.result?.isError && reply.result?.content,JSON.stringify(reply));
      return JSON.parse(reply.result.content[0].text);
    };
    const submit = data => tool("editorlm_submit_issue_report",data);
    const prepare = async () => {
      tool("editorlm_prepare_issue_report",{title:"העורך נעצר",description:"שגיאה בשמירה\nuser@example.org\nwork/private.pdf", error_code:"EPERM"});
      const draft=await result();
      assert.equal(draft.status,"draft");
      assert.doesNotMatch(draft.summary,/example|private/);
      return {report_id:draft.report_id,content_sha256:draft.content_sha256};
    };
    call("initialize",{capabilities:{elicitation:{}},protocolVersion:"2025-06-18"});
    assert.equal((await agent.read()).result.serverInfo.version,info.extension.packageJSON.version);
    const denied = await prepare();
    submit({...denied,approved:true});
    assert.ok((await agent.read()).result.isError);
    submit(denied);
    let prompt=await agent.read();
    assert.equal(prompt.method,"elicitation/create");
    assert.deepEqual(await rows(),[]);
    agent.send({jsonrpc:"2.0",id:prompt.id,result:{action:"decline"}});
    assert.equal((await result()).status,"cancelled");
    const draft=await prepare();
    submit(draft);
    prompt=await agent.read();
    assert.equal(prompt.method,"elicitation/create");
    assert.match(prompt.params.message,/העורך נעצר/);
    assert.doesNotMatch(prompt.params.message,/private|example/);
    assert.deepEqual(await rows(),[]);
    agent.send({jsonrpc:"2.0",id:prompt.id,result:{action:"accept",content:{send:true}}});
    assert.equal((await result()).status,"unconfirmed");
    const saved=await rows();
    assert.equal(saved.length,1);
    assert.equal(saved[0].report.channel,"agent");
    assert.doesNotMatch(JSON.stringify(saved),/example|private|[A-Za-z]:\\/);
    assert.equal(saved[0].report.appVersion,info.extension.packageJSON.version);
    submit(draft);
    const receipt=await result();
    assert.equal(receipt.status,"received");
    assert.equal(receipt.supportNumber,saved[0].number);
    assert.deepEqual(await rows(),saved);
    assert.deepEqual(await readdir(project),["desktop-service.json"]);
    const last=await prepare();
    submit(last);
    prompt=await agent.read();
    assert.equal(prompt.method,"elicitation/create");
    await mkdir(path.join(project,".editorlm","state"),{recursive:true});
    await writeFile(path.join(project,".editorlm","state","capabilities.json"),JSON.stringify({schemaVersion:1,hosts:["claude-code"],enabled:{}}));
    agent.send({jsonrpc:"2.0",id:prompt.id,result:{action:"accept",content:{send:true}}});
    assert.equal((await result()).status,"not_sent");
    assert.deepEqual(await rows(),saved);
    submit(last);
    assert.equal((await agent.read()).error.data.editorlmCode,"capability_provider_not_enabled");
    if(process.env.EDITORLM_TEST_SUPPORT_BROWSER==="1")await browserReports(port,rows);
    console.log("Real local POST verified. Zero records before consent, one after two identical attempts. No account or project initialization.");
  } finally {
    for (const {child,closed} of processes.reverse()) {
      if (child.exitCode === null) child.stdin.end();
      const timer=setTimeout(()=>child.kill(),3000);
      try { await closed; } finally { clearTimeout(timer); }
    }
    await rm(root,{recursive:true,force:true});
  }
});
