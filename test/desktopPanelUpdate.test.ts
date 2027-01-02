import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { getEditorLmPanelHtml, getPanelLayoutKey } from "../src/ui/panel.js";
import { parseDesktopUpdateStatus, parseDesktopUpdateCheck } from "../src/gateway/desktopSession.js";
import * as desktopMessages from "../src/ui/desktopMessages.js";

test("only idempotent readiness notifications retry a transient desktop handoff", async () => {
  const source = await readFile("out/src/gateway/desktopSession.js", "utf8");
  const api: any = {};
  const requests: string[] = [];
  let statuses: number[] = [];
  runInNewContext(source, {
    exports: api, process: { platform: "win32", env: { EDITORLM_DESKTOP_SESSION_FILE: "C:/fixture/session-123.json" } },
    require: (id:string) => id === "node:path" ? require("node:path").win32 :
      id.endsWith("/interfaceLocale.js") ? { getInterfaceLocale: () => "ar" } :
      { readFile: async () => JSON.stringify({port:12345,secret:"e".repeat(64)}) },
    setTimeout: (fn: () => void) => fn(), AbortSignal,
    fetch: async (uri:string, {headers}:{headers:Record<string, string>}) => {
      const action = uri.split("/").at(-1)!;
      assert.equal(new URL(uri).origin, "http://127.0.0.1:12345");
      assert.equal(headers["X-EditorLM-Locale"], ["download-update", "show-update", "diagnostics"].includes(action) ? "ar" : undefined);
      requests.push(action);
      const status = statuses.shift() ?? 200;
      return {ok:status===200, status};
    },
  });
  for (const action of ["ready","workspace-ready"]) {
    requests.length=0; statuses=[503,503,200];
    await api.desktopSession(action);
    assert.deepEqual(requests,[action,action,action]);
    requests.length=0; statuses=[503,503,503];
    await assert.rejects(api.desktopSession(action), /unavailable/);
    assert.equal(requests.length,3);
    requests.length=0; statuses=[403];
    await assert.rejects(api.desktopSession(action), /unavailable/);
    assert.equal(requests.length,1);
  }
  for (const action of ["sign-out","refresh","download-update","show-update","diagnostics"]) {
    requests.length=0; statuses=[503];
    await assert.rejects(api.desktopSession(action), /unavailable/);
    assert.deepEqual(requests,[action]);
  }
});

test("desktop update status rejects malformed metadata and strips credentials and URLs", () => {
  assert.deepEqual(parseDesktopUpdateStatus({currentVersion:"2.7.8", availableVersion:"2.7.9", busy:false,
    accessToken:"secret", url:"https://private.invalid"}), {currentVersion:"2.7.8", availableVersion:"2.7.9", busy:false});
  assert.deepEqual(parseDesktopUpdateStatus({currentVersion:"2.7.8", availableVersion:"2.7.9", installerReady:true, busy:false}),
    {currentVersion:"2.7.8", availableVersion:"2.7.9", installerReady:true, busy:false});
  assert.deepEqual(parseDesktopUpdateStatus({currentVersion:"2.7.8", availableVersion:"2.7.8", installerReady:true, busy:false}),
    {currentVersion:"2.7.8", busy:false});
  for (const version of ["2.7.8", "2.7.7", "<script>"]) {
    assert.deepEqual(parseDesktopUpdateStatus({currentVersion:"2.7.8", availableVersion:version, busy:true}),
      {currentVersion:"2.7.8", busy:true});
  }
  for (const value of [null, {}, {currentVersion:"x", busy:false}, {currentVersion:"2.7.8", busy:"false"}])
    assert.throws(() => parseDesktopUpdateStatus(value));
});

test("component status shows the active version, installer base and next-launch state", () => {
  const metadata = {currentVersion:"2.7.23", baseVersion:"2.7.21", availableVersion:"2.7.24", busy:false, componentUpdate:true};
  for (const ready of [false, true]) {
    const desktopUpdate = parseDesktopUpdateCheck({...metadata, state:"available", componentReady:ready});
    const html = getEditorLmPanelHtml({initialized:true, accountState:"active", interfaceLocale:"en", desktopUpdate});
    assert.match(html, /Active version.*2\.7\.23.*Base.*2\.7\.21/);
    if (ready) assert.match(html, /Reopen EditorLM to apply/);
    else assert.match(html, /Component update available/);
  }
  // A full installer is compared to the base even if the active components are newer.
  assert.equal(parseDesktopUpdateCheck({...metadata, state:"available", componentUpdate:false, availableVersion:"2.7.22"}).availableVersion, "2.7.22");
});

