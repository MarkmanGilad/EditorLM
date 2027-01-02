"""Prepare an isolated internal native editor from a pinned VSCodium build."""
import argparse
import os
import base64
import hashlib
import json
import platform
import plistlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree
from urllib.parse import urlsplit
from bundled_copilot import build_copilot, verify_copilot, VERSION as COPILOT_VERSION, replace_once

VERSION = "1.143.17232"
ARCHIVES = {"win32-x64": "a1090868af8ac0ac04c22d79fdd02246fa115a78daf38a741d8db06df1753c1d",
            "darwin-arm64": "ade8f5e0ebf47e5ea9e2478844f150c68e43def192b6f8be05d0329d25ec0917"}
HERE = Path(__file__).resolve().parent
ICONS = HERE / "icons"
BRAND_MARK = HERE.parent / "media/editorlm.png"
RCEDIT_URL = "https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe"
RCEDIT_SHA256 = "3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a"


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked(file, sha):
    if digest(file) != sha:
        raise ValueError("Artifact checksum mismatch: " + file.name)
    return file


def fetch(cache, url, sha):
    file = cache / url.rsplit("/", 1)[1]
    if not file.exists():
        with tempfile.TemporaryDirectory(dir=cache) as scratch:
            temp = Path(scratch) / file.name
            subprocess.run(["curl", "-fsSL", "--retry", "3", url, "-o", temp], check=True)
            checked(temp, sha).replace(file)
    return checked(file, sha)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def configure_copilot_workbench(source):
    # Only the native container and its merged view share the new tab name.
    ident = re.search(r'([\w$]+)="workbench\.panel\.chat"', source)[1]
    pattern = (rf'(registerViewContainer\(\{{id:{re.escape(ident)},title:)([\w$]+\(\d+,"Chat"\))'
               r'(.{1,600}?singleViewPaneContainerTitle:[\w$]+\.title\.value,name:)\2')
    title = '{value:"Copilot",original:"Copilot"}'
    source, count = re.subn(pattern, lambda m: m[1] + title + m[3] + title, source)
    if count != 1:
        raise ValueError("Review native Copilot tab registration")
    # Only the chat view is conditional. Keep the native container, its
    # layout and policy checks intact. Settings can enable it in this window.
    condition = 'when:D.and(ee.accountPolicyGateActive.negate(),D.or(D.and(D.has("config.chat.disableAIFeatures")'
    source = replace_once(source, condition, condition.replace('when:D.and(',
        'when:D.and(editorlmAssistantViews.selected("github.copilot-chat")?void 0:D.has("editorlm.copilotSelected"),'))
    # Set the distribution default, leaving explicit profile and policy values effective.
    setting = re.search(r'([\w$]+)="chat\.disableAIFeatures"', source)[1]
    source, count = re.subn(rf'(\[{re.escape(setting)}\]:\{{type:"boolean",description:[^,]+\(\d+,null\),default:)!0',
                            r'\g<1>!1', source)
    if count != 1:
        raise ValueError("Review the native chat setting default")
    # Upstream disables the extension on fresh profiles until VS Code's own chat
    # enrollment completes. EditorLM ships it ready for provider-owned sign-in.
    source = replace_once(source, 'this.logService.debug("Disabling builtin chat extension as chat set up is not completed"),this._disableExtension({id:this._chatExtensionId})',
                          'this.logService.debug("EditorLM includes Copilot for provider sign-in")')
    prompt = (HERE / "workbench-copilot-signin.js").read_text(encoding="utf-8")
    availability = (HERE / "workbench-copilot-availability.js").read_text(encoding="utf-8")
    anchor = 'registerActions(e,t,i){class n extends j{static{this.CHAT_SETUP_ACTION_LABEL='
    source = replace_once(source, anchor, anchor.replace('class n', 'this._register(Ke.registerCommand('
                          '"_editorlm.copilotAvailableForSignIn",()=>(' + availability + ')(this)));class n'))
    # Run only on submission, after native policy and local command handling.
    anchor = "t.preserveInput||this._onDidAcceptInput.fire()"
    source = replace_once(source, anchor, "if(await this.editorlmPromptForAccount())return;" + anchor)
    anchor = "async rerunLastRequest(){"
    source = replace_once(source, anchor, "editorlmPromptForAccount(){return (" + prompt + ")(this)}" + anchor)
    anchor = "let e=this.viewModel.sessionResource,t=this.chatService.getSession(e)?.getRequests().at(-1);if(!t)return;"
    return replace_once(source, anchor, anchor + "if(await this.editorlmPromptForAccount())return;")


def register_extension_trust_before_restore(source):
    # The pinned editor starts workspaceContains extensions before its idle
    # Restored contributions. An immediate answer to the native trust prompt
    # must still reach the built-in extension enablement participant. Keep the
    # participant, initial trust calculation and both decision paths intact.
    # The older registration API accepts only Restored and Eventually.
    participant = re.compile(
        r"var ([\w$]+)=class extends [\w$]+\{constructor\([^)]{1,160}\)\{super\(\),"
        r"[\w$]+\.isWorkspaceTrustEnabled\(\)&&[\w$]+\.workspaceTrustInitialized\.then\(\(\)=>\{"
        r"let [\w$]+=new class\{async participate\(([\w$]+)\)\{if\(\2\)await "
        r"[\w$]+\.updateExtensionsEnablementsWhenWorkspaceTrustChanges\(\)"
        r".{0,512}?\.addWorkspaceTrustTransitionParticipant\([\w$]+\)"
    )
    matches = list(participant.finditer(source))
    key = "editorlm.workbench.extensionEnablementTrust"
    if len(matches) != 1 or key in source or "registerWorkbenchContribution2(" not in source:
        raise ValueError("Review extension enablement after workspace trust in this editor")
    symbol = matches[0][1]
    old = f".registerWorkbenchContribution({symbol},3)"
    if source.count(old) != 1:
        raise ValueError("Review workspace trust registration phase in this editor")
    # WorkbenchPhase.BlockRestore (2) runs before editors can show a prompt.
    return source.replace(old, f'.registerWorkbenchContribution2("{key}",{symbol},2)')


def configure_codex_draft_paste(source):
    # Use the same focused webview service as the pinned editor's native Paste.
    # A normal editor paste command could write into a document after focus changes.
    anchor = 'e8e(XW,s=>s.paste());'
    return replace_once(source, anchor, anchor + 'Ke.registerCommand("_editorlm.pasteCodexDraft",e=>{'
                        'const view=e.get(gh).activeWebview;'
                        'if(!view?.isFocused||view.extension?.id.value!=="openai.chatgpt")return false;'
                        'view.paste();return true});')


def brand_workbench_titlebar(source):
    # Both native layouts create the title bar drag region after its left-hand controls.
    anchor = re.compile(r'this\.dragRegion=[\w$]+\(this\.rootContainer,[\w$]+\("div\.titlebar-drag-region"\)\)')
    # Auxiliary editor windows deliberately forbid createElement on their own
    # document; use the main renderer document for the branded titlebar node.
    label = ('(()=>{const label=document.createElement("span");'
             'label.className="editorlm-wordmark";label.textContent="EditorLM";this.leftContent.append(label)})(),')
    source, matches = anchor.subn(lambda match: label + match[0], source)
    if matches != 1:
        raise ValueError("Review upstream native title bar before updating this build")
    return source


def provider_delay():
    helper = (HERE / "provider-startup.cjs").read_text(encoding="utf-8").strip()
    if helper.count("module.exports = function secondaryDelay(") != 1 or not helper.endswith("};"):
        raise ValueError("Review the native provider startup hook")
    return helper.split("module.exports = ", 1)[1][:-1]


def prioritize_returning_agent(source):
    # The original activation path deduplicates explicit requests. A delayed
    # callback must not activate a removed/replaced extension or keep Node alive.
    original = '_activateOneStartupFinished(e,n){'
    hook = ('_activateOneStartupFinished(e,n,editorlmDeferred=false){'
            'if(!editorlmDeferred&&(process.platform==="win32"||process.platform==="darwin")){'
            'const ms=(' + provider_delay() + ')(process.env.EDITORLM_DESKTOP_RESUME_AGENT,e.identifier.value.toLowerCase(),'
            'process.env.EDITORLM_DESKTOP_SELECTED_AGENTS,process.platform);if(ms<0)return;'
            'if(ms){setTimeout(()=>{if(this._myRegistry.getExtensionDescription(e.identifier)===e)'
            'this._activateOneStartupFinished(e,n,true)},ms).unref();return}}')
    return replace_once(source, original, hook)


def defer_new_agents(source):
    # Only packages the authenticated launcher is adding to this live window.
    # Launching either provider can synchronously block the extension host.
    # Leave explicit views, commands and URIs alone.
    pending = 'globalThis.vscode?.process?.env?.EDITORLM_DESKTOP_BACKGROUND_AGENTS?.split(",")'
    added = ('async _activateAddedExtensionIfNeeded(e){let t=null,i=!1,'
             'n=this._activationEventReader.readActivationEvents(e);for(let r of n){')
    # On first trust, newly enabled extensions take this workbench path
    # instead of the extension host's startup pass. Keep explicit triggers.
    source = replace_once(source, added, added + 'if(r==="onStartupFinished"){'
                          'const id=e.identifier.value.toLowerCase();'
                          'if(!editorlmAssistantViews.selected(id)||' + pending + '?.includes(id))continue;}')
    # The session list triggers a second, independent eager activation of Codex.
    # A direct request to open a session still goes through activateChatSessionItemProvider.
    scan = ('this.getAllChatSessionContributions().map(async t=>{e&&!e.includes(t.type)||'
            'await this.doActivateChatSessionItemController(t.type)')
    guard = ('if(t.type==="openai-codex"&&!this._itemControllers.has(t.type)&&' + pending +
             '?.includes("openai.chatgpt"))return;')
    # On return, let the secondary controller's own initialRefresh and
    # onDidChangeItemsProviders populate the list. Bound this to early startup.
    guard += ('if(!this._itemControllers.has(t.type)){'
              'const id=t.type==="openai-codex"?"openai.chatgpt":'
              '(t.type==="copilotcli"||t.type==="copilot-cloud-agent")?"github.copilot-chat":null;'
              'if(id){const env=globalThis.vscode?.process?.env;const ms=(' + provider_delay() + ')'
              '(env?.EDITORLM_DESKTOP_RESUME_AGENT,id,env?.EDITORLM_DESKTOP_SELECTED_AGENTS);'
              'if(ms<0||(ms>0&&performance.now()<15500))return;}}')
    return replace_once(source, scan, scan.replace("=>{", "=>{" + guard))