test("only a ready component on a compatible host can reopen the native restart choice", () => {
  const data = {currentVersion:"2.7.50", availableVersion:"2.7.51", busy:false,
    componentUpdate:true, componentReady:true, componentRestart:true};
  const render = (metadata:unknown) => getEditorLmPanelHtml({
    initialized:true,accountState:"active",interfaceLocale:"he",desktopUpdate:parseDesktopUpdateStatus(metadata)
  });
  const html = render(data);
  assert.match(html,/הצגת אפשרויות העדכון/);
  assert.match(html,/data-command="show-desktop-update"/);
  assert.doesNotMatch(html,/data-command="download-desktop-update"|רענון חלון אינו מספיק/);
  for (const change of [{componentReady:false},{componentUpdate:false},{componentRestart:"true"},
    {componentRestart:undefined},{availableVersion:"2.7.50"}]) {
    assert.equal(parseDesktopUpdateStatus({...data,...change}).componentRestart,undefined);
    assert.doesNotMatch(render({...data,...change}),/הצגת אפשרויות העדכון/);
  }
  assert.match(render({...data,componentRestart:undefined}),/רענון חלון אינו מספיק/);
  assert.doesNotMatch(render({...data,busy:true}),/הצגת אפשרויות העדכון/);
});

test("the panel shows desktop-only check/download controls, isolated version text and a disabled busy state", () => {
  for (const interfaceLocale of ["he", "en"]) {
    const state = {initialized:true, interfaceLocale, accountState:"active" as const};
    const cloud = getEditorLmPanelHtml(state);
    assert.doesNotMatch(cloud, /class="desktop-update/);
    const idle = {...state, desktopUpdate:{currentVersion:"2.7.8", busy:false}};
    assert.match(getEditorLmPanelHtml(idle), /data-command="check-desktop-update"/);
    const confirmed = {...idle, confirmedDesktopVersion:"2.7.8"};
    const confirmation = interfaceLocale === "he" ? /העורך מעודכן/ : /The editor is up to date/;
    assert.match(getEditorLmPanelHtml(confirmed), confirmation);
    assert.doesNotMatch(getEditorLmPanelHtml(idle), confirmation);
    assert.notEqual(getPanelLayoutKey(idle, 0), getPanelLayoutKey(confirmed, 0));
    const checking = getEditorLmPanelHtml({...confirmed, checkingDesktopUpdate:true});
    assert.match(checking, /data-command="check-desktop-update" disabled aria-busy="true"/);
    assert.doesNotMatch(checking, confirmation);
    assert.doesNotMatch(getEditorLmPanelHtml({...confirmed, confirmedDesktopVersion:"2.7.7"}), confirmation);
    const available = {...idle, desktopUpdate:{...idle.desktopUpdate, availableVersion:"2.7.9"}};
    const html = getEditorLmPanelHtml({...available, confirmedDesktopVersion:"2.7.8"});
    assert.doesNotMatch(html, confirmation);
    assert.match(html, /<bdi dir="ltr">2\.7\.9<\/bdi>/);
    assert.match(html, /data-command="download-desktop-update"/);
    assert.match(html, interfaceLocale === "he" ? /הורדת עדכון/ : /Download update/);
    const saved = getEditorLmPanelHtml({...available, desktopUpdate:{...available.desktopUpdate, installerReady:true}});
    assert.match(saved, /data-command="download-desktop-update" data-installer-ready="true"/);
    assert.match(saved, interfaceLocale === "he" ? /פתיחת המתקין שהורד/ : /Open downloaded installer/);
    assert.notEqual(getPanelLayoutKey(idle, 0), getPanelLayoutKey(available, 0));
    for (const installerReady of [false,true]) {
      const noWindow = getEditorLmPanelHtml({...available, desktopUpdate:{...available.desktopUpdate, installerReady, busy:true}});
      assert.doesNotMatch(noWindow, /Check the update window|בדקו את חלון העדכון/);
      assert.match(noWindow, /data-command="check-desktop-update">/);
      assert.match(noWindow, interfaceLocale === "he" ? /בדיקת מצב העדכון/ : /Check update status/);
      assert.doesNotMatch(noWindow, /data-command="(?:show|download)-desktop-update"/);
    }
  }
});

test("clicking download provides immediate feedback and sends only the fixed host action", () => {
  let click!: () => void;
  const messages: unknown[] = [];
  const button = {dataset:{command:"download-desktop-update", installerReady:"false"}, disabled:false, textContent:"הורדת עדכון",
    addEventListener: (_event: string, handler: () => void) => { click = handler; }};
  const html = getEditorLmPanelHtml({initialized:true, interfaceLocale:"he", desktopUpdate:{busy:false, availableVersion:"2.7.9"}});
  const script = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)][0][1];
  runInNewContext(script, {acquireVsCodeApi: () => ({getState: () => undefined, postMessage: (m: unknown) => messages.push(m)}),
    document:{querySelectorAll: (selector: string) => selector === "button[data-command]" ? [button] : [], querySelector: () => null}});
  click();
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "פותחים הורדה…");
  assert.equal(JSON.stringify(messages), '[{"command":"download-desktop-update"}]');
  button.disabled = false; button.dataset.installerReady = "true"; click();
  assert.equal(button.textContent, "בודקים את המתקין השמור…");
  assert.equal(JSON.stringify(messages), '[{"command":"download-desktop-update"},{"command":"download-desktop-update"}]');
});

function downloadActions(source: string) {
  const start = source.indexOf("async function offerDesktopUpdate(");
  const end = source.indexOf("async function checkForDesktopUpdates()", start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

async function downloadFixture(locale: string, installerReady = false) {
  const source = await readFile("out/src/extension.js", "utf8");
  const session = await readFile("out/src/gateway/desktopSession.js", "utf8");
  const api: Record<string, unknown> = {}, calls: string[] = [], notices: string[] = [], warnings: string[] = [];
  const status = {currentVersion:"2.8.3", availableVersion:"2.8.60003", busy:false, installerReady};
  let reply: unknown = {...status, state:"preparing"};
  let dismiss!: () => void, receive!: (message: unknown) => Promise<void>;
  const local = {getInterfaceLocale: () => locale};
  runInNewContext(session, {
    exports: api, AbortSignal, process: {platform:"win32", env:{EDITORLM_DESKTOP_SESSION_FILE:"C:/fixture/session-100.json"}},
    require: (id: string) => id === "node:path" ? require("node:path").win32 :
      id.endsWith("/interfaceLocale.js") ? local : {readFile: async () => JSON.stringify({port:12345, secret:"e".repeat(64)})},
    fetch: async (url: string, init: { headers: Record<string,string> }) => {
      if (url === "http://127.0.0.1:12345/update-offer") return Response.json(status);
      calls.push(url);
      assert.equal(init.headers["X-EditorLM-Locale"], locale);
      const value = await reply;
      if (value instanceof Error) throw value;
      return value instanceof Response ? value : Response.json(value);
    }
  });
  const start = source.indexOf("resolveWebviewView(view)"), end = source.indexOf("\n}\n", start);
  const {offer, panel} = runInNewContext(downloadActions(source) +
    `({offer:offerDesktopUpdate, panel:new (class { ${source.slice(start, end)} })()})`, {
    desktopSession_js_1:api, desktopMessages_js_1:desktopMessages, interfaceLocale_js_1:local,
    process:{platform:"win32"}, clearTimeout() {}, clearInterval() {}, setTimeout: () => ({unref() {}}), setInterval: () => ({unref() {}}),
    vscode:{window:{
      showInformationMessage(message:string, action?:string) {
        if (action) return Promise.resolve(action);
        notices.push(message);
        return new Promise<void>(resolve => {dismiss = resolve;});
      },
      showWarningMessage(message:string) { warnings.push(message); }
    }}
  });
  Object.assign(panel, {desktopUpdateState:status, refresh() {}, interfaceLocale:local.getInterfaceLocale});
  panel.resolveWebviewView({visible:true, show() {}, onDidDispose() {}, onDidChangeVisibility() {},
    webview:{onDidReceiveMessage: (callback: typeof receive) => {receive = callback;}}});
  return {offer, click:() => receive({command:"download-desktop-update"}), dismiss:() => dismiss(),
    reply:(value:unknown) => {reply = value;}, calls, notices, warnings};
}

test("a blocked download uses local feedback from either entry point and retries only on request", async () => {
  for (const locale of ["en","he","fr","es","ar"]) {
    const f = await downloadFixture(locale);
    const wait = desktopMessages.desktopText(locale,"updateBusy");
    await f.offer();
    const [deferred] = f.notices;
    assert.ok(deferred && deferred !== wait);
    assert.equal(f.calls.length,1);
    f.reply({state:"busy",currentVersion:"2.8.3",busy:true});
    await f.click();
    assert.deepEqual(f.notices,[deferred], "do not stack a second notice");
    f.dismiss();
    await f.click();
    assert.deepEqual(f.notices,[deferred,wait]);
    assert.equal(f.calls.length,3);
    f.reply({state:"downloading",currentVersion:"2.8.3",busy:true});
    await f.click();
    assert.deepEqual(f.calls,Array(4).fill("http://127.0.0.1:12345/download-update"));
    assert.deepEqual(f.notices,[deferred,wait], "an actual transfer owns its progress UI");
    assert.deepEqual(f.warnings,[]);
  }
});

test("preparing names the local action and requests another click only after workspace readiness", async () => {
  const wording = {
    en:["The download hasn’t started.", "The installer didn’t open.", "again"],
    fr:["Le téléchargement n’a pas démarré.", "Le programme d’installation ne s’est pas ouvert.", "à nouveau"],
    es:["La descarga no ha comenzado.", "El instalador no se ha abierto.", "vuelva a"],
    ar:["لم يبدأ التنزيل.", "لم يُفتح ملف التثبيت.", "مرة أخرى"],
    he:["ההורדה לא התחילה.", "המתקין לא נפתח.", "שוב"],
  };
  for (const [locale, [download,open,retry]] of Object.entries(wording)) {
    for (const saved of [false,true]) {
      const f = await downloadFixture(locale,saved);
      f.reply({state:"preparing",currentVersion:"2.8.3",busy:false,
        installerReady:!saved,message:"untrusted",action:"untrusted"});
      await f.offer();
      const [message] = f.notices;
      assert.ok(message.startsWith(saved ? open : download));
      assert.ok(message.includes(retry) && message.includes("EditorLM"));
      assert.ok(message.includes(desktopMessages.desktopText(locale,saved ? "openInstaller" : "download")));
      assert.ok(!message.includes(desktopMessages.desktopText(locale,saved ? "download" : "openInstaller")));
      assert.doesNotMatch(message,/untrusted|[{}]/);
      f.dismiss();
      await f.click();
      assert.deepEqual(f.notices,[message,message]);
      assert.equal(f.calls.length,2);
    }
  }
});

test("simultaneous panel and notification clicks share one handoff, including when the broker is unavailable", async () => {
  const f = await downloadFixture("fr");
  let finish!: (value:unknown) => void;
  f.reply(new Promise(resolve => {finish=resolve;}));
  const clicks = [f.offer(),f.click(),f.click()];
  await new Promise<void>(resolve => setImmediate(resolve));
  finish(new TypeError("offline"));
  await Promise.all(clicks);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.warnings,[desktopMessages.desktopText("fr","openUpdateFailed")]);
  f.reply({state:"preparing",currentVersion:"2.7.65",busy:false});
  await f.click();
  assert.equal(f.calls.length,2);
  assert.match(f.notices[0], /Le téléchargement n’a pas démarré/);
});

test("old acknowledgements, unrelated states and invalid metadata do not claim a blocked download", async () => {
  const f = await downloadFixture("es");
  const replies = [new Response(null,{status:204}), new Response("invalid"), {opened:true}, {},
    {state:"downloading",currentVersion:"2.7.65",busy:true}, {state:"busy",currentVersion:"2.8.3",busy:false},
    {state:"preparing",currentVersion:"other",busy:false}, {state:"preparing",currentVersion:"2.8.3",busy:true},
    {state:["preparing"],currentVersion:"2.8.3",busy:false}];
  for (const reply of replies) { f.reply(reply); await f.click(); }
  assert.equal(f.calls.length,replies.length);
  assert.deepEqual(f.notices,[]);
  assert.deepEqual(f.warnings,[]);
});

test("panel host routes fixed updater actions and stops metadata polling when disposed", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("resolveWebviewView(view)"), end = source.indexOf("\n}\n", start);
  let receive!: (message: unknown) => Promise<void>, poll!: () => Promise<void>, refreshed = 0, cleared = 0;
  let metadata: unknown;
  let result: unknown = {state:"current", currentVersion:"2.7.8"};
  const actions: string[] = [], disposals: Array<() => void> = [];
  const provider = runInNewContext(downloadActions(source) + `new (class { ${source.slice(start, end)} })()`, {
    setTimeout: () => ({unref() {}}), clearTimeout() {},
    setInterval: (handler: () => Promise<void>) => { poll = handler; return {unref() {}}; }, clearInterval: () => { cleared++; },
    desktopSession_js_1: {desktopSessionFile: () => "fixture", desktopUpdateStatus: async () => metadata,
      desktopSession: async (action: string) => {actions.push(action);}},
    checkForDesktopUpdates: async () => {actions.push("update"); return result;},
  });
  Object.assign(provider, {refresh() {refreshed++;}});
  const view = {visible:true, show() {}, onDidDispose: (callback: () => void) => disposals.push(callback),
    onDidChangeVisibility() {}, webview:{onDidReceiveMessage: (callback: typeof receive) => {receive = callback;}}};
  provider.resolveWebviewView(view);
  provider.lastRenderState = provider.lastPanelLayout = "idle";
  await receive({command:"download-desktop-update", url:"https://hostile.invalid", version:"99.0.0"});
  assert.equal(provider.lastRenderState, undefined, "a fast cancellation can finish between polls");
  assert.equal(provider.lastPanelLayout, undefined, "rebuild the locally disabled button even with unchanged metadata");
  await receive({command:"check-desktop-update"});
  assert.deepEqual(actions, ["download-update", "update"]);
  assert.equal(provider.confirmedDesktopVersion, "2.7.8");
  assert.equal(provider.checkingDesktopUpdate, false);
  result = {state:"unavailable"};
  await receive({command:"check-desktop-update"});
  assert.equal(provider.confirmedDesktopVersion, undefined);
  assert.equal(provider.checkingDesktopUpdate, false);
  const before = refreshed; await poll(); assert.equal(refreshed, before, "Unchanged metadata must not read project state again");
  metadata = {currentVersion:"2.7.8", busy:true}; await poll(); assert.equal(refreshed, before + 1);
  view.visible = false; await poll(); assert.equal(refreshed, before + 1);
  for (const dispose of disposals) dispose();
  assert.equal(cleared, 1);
});