ASSISTANT_FRAME = "vs/workbench/contrib/webview/browser/pre/index.html"


def frame_script_digest(source):
    """Use the upstream strict, hash-only inline script policy."""
    scripts = re.findall(r'<script async type="module">(.*?)</script>', source, re.DOTALL)
    if len(scripts) != 1:
        raise ValueError("Review native webview bootstrap")
    return "'sha256-" + base64.b64encode(hashlib.sha256(scripts[0].encode()).digest()).decode() + "'"


# Pin the original bytes before normalizing upstream CRLF/LF.
ASSISTANT_FRAMES = {
    "win32-x64": ("e8f4fba4a170dc8c9a459b474fd422a12a525de904593e84c1f86f31302bb021", "assistant-controls.js"),
    "darwin-arm64": ("0aa945c4f62d0099d1c38ffb30a201422eae53ca9f1e922d09c2b05ca73b437c", "assistant-controls-mac.js"),
}


def configure_assistant_frame(original, target="win32-x64"):
    if target not in ASSISTANT_FRAMES or hashlib.sha256(original).hexdigest() != ASSISTANT_FRAMES[target][0]:
        raise ValueError("Review the pinned native webview before updating")
    source = original.decode("utf-8").replace("\r\n", "\n")
    digest = frame_script_digest(source)
    post = "const postSize = () => {"
    anchor = "resizeObserver.observe(docEl);"
    code = (HERE / ASSISTANT_FRAMES[target][1]).read_text(encoding="utf-8")
    if target == "darwin-arm64":
        # Keep the check on the existing private MessagePort. The embedded
        # extension only has the original onmessage / do-update-state bridge.
        marker = "const unloadMonitor = new class {"
        source = replace_once(source, marker, code + "\n" + marker)
        pending = "newFrame.setAttribute('id', 'pending-frame');"
        source = replace_once(source, pending, pending +
            "\nif (editorlmFrame) { editorlmFrame.dispose(); editorlmFrame = undefined;"
            " const prior = getActiveFrame()?.contentDocument?.documentElement;"
            " if (prior) hostMessaging.postMessage('updated-intrinsic-content-size', "
            "{ width: prior.offsetWidth, height: prior.offsetHeight, editorlmInteractive: false }); }")
        source = replace_once(source, post, post +
            "\nif (editorlmProvider && (getActiveFrame() !== newFrame || getPendingFrame())) return;")
        source = replace_once(source, "height: docEl.offsetHeight", "height: docEl.offsetHeight, ...editorlmFrame?.state")
        source = replace_once(source, anchor, anchor +
            "\nif (editorlmProvider) editorlmFrame = editorlmControls(newFrame, contentDocument, contentWindow, postSize);")
    else:
        source = replace_once(source, post, "let editorlmInteractive = false;\n" + post)
        source = replace_once(source, "height: docEl.offsetHeight", "height: docEl.offsetHeight, editorlmInteractive")
        source = replace_once(source, anchor, anchor + "\n" + code)
    return replace_once(source, digest, frame_script_digest(source)).encode("utf-8")


def hold_startup_editor(source):
    # Only affect the native workbench constructor and its maximized state.
    # Leave auxiliary windows, permission dialogs and all later opens alone.
    source = replace_once(source, 'this._win=new Wn.BrowserWindow(it),se("code/didCreateCodeBrowserWindow")',
                          'this._win=new Wn.BrowserWindow(Wn.app.editorlmHoldStartupEditor?.()?{...it,show:!1}:it),'
                          'it.show&&Wn.app.editorlmHoldStartupEditor?.(this._win),se("code/didCreateCodeBrowserWindow")')
    return replace_once(source, 'this._win?.show())}setRepresentedFilename',
                        'Wn.app.editorlmHoldStartupEditor?.(this._win)||this._win?.show())}setRepresentedFilename')