test("check results are metadata only and distinct from unavailable or busy states", () => {
  const status = {currentVersion:"2.7.10",busy:false};
  assert.deepEqual(parseDesktopUpdateCheck({...status,state:"available",availableVersion:"2.7.11",url:"https://private.invalid",accessToken:"secret"}),
    {...status,state:"available",availableVersion:"2.7.11"});
  for (const value of [{...status,state:"available"},{...status,state:"current",availableVersion:"2.7.11"},{...status,state:"installing"}])
    assert.throws(() => parseDesktopUpdateCheck(value));
  assert.equal(parseDesktopUpdateCheck({...status,state:"unavailable"}).state,"unavailable");
});

test("a focused startup offers the verified update without opening a panel or downloading on dismissal", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const actions:string[] = [], prompts:string[][] = [];
  let status:Record<string,unknown> = {availableVersion:"2.7.27",sizeMB:920,unsigned:true};
  let selected = 2;
  const offer = runInNewContext(downloadActions(source) + "offerDesktopUpdate", {
    desktopMessages_js_1: desktopMessages, process: {platform:"win32"},
    interfaceLocale_js_1:{getInterfaceLocale:()=>"he"},
    desktopSession_js_1:{
      desktopUpdateStatus:async (action:string) => {assert.equal(action,"update-offer");return status;},
      desktopSession:async (action:string) => actions.push(action)
    },
    vscode:{window:{showInformationMessage:async (...items:string[]) => {prompts.push(items); return items[selected];}}}
  });
  await offer();
  assert.equal(actions.length,0);
  assert.match(prompts[0]![0]!,/2\.7\.27.*920 MB.*אינו חתום/);
  assert.equal(prompts[0]![2],"מאוחר יותר");
  selected=1;
  status={availableVersion:"2.7.27",installerReady:true};
  await offer();
  assert.equal(prompts[1]![1],"פתיחת המתקין שהורד");
  assert.deepEqual(actions,["download-update"]);
  for (status of [{},{availableVersion:"2.7.27",componentReady:true},{availableVersion:"2.7.27",busy:true}]) await offer();
  assert.equal(prompts.length,2);
});

test("ongoing transfers show progress, reconnect and reveal actions with validated numbers only", () => {
  const status = {currentVersion:"2.7.26",availableVersion:"2.7.27",busy:true,phase:"downloading"};
  const panel = (metadata:unknown) => getEditorLmPanelHtml({initialized:true,interfaceLocale:"en",desktopUpdate:parseDesktopUpdateStatus(metadata)});
  assert.match(panel({...status,percent:43}), /Downloading update · 43%/);
  assert.match(panel({...status,percent:43}), /data-command="show-desktop-update"/);
  assert.doesNotMatch(panel({...status,percent:103}), /103%/);
  assert.doesNotMatch(panel({...status,phase:"file name or error message"}), /file name or error message/);
  assert.match(panel({...status,phase:"retrying"}),/Retrying/);
  const saving = panel({...status,phase:"saving",percent:100});
  assert.match(saving,/Saving your work/);
  assert.match(saving,/data-command="show-desktop-update"/);
  assert.equal(parseDesktopUpdateStatus({...status,phase:"saving",percent:100}).percent,undefined);
  assert.equal(parseDesktopUpdateStatus({...status,busy:false,phase:"saving"}).phase,undefined);
  assert.match(panel({...status,phase:"verifying"}),/Verifying download/);
  const waiting = panel({...status,phase:"waitingWindows",percent:100});
  assert.match(waiting,/Waiting for Windows.*already approved.*Alt\+Tab/);
  assert.match(waiting,/data-command="show-desktop-update"/);
  assert.equal(parseDesktopUpdateStatus({...status,phase:"waitingWindows",percent:100}).percent,undefined);
  assert.equal(parseDesktopUpdateStatus({...status,busy:false,phase:"waitingWindows"}).phase,undefined);
});