def watch_assistant_view(source, target="win32-x64"):
    helper = (HERE / "assistant-view.cjs").read_text(encoding="utf-8").strip()
    if helper.count("module.exports = function assistantViews(") != 1 or not helper.endswith("};"):
        raise ValueError("Review the native assistant readiness probe")
    for part in ("sideBar", "panel", "auxiliaryBar"):
        slot = "this.state.initialization.views.containerToRestore." + part
        anchor = "await i," + slot + "&&"
        source = replace_once(source, anchor, anchor + "editorlmAssistantViews.restore(" + slot + ")&&")
    anchor = "await this.webviewViewService.resolve(this.id,r,i.token)"
    observer = ('const editorlmResolved=globalThis.vscode?.process?.env?.EDITORLM_DESKTOP_WAIT_CHAT'
                '==="1"?editorlmAssistantViews.watch(this,t,ue):void 0;')
    if source.count("this._webviewEvents.add(ue(i=>{this.intrinsicContentSize.set(i.readObservable(t.intrinsicContentSize)") != 1:
        raise ValueError("Review the webview layout observable")
    source = replace_once(source, anchor, observer + anchor + ';editorlmResolved?.()')
    anchor = 'i.purpose&&(r.purpose=i.purpose),oCe.addSearchParam(r,!0,!0);'
    instance = '(' + helper.split("module.exports = ", 1)[1][:-1] + ')()'
    provider = probe = ""
    if target == "darwin-arm64":
        mac = (HERE / "assistant-view-mac.cjs").read_text(encoding="utf-8").strip()
        if mac.count("module.exports = function macAssistantViews(") != 1 or not mac.endswith("};"):
            raise ValueError("Review native Mac assistant probe")
        instance = '(' + mac.split("module.exports = ", 1)[1][:-1] + ')(' + instance + ')'
        probe = ',editorlmProbe:f.editorlmProbe'

        for marker in ('providedViewType:this.id,title:this.title,options:{purpose:"webviewView"}',
                       'extension:this.extensionId?{id:this.extensionId}:void 0',
                       'this._webview.value=t,this.layoutWebview()', 'extensionId:t?.id.value??"",platform:this.platform',
                       'this.providedViewType=e.providedViewType,this.origin=e.origin??$e(),this._title=e.title,this._extension=e.extension',
                       'get extension(){return this._extension}set extension(e){this._extension=e,this._withWebview(t=>t.extension=e)}',
                       'providedViewType:this.providedViewType,origin:this.origin,title:this._title,options:this._options,'
                       'contentOptions:this._contentOptions,extension:this.extension',
                       'this._webview.value=t,t.state=this._state', 'async _send(e,t,i=[])',
                       'this._send("message",{message:e,transfer:t})'):
            if source.count(marker) != 1:
                raise ValueError("Review native assistant view ownership")
        provider = ',r.editorlmProvider=editorlmAssistantViews.host(this.providedViewType)'
    source = replace_once(source, anchor, anchor +
        'if(globalThis.vscode?.process?.env?.EDITORLM_DESKTOP_WAIT_CHAT==="1"&&'
        'editorlmAssistantViews.host(this.providedViewType))r.editorlmAssistant="1"' + provider + ';')
    source = replace_once(source, 'this.intrinsicContentSize.set({width:f.width,height:f.height},',
                          'this.intrinsicContentSize.set({width:f.width,height:f.height,editorlmInteractive:f.editorlmInteractive===true'
                          + probe + '},')
    return 'const editorlmAssistantViews=' + instance + ';\n' + source


def verify_workbench_hooks(renderer, target="win32-x64"):
    """Require each IPC listener and the early trust participant once in the packaged workbench."""
    script = renderer.read_bytes()
    for marker in (b'r.editorlmProvider=editorlmAssistantViews.host(this.providedViewType)',
                   b'editorlmProbe:f.editorlmProbe', b"wrapper._send('editorlm-check-assistant'"):
        if script.count(marker) != int(target == "darwin-arm64"):
            raise ValueError("Review native assistant view binding")
    if script.count(b'EDITORLM_DESKTOP_BACKGROUND_AGENTS') != 2:
        raise ValueError("Review deferred assistant activation")
    if script.count(b'EDITORLM_DESKTOP_SELECTED_AGENTS') != 2 or script.count(b'editorlmAssistantViews.restore(') != 3:
        raise ValueError("Review automatic assistant view restoration")
    for marker in (b'vscode:editorlmSaveBeforeLock', b'vscode:editorlmSavedBeforeLock',
                   b'!editorlmAssistantViews.selected(id)||', b'editorlmAssistantViews.selected("github.copilot-chat")?void 0:D.has("editorlm.copilotSelected")',
                   b'_editorlm.waitForAssistantView', b'editorlmAssistantViews.watch(this,t,ue)',
                   b'function secondaryDelay(', b'env.EDITORLM_DESKTOP_FIRST_AGENT', b'r.editorlmAssistant="1"', b'editorlmInteractive:f.editorlmInteractive',
                   b'vscode:editorlmRestartForComponents', b'editorlm.workbench.extensionEnablementTrust'):
        if script.count(marker) != 1:
            raise ValueError("Review packaged workbench integration " + marker.decode("ascii"))


CLI_MAIN = "vs/code/node/cliProcessMain.js"
EXTENSION_HOST = "vs/workbench/api/node/extensionHostProcess.js"
COPILOT_APIS = {"authIssuers", "languageModelRateLimit"}


def configure_copilot_apis(app, product, *, verify=False):
    """Allow only the two declared APIs present in both halves of this editor."""
    manifest = json.loads((app / "extensions/copilot/package.json").read_bytes())
    allowed = product["extensionEnabledApiProposals"]["GitHub.copilot-chat"]
    requested = set(manifest["enabledApiProposals"])
    if not COPILOT_APIS <= requested or requested.difference(allowed) != (set() if verify else COPILOT_APIS):
        raise ValueError("Review the Copilot API list against this editor version")
    for name in ("vs/workbench/workbench.desktop.main.js", "vs/workbench/api/node/extensionHostProcess.js"):
        source = (app / "out" / name).read_text(encoding="utf-8")
        if not all((api + ':{proposal:') in source for api in COPILOT_APIS):
            raise ValueError("Missing Copilot API in " + name)
    if not verify:
        allowed.extend(sorted(COPILOT_APIS))


def parallel_extractor():
    helper = (HERE / "parallel-extract.cjs").read_text(encoding="utf-8").strip()
    if helper.count("module.exports = function extractVerifiedCodex(") != 1 or not helper.endswith("};"):
        raise ValueError("Review the bounded extension extraction helper")
    return helper.split("module.exports = ", 1)[1][:-1]