test("checking reports a result without offering installation or calling download", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function checkForDesktopUpdates()"), end = source.indexOf("\n}\n",start)+2;
  let answer: unknown, checks=0;const messages:string[]=[];
  const check = runInNewContext(`(${source.slice(start,end)})`, {
    desktopMessages_js_1: desktopMessages,
    interfaceLocale_js_1:{getInterfaceLocale:()=>"en"}, desktopSession_js_1:{desktopCheckForUpdates:async()=>{checks++;return answer;}},
    vscode:{ProgressLocation:{Window:1},window:{withProgress:async (_options:unknown,task:()=>Promise<unknown>)=>task(),
      showInformationMessage:(message:string)=>messages.push(message),showWarningMessage:(message:string)=>messages.push(message)}}
  });
  answer={state:"available",availableVersion:"2.7.11"};await check();assert.match(messages.at(-1)!,/Download update in the EditorLM panel/);
  answer={state:"current"};await check();assert.match(messages.at(-1)!,/up to date/);
  answer={state:"unavailable"};await check();assert.match(messages.at(-1)!,/could not be checked/);
  for (const state of ["busy", "preparing"]) {
    answer = {state}; await check();
    assert.equal(messages.at(-1), desktopMessages.desktopText("en","updateBusy"));
  }
  assert.equal(checks,5);
});