def configure_cli_progress(source):
    # Count only successful file closes, not queued writes, VSIX metadata or
    # directories. The second number counts all processed ZIP entries so the
    # progress bar can include skipped metadata. Never emit paths or filenames.
    # These are internal functions of the pinned editor. Refuse to patch a
    # changed archive reader or file operation without another package review.
    for marker in ('function ty(i,t){return new Promise', 'function Ab(i){let t=i.externalFileAttributes',
                   'function Mb(i,t,e,n,r,o){let s=st(t),a=$(n,s);if(!a.startsWith(n))',
                   'tp.mkdir(y,{recursive:!0})'):
        if marker not in source:
            raise ValueError("Review the VSCodium ZIP implementation")
    # A hard exit skips the CLI's normal catch/delete path. Only our
    # authenticated launcher supplies a fresh ticket for a managed VSIX.
    # The upstream rename stays inside the original extensions directory.
    location = 'this.extensionsScannerService.userExtensionsLocation.fsPath,'
    source = replace_once(source, location + '`.${qe()}`',
                          location + 'process.env.EDITORLM_INSTALL_PROGRESS==="1"&&'
                          '/^[a-f0-9]{24}$/.test(process.env.EDITORLM_INSTALL_TICKET||"")?'
                          '`.elm-${process.env.EDITORLM_INSTALL_TICKET}-${process.pid}`:`.${qe()}`')
    source = replace_once(source, 'function Db(i,t,e,n){let r=Zt(',
                          'function Db(i,t,e,n){let elmFiles=0,elmProgress=process.env.EDITORLM_INSTALL_PROGRESS==="1";'
                          'const report=(f,p,z)=>process.stdout.write("EDITORLM_EXTRACT "+f+" "+p+" "+z+"\\n");'
                          'if(elmProgress&&process.platform==="win32"&&process.env.EDITORLM_VERIFIED_CODEX==="1"'
                          '&&i.entryCount>1000)return (' + parallel_extractor() + ')'
                          '(i,t,e,n,{open:ty,write:Mb,mode:Ab,progress:report,'
                          'mkdir:(d,s)=>tp.mkdir($(d,s),{recursive:true})});let r=Zt(')
    source = replace_once(source, 'Mb(v,m,h,t,e,y).then(()=>d(y))',
                          'Mb(v,m,h,t,e,y).then(()=>{if(elmProgress&&!y.isCancellationRequested)elmFiles++;d(y)})')
    return replace_once(source, 'let c=new Na,d=p=>{p.isCancellationRequested||(o++,i.readEntry())}',
                        'let c=new Na,d=p=>{if(p.isCancellationRequested)return;o++;'
                        'if(elmProgress&&(o===i.entryCount||o%128===0||elmFiles===1))'
                        'report(elmFiles,o,i.entryCount);i.readEntry()}')


# Each entry point can populate the shared system-extension caches. All must
# see exactly the same catalog before the editor or an assistant is activated.
WINDOWS_SCANNERS = (
    "mainImpl.js", "vs/code/electron-utility/sharedProcess/sharedProcessMain.js",
    "vs/workbench/workbench.desktop.main.js", "vs/sessions/sessions.desktop.main.js",
    "vs/code/node/cliProcessMain.js",
)


def configure_builtin_scan(source):
    """Use the editor's own default extension URI for the unmodified packages."""
    code = (HERE / "builtin-catalog.js").read_text(encoding="utf8").strip()
    getter = re.findall(
        r'get builtinExtensionsPath\(\)\{let [\w$]+=this\.args\["builtin-extensions-dir"\];'
        r'return [\w$]+\?[\w$]+\([\w$]+\):([\w$]+\([\w$]+\([\w$]+\.asFileUri\(""\)\.fsPath,"\.\.","extensions"\)\))\}',
        source)
    uri = re.findall(r'super\(([\w$]+)\.file\([\w$]+\.builtinExtensionsPath\),[\w$]+\.file\([\w$]+\.extensionsPath\)', source)
    method = re.compile(
        r'(async scanExtensionsFromLocation\(([\w$]+)\)\{let [\w$]+=await )this\.fileService\.resolve\(\2\.location\);')
    if len(getter) != 1 or len(uri) != 1 or "editorlmBuiltinCatalog" in source:
        raise ValueError("Review the native system extensions directory")
    installed = f"{uri[0]}.file({getter[0]})"
    source, matched = method.subn(lambda m: m[1] + "(" + code + ")(" + m[2] +
                                  ",p=>this.fileService.resolve(p),()=>" + installed + ");", source)
    if matched != 1:
        raise ValueError("Review the native system extension scanner")
    return source


def patch_windows_scanners(app, product):
    for name in WINDOWS_SCANNERS:
        target = app / "out" / name
        data = configure_builtin_scan(target.read_text(encoding="utf8")).encode("utf8")
        target.write_bytes(data)
        if name in product["checksums"]:
            product["checksums"][name] = base64.b64encode(hashlib.sha256(data).digest()).decode("ascii").rstrip("=")


def verify_assistant_assets(main, frame, target):
    if main.read_bytes().count(b"Wn.app.editorlmHoldStartupEditor?.(") != 3:
        raise ValueError("Review the native editor presentation hook")
    content = frame.read_text(encoding="utf-8")
    if (content.count(frame_script_digest(content)) != 1 or
            content.count((HERE / ASSISTANT_FRAMES[target][1]).read_text(encoding="utf-8")) != 1):
        raise ValueError("Review packaged assistant readiness and webview script policy")


def verify_editor_adaptations(payload, target):
    """Read back the staged editor. Do not infer the installed state from patch inputs."""
    if target == "darwin-arm64":
        contents = payload / "EditorLM.app/Contents"
        app = contents / "Resources/app"
        info = plistlib.loads((contents / "Info.plist").read_bytes())
        # Helper applications depend on the original internal name.
        expected = {"CFBundleName": "VSCodium", "CFBundleDisplayName": "EditorLM",
                    "CFBundleIdentifier": "com.editorlm.desktop", "CFBundleIconFile": "EditorLM.icns"}
        if (any(info.get(k) != v for k, v in expected.items()) or "CFBundleIconName" in info or
                not any("editorlm" in entry.get("CFBundleURLSchemes", []) for entry in info.get("CFBundleURLTypes", [])) or
                (contents / "Resources/EditorLM.icns").read_bytes() != (ICONS / "editorlm.icns").read_bytes()):
            raise ValueError("Review macOS bundle identity, icon and editorlm callback")
    elif target == "win32-x64":
        app = payload / "resources/app"
        visual = ElementTree.fromstring((payload / "EditorLM.VisualElementsManifest.xml").read_bytes()).find("VisualElements")
        if visual is None or visual.get("ShortDisplayName") != "EditorLM":
            raise ValueError("Review Windows Start menu branding")
        for size in ("70x70", "150x150"):
            icon = f"code_{size}.png"
            expected = BRAND_MARK if size == "150x150" else ICONS / icon
            if (visual.get(f"Square{size}Logo", "").replace("\\", "/") != f"resources/app/resources/win32/{icon}" or
                    (app / "resources/win32" / icon).read_bytes() != expected.read_bytes()):
                raise ValueError("Review Windows Start menu tile " + size)
        if (app / "resources/win32/code.ico").read_bytes() != (ICONS / "editorlm.ico").read_bytes():
            raise ValueError("Review Windows application icon")
    else:
        raise ValueError("Unknown editor target")

    product = json.loads((app / "product.json").read_bytes())
    meta = json.loads((app / "package.json").read_bytes())
    identity = {"nameShort": "EditorLM", "nameLong": "EditorLM", "applicationName": "editorlm",
                "dataFolderName": ".editorlm-desktop", "sharedDataFolderName": ".editorlm-desktop-shared",
                "win32MutexName": "editorlm-desktop", "win32AppUserModelId": "EditorLM.Desktop",
                "urlProtocol": "editorlm", "darwinBundleIdentifier": "com.editorlm.desktop"}
    if (any(product.get(k) != v for k, v in identity.items()) or "updateUrl" in product or
            meta.get("productName") != "EditorLM" or meta.get("name") != "editorlm-desktop" or
            "workspaceTrust" not in product.get("extensionEnabledApiProposals", {}).get("editorlm.editorlm", [])):
        raise ValueError("Review EditorLM identity, profile, trust and updater")
    css = (app / "out/vs/workbench/workbench.desktop.main.css").read_bytes().replace(b"\r\n", b"\n")
    branding = (HERE / "access/workbench-branding.css").read_bytes().replace(b"\r\n", b"\n")
    if (b".editorlm-wordmark" not in branding or css.count(branding) != 1 or
            (app / "out/media/editorlm.png").read_bytes() != BRAND_MARK.read_bytes()):
        raise ValueError("Review workbench title bar assets")
    renderer = app / "out/vs/workbench/workbench.desktop.main.js"
    verify_workbench_hooks(renderer, target)
    host = app / "out" / EXTENSION_HOST
    startup_host = host.read_bytes()
    if (startup_host.count(provider_delay().encode("utf-8")) != 1 or
            startup_host.count(b'!editorlmDeferred&&(process.platform==="win32"||process.platform==="darwin")') != 1 or
            startup_host.count(b'process.env.EDITORLM_DESKTOP_SELECTED_AGENTS,process.platform);if(ms<0)return;') != 1):
        raise ValueError("Review packaged provider activation")
    frame = app / "out" / ASSISTANT_FRAME
    verify_assistant_assets(app / "out/mainImpl.js", frame, target)
    verified = [renderer, app / "out" / CLI_MAIN, host, frame]
    if target == "win32-x64":
        for name in WINDOWS_SCANNERS:
            file = app / "out" / name
            if file.read_bytes().count((HERE / "builtin-catalog.js").read_bytes().strip().replace(b"\r\n", b"\n")) != 1:
                raise ValueError("Review the packaged component scanner: " + name)
            if name in product["checksums"] and file not in verified:
                verified.append(file)
    for file in verified:
        relative = file.relative_to(app / "out").as_posix()
        checksum = base64.b64encode(hashlib.sha256(file.read_bytes()).digest()).decode("ascii").rstrip("=")
        if product["checksums"].get(relative) != checksum:
            raise ValueError("Review staged editor checksum " + relative)
    for asset in ("agents.json", "codex-audio.json", "codex-engine.cjs", "prepare-agents.cjs", "agent-selection.cjs",
                  "gate.cjs", "session-broker.cjs", "entry-locale.cjs", "languages.js", "package.json",
                  "account.html", "account.js", "account.css", "account-text.js", "preload.cjs",
                  "update.html", "update.js", "update.css", "update-text.js", "update-preload.cjs",
                  "diagnostics.cjs", "diagnostic-text.cjs", "save-before-lock.cjs", "workbench-save.js",
                  "updates.cjs", "update-progress.cjs", "builtin-cache.cjs", "startup-timing.cjs"):
        if (app / "out/editorlm-access" / asset).read_bytes() != (HERE / "access" / asset).read_bytes():
            raise ValueError("Review the staged launcher files: " + asset)
    verify_copilot(app / "extensions/copilot", target)
    configure_copilot_apis(app, product, verify=True)
    cli = (app / "out" / CLI_MAIN).read_bytes()
    if (cli.count(b'EDITORLM_EXTRACT ') != 1 or cli.count(b'EDITORLM_INSTALL_PROGRESS') != 2 or
            cli.count(b'.elm-${process.env.EDITORLM_INSTALL_TICKET}-${process.pid}') != 1 or
            cli.count(parallel_extractor().encode("utf-8")) != 1 or b'elmFiles++' not in cli):
        raise ValueError("Review extension installation progress")


def finish_access_gate(access, config, *, native_test):
    from vsix_input import NATIVE_TEST_FILES

    # The checked-in gate must be clean before any optional native test hook.
    source = (access / "gate.cjs").read_text(encoding="utf-8")
    if (any(p.name.casefold() in NATIVE_TEST_FILES for p in access.rglob("*"))
            or any(re.search(r"(?<![\w.-])" + re.escape(name) + r"(?![\w.-])", source, re.I)
                   for name in NATIVE_TEST_FILES)):
        raise ValueError("Desktop access tree contains test-only assets")
    if native_test:
        # Real-window regression probe after the workbench installs its file protocol
        # guard. Production bundles contain neither the test hook nor the probe.
        shutil.copyfile(HERE / "test/native-update-probe.cjs", access / "native-update-probe.cjs")
        with (access / "gate.cjs").open("a", encoding="utf-8") as stream:
            # LaunchServices, the Windows runner and the test supervisor can
            # use different temp roots. Bind evidence to this build only.
            stream.write('\nrequire("./native-update-probe.cjs").install(' +
                         json.dumps(str(config.resolve().parent)) + ');\n')


def build(destination, archive, config, native_test=False):
    target = {"Windows": "win32-x64", "Darwin": "darwin-arm64"}[platform.system()]
    if platform.machine().lower() not in ({"amd64", "x86_64"} if target == "win32-x64" else {"arm64"}):
        raise ValueError("Unsupported processor")
    cfg = json.loads(config.read_text(encoding="utf-8"))
    origin = urlsplit(cfg["origin"])
    if set(cfg) != {"origin", "publicKey"} or not cfg["publicKey"].startswith("-----BEGIN PUBLIC KEY-----"):
        raise ValueError("Expected public desktop deployment configuration")
    if not (cfg["origin"] == "https://editorlm.com" or re.fullmatch(r"https://[a-z0-9-]+\.editorlm\.com", cfg["origin"]) or
            native_test and re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", cfg["origin"])):
        raise ValueError("Invalid account service origin")
    destination.mkdir(parents=True, exist_ok=False)
    if not archive.is_file():
        name = f"VSCodium-{target}-{VERSION}.zip"
        subprocess.run(["curl", "-fsSL", "--retry", "3", f"https://github.com/VSCodium/vscodium/releases/download/{VERSION}/{name}", "-o", str(archive)], check=True)
    with archive.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != ARCHIVES[target]:
            raise ValueError("Unexpected editor archive")
    mac = target.startswith("darwin")
    if mac:
        subprocess.run(["ditto", "-x", "-k", archive, destination], check=True)
        bundle = destination / "EditorLM.app"
        (destination / "VSCodium.app").rename(bundle)
        app = bundle / "Contents/Resources/app"
        info = bundle / "Contents/Info.plist"
        plist = plistlib.loads(info.read_bytes())
        # Electron resolves its signed helper applications using CFBundleName.
        # Keep the matching internal name; Finder displays the product name.
        shutil.copyfile(ICONS / "editorlm.icns", bundle / "Contents/Resources/EditorLM.icns")
        plist.pop("CFBundleIconName", None)
        plist.update(CFBundleIdentifier="com.editorlm.desktop", CFBundleDisplayName="EditorLM", CFBundleIconFile="EditorLM.icns",
                     CFBundleURLTypes=[{"CFBundleTypeRole": "Editor", "CFBundleURLName": "com.editorlm.desktop", "CFBundleURLSchemes": ["editorlm"]}])
        info.write_bytes(plistlib.dumps(plist))
    else:
        subprocess.run(["tar", "-xf", archive, "-C", destination], check=True)
        app = destination / "resources/app"
        executable = (destination / "VSCodium.exe").rename(destination / "EditorLM.exe")
        icon = ICONS / "editorlm.ico"
        editor = fetch(archive.parent, RCEDIT_URL, RCEDIT_SHA256)
        # Windows names the taskbar button and jump list after the executable's
        # FileDescription when no Start-menu shortcut claims the window.
        names = {"FileDescription": "EditorLM", "ProductName": "EditorLM", "CompanyName": "EditorLM",
                 "InternalName": "EditorLM", "OriginalFilename": "EditorLM.exe"}
        strings = [item for key, value in names.items() for item in ("--set-version-string", key, value)]
        subprocess.run([editor, executable, "--set-icon", icon, *strings], check=True)
        described = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                                    "$v=(Get-Item -LiteralPath $env:ELM_EXE).VersionInfo; $v.FileDescription + '|' + $v.ProductName + '|' + $v.CompanyName + '|' + $v.InternalName + '|' + $v.OriginalFilename"],
                                   env={**os.environ, "ELM_EXE": str(executable)},
                                   capture_output=True, text=True, check=True).stdout.strip()
        if described != "|".join(names.values()):
            raise ValueError("Executable still describes itself as: " + described)
        shell_icons = app / "resources/win32"
        shutil.copyfile(icon, shell_icons / "code.ico")
        shutil.copyfile(ICONS / "code_70x70.png", shell_icons / "code_70x70.png")
        shutil.copyfile(BRAND_MARK, shell_icons / "code_150x150.png")
        manifest = (destination / "VSCodium.VisualElementsManifest.xml").rename(destination / "EditorLM.VisualElementsManifest.xml")
        manifest.write_text(manifest.read_text(encoding="utf-8").replace('ShortDisplayName="VSCodium"', 'ShortDisplayName="EditorLM"'), encoding="utf-8")
    product_file = app / "product.json"
    product = json.loads(product_file.read_text(encoding="utf-8"))
    product.update(nameShort="EditorLM", nameLong="EditorLM", applicationName="editorlm", dataFolderName=".editorlm-desktop",
                   sharedDataFolderName=".editorlm-desktop-shared", win32MutexName="editorlm-desktop", win32AppUserModelId="EditorLM.Desktop",
                   urlProtocol="editorlm", darwinBundleIdentifier="com.editorlm.desktop")
    product.pop("updateUrl", None)
    product.setdefault("extensionEnabledApiProposals", {})["editorlm.editorlm"] = ["workspaceTrust"]
    package = app / "package.json"
    meta = json.loads(package.read_text(encoding="utf-8"))
    meta.update(name="editorlm-desktop", productName="EditorLM")
    write_json(package, meta)
    # The narrow upstream onReady hook is after Electron initialization and before
    # opening a workbench, starting extension hosts or restoring a project.
    main = app / "out/mainImpl.js"
    code = main.read_text(encoding="utf-8")
    anchor = r'(async function [\w$]+\(\)\{[\w$]+\("code/mainAppReady"\);)'
    code, matches = re.subn(anchor, r'\1await (await import("./editorlm-access/gate.cjs")).default.unlock();', code)
    if matches != 1:
        raise ValueError("Review upstream startup before updating this build")
    code = hold_startup_editor(code)
    main.write_text(code, encoding="utf-8")
    renderer = app / "out/vs/workbench/workbench.desktop.main.js"
    source = renderer.read_text(encoding="utf-8")
    run_action = re.compile(r'([\w$]+)\.on\("vscode:runAction",')
    hook = (HERE / "access/workbench-save.js").read_text(encoding="utf-8")
    source, matches = run_action.subn(lambda m: hook.replace("EDITORLM_NATIVE_IPC", m[1]) + m[0], source)
    if matches != 1:
        raise ValueError("Review native workbench saving before updating this build")
    source = watch_assistant_view(register_extension_trust_before_restore(source), target)
    source = configure_codex_draft_paste(source)
    renderer.write_bytes(defer_new_agents(configure_copilot_workbench(brand_workbench_titlebar(source))).encode("utf-8"))
    verify_workbench_hooks(renderer, target)
    css = renderer.with_suffix(".css")
    with css.open("ab") as stream:
        stream.write(b"\n" + (HERE / "access/workbench-branding.css").read_bytes())
    shutil.copyfile(BRAND_MARK, app / "out/media/editorlm.png")
    cli = app / "out" / CLI_MAIN
    cli.write_bytes(configure_cli_progress(cli.read_text(encoding="utf-8")).encode("utf-8"))
    host = app / "out" / EXTENSION_HOST
    host.write_bytes(prioritize_returning_agent(host.read_text(encoding="utf-8")).encode("utf-8"))
    frame = app / "out" / ASSISTANT_FRAME
    frame.write_bytes(configure_assistant_frame(frame.read_bytes(), target))
    assets = [renderer, css, cli, host, frame]
    for asset in assets:
        key = asset.relative_to(app / "out").as_posix()
        if key not in product["checksums"] and key not in {CLI_MAIN, ASSISTANT_FRAME}:
            raise ValueError("Review upstream workbench integrity metadata: " + key)
        checksum = hashlib.sha256(asset.read_bytes()).digest()
        product["checksums"][key] = base64.b64encode(checksum).decode("ascii").rstrip("=")
    if target == "win32-x64":
        patch_windows_scanners(app, product)
    access = app / "out/editorlm-access"
    shutil.copytree(HERE / "access", access)
    build_copilot(app / "extensions/copilot", target)
    configure_copilot_apis(app, product)
    write_json(product_file, product)
    write_json(access / "bundled-copilot.json", {"version": COPILOT_VERSION})
    shutil.copyfile(BRAND_MARK, access / "account-mark.png")
    write_json(access / "deployment.json", cfg)
    verify_editor_adaptations(destination, target)
    finish_access_gate(access, config, native_test=native_test)
    if mac and native_test:
        # Only disposable CI bundles use ad-hoc signing. Production uses Developer ID.
        subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle], check=True)
        subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    parser.add_argument("archive", type=Path)
    parser.add_argument("config", type=Path)
    parser.add_argument("--native-test", action="store_true")
    args = parser.parse_args()
    build(args.destination, args.archive, args.config, args.native_test)
