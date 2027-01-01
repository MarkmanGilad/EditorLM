"""Keep the desktop viewer adaptations scoped to the pinned packaged inputs."""
# Upgrade inventory and acceptance checks: Docs/Implementation_Plans/Desktop_Package_Upgrade_Checks_HE.md
from pathlib import Path
import hashlib
import json
import re

OFFICE_SOURCE = Path(__file__).resolve().parents[1] / "vendor/office-viewer-source/packages/vscode-extension/src"


def adapt_word_story_spacing(folder, rebuilt=False):
    predicate = Path(__file__).with_name("docx-story-spacing.js").read_bytes().strip()
    # Cover the main-thread viewer and the renderer's separate worker bundle.
    main = ((b"if((y||M||P)&&CP(u.flowBounds,f.flowBounds))", b"(x,u,f)") if rebuilt else
            (b"if((b||k||P)&&CP(u.flowBounds,m.flowBounds))", b"(x,u,m)"))
    for relative, condition, arguments in (
        ("dist/webview.js", *main),
        ("dist/assets/render-worker-D21h5TGR.js", b"if((s||l||u)&&sN(n.flowBounds,i.flowBounds))", b"(a,n,i)"),
    ):
        file = folder / relative
        data = file.read_bytes()
        if data.count(condition) != 1:
            raise ValueError(f"Review DOCX paragraph spacing for this renderer: {relative}")
        file.write_bytes(data.replace(condition, condition[:-1] + b"&&!" + predicate + arguments + b")"))


def replace_one(data, old, new):
    if data.count(old) != 1:
        raise ValueError("Review desktop viewer link integration for this upstream build")
    return data.replace(old, new, 1)


def adapt_markdown_direction(folder, data):
    # Run after the native source mapper has added dir=auto to row groups.
    # Reuse the parsed tokens; no document rewrite or second Markdown parser.
    # Validate the callback argument and token collection as well as its end.
    # A new minifier could keep the last call intact while renaming the state.
    marker = (b'"source_map_data_attribute",n=>{for(let r of n.tokens)r.map&&r.type!=="inline"&&'
              b'(r.attrSet("data-line",String(r.map[0])),r.attrJoin("class","code-line"),'
              b'r.attrJoin("dir","auto"))')
    data = replace_one(data, marker + b'});', marker +
                       b';require("./editorlm-markdown-direction.cjs")(n.tokens)});')
    source = Path(__file__).with_name("markdown-direction.cjs")
    (folder / "dist/editorlm-markdown-direction.cjs").write_bytes(source.read_bytes())
    return data


def adapt_preview_refresh(folder, name):
    if name not in {"markdown-language-features", "office-open-xml-viewer", "rtf-markdown-editor", "email-reader"}:
        return
    entry = folder / "dist/extension.js"
    data = entry.read_bytes()
    helper = b'require("./editorlm-preview-refresh.cjs")'
    if name == "office-open-xml-viewer":
        if json.loads((folder / "package.json").read_bytes())["version"] in ("0.92.0", "0.92.1", "0.92.2", "0.92.3", "0.92.4"):
            # Source builds carry the shared observer and range read directly.
            webview = (folder / "dist/webview.js").read_bytes()
            shared = Path(__file__).resolve().parents[1] / "resources/preview-refresh.cjs"
            if (data.count(b".watchLocalFile") != 1 or helper not in data or b"bytes=0-" not in webview
                    or (entry.parent / "editorlm-preview-refresh.cjs").read_text() != shared.read_text()):
                raise ValueError("Review Office preview refresh")
            return
        # The maintained build already wires trackPresentation. Its minifier
        # assigns different local names than the original pinned VSIX.
        refresh = re.findall(rb'function ([\w$]+)\(e\)\{e\.selectionSession\+\+,e\.selection\.update\(null\),'
                             rb'e\.selection\.updateView\(null\),e\.panel\.webview\.html=', data)
        if len(refresh) != 1:
            raise ValueError("Review Office refresh function before adapting the viewer")
        built_in = b'"ooxmlViewer.openSlide"' in data
        before = b'k.add(r),o.onDidDispose(()=>{' if built_in else b'S.add(i),o.onDidDispose(()=>{'
        remove = b'k.delete(r)' if built_in else b'S.delete(i)'
        view = b'r' if built_in else b'i'
        track = b''
        if built_in:
            # Break the comma expression before the new const declaration.
            calls = re.findall(rb'\(0,[\w$]+\.trackPresentation\)\(t\.uri,r\),'
                               rb'\(0,[\w$]+\.trackWord\)\(t\.uri,r\),', data)
            if len(calls) != 1:
                raise ValueError("Review built-in Office presentation tracking")
            track = calls[0]
        data = replace_one(data, track + before + remove, (track[:-1] + b';' if track else b'') +
                           b'const disk=' + helper + b'.watchLocalFile(t.uri,()=>' + refresh[0] + b'(' + view + b'),undefined,()=>'
                           b'require("vscode").window.showWarningMessage("The Office preview still shows the previous save. '
                           b'The new file is incomplete or busy. EditorLM will keep checking."));' +
                           before + b'disk.dispose(),' + remove)
        # A full range reads the latest bytes and bypasses the webview's
        # size/mtime-based response cache, even after a timestamp-preserving copy.
        webview = folder / "dist/webview.js"
        webview.write_bytes(replace_one(webview.read_bytes(), b'await fetch(t.url);if(!n.ok)',
                                        b'await fetch(t.url,{headers:{Range:"bytes=0-"}});if(!n.ok)'))
    elif name == "markdown-language-features":
        data = adapt_markdown_direction(folder, data)
        # A native model event can arrive before the final disk write. Route
        # both notifications to the same trailing refresh for local previews.
        data = replace_one(data, b'this.isPreviewOf(l.document.uri)&&this.refresh()',
                           b'this.isPreviewOf(l.document.uri)&&(this.#diskWatcher?this.#diskWatcher.request():this.refresh())')
        data = replace_one(data, b'this.isPreviewOf(l.uri)&&this.refresh()',
                           b'!this.#diskWatcher&&this.isPreviewOf(l.uri)&&this.refresh()')
        marker = b'let l=this._register(Xe.workspace.createFileSystemWatcher(new Xe.RelativePattern(n,"*")))'
        data = replace_one(data, marker, b'if(n.scheme==="file"){this.#diskWatcher=this._register(' + helper +
                           b'.watchLocalFile(n,()=>this.refresh(),()=>this.refresh()))}else{' + marker)
        data = replace_one(data, b'||this.refresh())}))}this._register(this.#o.webview',
                           b'||this.refresh())}))}}this._register(this.#o.webview')
        marker = b'async#C(t){if(clearTimeout(this.#r)'
        data = replace_one(data, marker, b'#diskWatcher;#diskSnapshot;#readSequence=0;async#C(t){'
                           b'const sequence=++this.#readSequence;if(clearTimeout(this.#r)')
        marker = b'n=await Xe.workspace.openTextDocument(this.#i)}catch{this.#t||await this.#I();return}if(this.#t)return;'
        data = replace_one(data, marker, b'n=await Xe.workspace.openTextDocument(this.#i);'
                           b'if(this.#i.scheme==="file"){n=await ' + helper +
                           b'.markdownSnapshot(Xe.workspace,n,this.#diskSnapshot);'
                           b'if(sequence!==this.#readSequence||this.#t)return;this.#diskSnapshot=n}'
                           b'}catch{if(sequence===this.#readSequence&&!this.#t)await this.#I();return}'
                           b'if(this.#t||sequence!==this.#readSequence)return;')
    elif name == "email-reader":
        marker = b'this.states.set(key, state);'
        data = replace_one(data, marker, marker + b'\n      const disk = ' + helper +
                           b'.watchLocalFile(document2.uri, () => {\n'
                           b'        if (state.loading) state.reloadPending = true;\n'
                           b'        else void this.load(state, true);\n      });')
        data = replace_one(data, b'if (this.states.get(key) === state)',
                           b'disk.dispose();\n        state.closed = true;\n        if (this.states.get(key) === state)')
        data = replace_one(data, b'void this.checkForChanges(state);',
                           b'if (document2.uri.scheme !== "file") void this.checkForChanges(state);')
        data = replace_one(data, b'state.loading = false;', b'state.loading = false;\n'
                           b'        if (state.reloadPending && !state.closed) {\n'
                           b'          state.reloadPending = false;\n          yield this.load(state, true);\n        }')
    else:
        # Keep the editor's existing disk-hash and unsaved-edit conflict checks.
        marker = (b'this._watcher = vscode2.workspace.createFileSystemWatcher(this._uri.fsPath);\n'
                  b'    this._watcher.onDidChange(() => {')
        data = replace_one(data, marker, b'this._watcher = ' + helper +
                           b'.watchTextEditor(this._uri, () => this._diskHash, () => {')
    source = Path(__file__).resolve().parents[1] / "resources/preview-refresh.cjs"
    (entry.parent / "editorlm-preview-refresh.cjs").write_bytes(source.read_bytes())
    entry.write_bytes(data)


def adapt_markdown_links(data):
    # Route through the preview's existing relative-link message to the host.
    marker = b"./?editorlm-evidence="
    prefix = rb'/^(?:editorlm|vscode(?:-insiders)?):\/\/editorlm\.editorlm\/open-'
    citation = prefix + rb'(?:pdf|media|slide)\?/'
    data = replace_one(data, b't.normalizeLink=r=>{try{',
                       b't.normalizeLink=r=>{if(' + citation + b'.test(r))return n(r);try{')
    data = replace_one(data, b'c.attrSet("data-href",u)', b'c.attrSet("data-href",' + citation +
                       b'.test(u)?"' + marker + b'"+encodeURIComponent(u):u)')
    # Like rich Markdown, the preview owns slide errors when it invokes the
    # slide command directly. The compatibility command can provide its own
    # feedback in a newer core, so only PDF and media still use that route.
    slide = Path(__file__).with_name("markdown-slide-feedback.js").read_bytes().strip()
    data = replace_one(data, b'async#x(t){if(Xe.workspace',
                       b'async#x(t){const openSlide=' + slide + b';if(t.startsWith("' + marker +
                       b'")){const link=decodeURIComponent(t.slice(' + str(len(marker)).encode() + b'));'
                       b'if(' + prefix + rb'slide\?/' + b'.test(link))'
                       b'return openSlide(Xe,"editorlm.openSlideEvidenceLink",link);'
                       b'return Xe.commands.executeCommand("editorlm.openPdfEvidenceLink",link)}'
                       rb'const pptx=/^([^?#:]+\.pptx)#(slide=.+)$/i.exec(t);'
                       b'if(pptx&&this.resource.scheme==="file")return openSlide(Xe,"editorlm.openSlideAt",'
                       b'Xe.Uri.joinPath(this.resource,"..",decodeURIComponent(pptx[1])),decodeURIComponent(pptx[2]));'
                       b'if(Xe.workspace')
    return data


def adapt_desktop_links(folder, name):
    adapt_preview_refresh(folder, name)
    if name == "markdown-language-features":
        file = folder / "dist/extension.js"
        file.write_bytes(adapt_markdown_links(file.read_bytes()))
    elif name == "rtf-markdown-editor":
        # The pinned 3.3.11 predates slide targets. A future source build already
        # contains the new allowlist and commands. Check both halves either way.
        for entry in ("dist/extension.js", "media/editor.bundle.js"):
            file = folder / entry
            data = file.read_bytes()
            allowed = b'["/open-pdf", "/open-media", "/open-slide"].includes(target.pathname)'
            if allowed not in data:
                data = replace_one(data, b'["/open-pdf", "/open-media"].includes(target.pathname)', allowed)
                if entry.startswith("dist/"):
                    data = replace_one(data, b'await vscode.commands.executeCommand("editorlm.openPdfEvidenceLink", raw);',
                        b'await vscode.commands.executeCommand(new URL(raw).pathname === "/open-slide" ? '
                        b'"editorlm.openSlideEvidenceLink" : "editorlm.openPdfEvidenceLink", raw);')
                    marker = b'const pdfPage = '
                    data = replace_one(data, marker, b'if (extension === ".pptx" && /^slide=/i.test(target.fragment)) {'
                        b'await vscode.commands.executeCommand("editorlm.openSlideAt", fileUri, target.fragment);return;}\n    ' + marker)
                file.write_bytes(data)
            requirements = [
                b'target.hostname === "editorlm.editorlm"',
                allowed,
                b'=== "editorlm"',
            ]
            if entry.startswith("dist/"):
                requirements += [b'/^(?:editorlm|vscode(?:-insiders)?):/i.test(raw)',
                                 b'"editorlm.openPdfEvidenceLink"', b'"editorlm_attachment"',
                                 b'"editorlm.openSlideAt"', b'"editorlm.openSlideEvidenceLink"']
            else:
                requirements.append(b'protocols: ["editorlm", "vscode", "vscode-insiders", "file"]')
            if any(needle not in data for needle in requirements):
                raise ValueError(f"Review Markdown desktop link integration in {entry}")
    elif name == "office-open-xml-viewer":
        file = folder / "dist/extension.js"
        data = file.read_bytes()
        manifest = json.loads((folder / "package.json").read_bytes())
        if manifest["version"] in ("0.92.0", "0.92.1", "0.92.2", "0.92.3", "0.92.4"):
            web = (folder / "dist/webview.js").read_bytes()
            workers = [(folder / "dist" / path.decode()).read_bytes()
                       for path in set(re.findall(rb'assets/render-worker-[\w-]+\.js', web))]
            word, = [worker for worker in workers if b'word/document.xml' in worker and b'flowBounds' in worker]
            predicate = Path(__file__).with_name("docx-story-spacing.js").read_bytes().strip().replace(b"\r\n", b"\n")
            if b'"ooxmlViewer.openSlide"' not in data or any(
                    item.replace(b"\r\n", b"\n").count(predicate) != 1 for item in (web, word)):
                raise ValueError("Review Office spacing or slide navigation")
            if manifest["version"] in ("0.92.1", "0.92.2", "0.92.3", "0.92.4") and not all(
                    marker in web for marker in (b'w:rtl', b'xml:space', b'Invalid DOCX preview XML.')):
                raise ValueError("Review Office Hebrew preview direction")
            if manifest["version"] in ("0.92.2", "0.92.3", "0.92.4") and b'editorlmWordPan' not in web:
                raise ValueError("Review Office narrow viewport")
            if manifest["version"] == "0.92.4" and b'body:has(>.elm-reading-ui' not in web:
                raise ValueError("Review Office tag action row")
        else:
            adapt_word_story_spacing(folder, rebuilt=b'"ooxmlViewer.openSlide"' in data)
        if b'"ooxmlViewer.openSlide"' in data:
            # A rebuilt maintained extension already has both handlers. Never
            # inject a second copy or accept a partial upstream implementation.
            if (manifest.get("version") not in ("0.86.6", "0.92.0", "0.92.1", "0.92.2", "0.92.3", "0.92.4") or b'wordReadingApi' not in data
                    or b'editorlm-reading-tags/v1' not in data
                    or b'elm-reading-chip' not in (folder / "dist/webview.js").read_bytes()):
                raise ValueError("Review built-in Office reading integration")
            if manifest.get("activationEvents", []).count("onCommand:ooxmlViewer.openSlide") != 1:
                raise ValueError("Review Office slide activation")
            for payload, markers in (
                (data, (b'"/open-slide"', b'"editorlm.openSlideAt"', b'"editorlm.openSlideEvidenceLink"',
                         b'"editorlm.openPdfEvidenceLink"', b'"editorlm-slide-result"', b'"editorlm-show-slide"')),
                ((folder / "dist/webview.js").read_bytes(), (b'"editorlm-slides-ready"', b'"editorlm-show-slide"',
                                                           b'"editorlm-slide-result"', b'.scrollToSlide(')),
            ):
                if any(marker not in payload for marker in markers):
                    raise ValueError("Review built-in Office slide integration")
            return
        data = replace_one(data, b'o==="vscode-insiders"', b'o==="vscode-insiders"||o==="editorlm"')
        data = replace_one(data, b'n.pathname==="/open-pdf"', b'["/open-pdf","/open-slide"].includes(n.pathname)')
        old = (b'if(/^vscode(?:-insiders)?:/i.test(o)){let a=new URL(o),p=a.searchParams.get("path"),'
               b'w=Number(a.searchParams.get("page"));if(!p||!Number.isSafeInteger(w)||w<1)throw new Error("Invalid PDF page link.");'
               b'await l.commands.executeCommand("editorlm.openPdfAtPage",p,w);return}')
        data = replace_one(data, old, b'if(/^(?:editorlm|vscode(?:-insiders)?):/i.test(o)){await l.commands.executeCommand('
                           b'new URL(o).pathname==="/open-slide"?"editorlm.openSlideEvidenceLink":"editorlm.openPdfEvidenceLink",o);return}')
        marker = b'if(r===".pdf"&&s)'
        data = replace_one(data, marker, b'if(r===".pptx"&&/^slide=/i.test(n.fragment)){'
                           b'await l.commands.executeCommand("editorlm.openSlideAt",i,n.fragment);return}' + marker)
        data = adapt_office_slides(folder, data)
        data = adapt_office_reading(folder, data)
        file.write_bytes(data)


def adapt_office_slides(folder, data):
    # Ship exactly the same controller and ready/ack protocol as the maintained
    # Office sources. Only the wiring into the two pinned bundles is version-specific.
    helper = b'require("./editorlm-slide-navigation.cjs")'
    (folder / "dist/editorlm-slide-navigation.cjs").write_bytes((OFFICE_SOURCE / "slideNavigation.cjs").read_bytes())
    marker = b'E.commands.registerCommand("ooxmlViewer.find",ue)'
    data = replace_one(data, marker, helper + b'.registerSlideNavigation(E),' + marker)
    marker = b'S.add(i),o.onDidDispose('
    data = replace_one(data, marker, helper + b'.trackPresentation(t.uri,i);' + marker)
    browser = folder / "dist/webview.js"
    script = (OFFICE_SOURCE / "webview/slideNavigation.js").read_bytes()
    function = replace_one(script, b'export function enableSlideNavigation', b'function enableSlideNavigation')
    marker = b'await cO(i,e),Wm(i),Nm(),Ji(i.getSelectionContext()),Zi({format:"pptx",slideIndex:i.topVisibleSlide})'
    bundle = browser.read_bytes()
    if b'scrollToSlide(' not in bundle or b'function Zi(e){_L.postMessage({type:"viewer-location",fileType:Yi,selectionSession:AC' not in bundle:
        raise ValueError("Review PowerPoint viewer API and webview message channel")
    browser.write_bytes(replace_one(bundle, marker, marker + b';(' + function + b')(i,_L,AC)'))
    manifest_file = folder / "package.json"
    manifest = json.loads(manifest_file.read_bytes())
    manifest.setdefault("activationEvents", []).append("onCommand:ooxmlViewer.openSlide")
    manifest_file.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return data


def legacy_word_reader():
    """Keep the byte identity of the desktop's 0.86.6 overlay when the maintained renderer changes."""
    source = (OFFICE_SOURCE / "webview/wordReading.js").read_bytes()
    eol = b"\r\n" if b"\r\n" in source else b"\n"
    # Only the old selection loop differs. It maps a single DOM span per XML run.
    first = source.index(b'      // The renderer can split one source run')
    last = source.index(b'        if (runs.length) result.push', first)
    original = b"""      const nodes = new Map();
      for (const el of surface.querySelectorAll('[data-ooxml-selection-run="docx"]')) {
        nodes.set(Number(el.dataset.runIndex), el);
      }
      for (const [key, { order, text }] of local) {
        const runs = [];
        for (const run of order) {
          const node = nodes.get(run.index);
          if (!node || node.childNodes.length !== 1 || node.firstChild.nodeType !== Node.TEXT_NODE ||
            node.firstChild.data !== run.text || keyFor({ story: node.dataset.sourceStory,
              storyInstance: node.dataset.sourceStoryInstance, path: JSON.parse(node.dataset.sourcePath || 'null') }) !== key) {
            runs.length = 0;
            break;
          }
          runs.push({ start: run.start, end: run.end, node: node.firstChild });
        }
"""
    source = source[:first] + original.replace(b"\n", eol) + source[last:]
    if hashlib.sha256(source.replace(b"\r\n", b"\n")).hexdigest() != (
            "061e43bb1bb80d2ceda10afd772d057e481ccee92709e472a21ca920fe080fa3"):
        raise ValueError("Review the immutable Office 0.86.6 input before releasing a different adapter")
    return source


def adapt_office_reading(folder, data):
    """Carry the versioned Word selection bridge in the staged viewer, never mutate the VSIX."""
    helper = b'require("./editorlm-word-reading.cjs")'
    (folder / "dist/editorlm-word-reading.cjs").write_bytes((OFFICE_SOURCE / "wordReading.cjs").read_bytes())
    data = replace_one(data, b'S.add(i),o.onDidDispose(', helper + b'.trackWord(t.uri,i);S.add(i),o.onDidDispose(')
    data = replace_one(data, b'Te(e,t)}function mt(){}', b'Te(e,t);return ' + helper + b'.wordReadingApi}function mt(){}')

    browser = folder / "dist/webview.js"
    shared = Path(__file__).resolve().parents[1] / "resources/pdf-viewer/assets/readingTags.mjs"
    install = replace_one(shared.read_bytes(), b'export function installReadingTags', b'function installReadingTags')
    adapter = replace_one(legacy_word_reader(),
                          b'export function enableWordReading', b'function enableWordReading')
    script = browser.read_bytes()
    if not all(part in script for part in (b'collectPageRuns', b'data-ooxml-selection-surface', b'getScale()', b'topVisiblePage')):
        raise ValueError("Review Word text-layer API before adapting the Office viewer")
    # DocxDocument.load transfers the buffer. Bind the view to its original bytes first.
    before = b'let i=await rL.load(await vB(e),'
    script = replace_one(script, before, b'const elmDigest=crypto.subtle.digest("SHA-256",e).then(bytes=>'
                         b'Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("")).catch(()=>"");' + before)
    marker = b'Zi({format:"docx",pageIndex:n.topVisiblePage})'
    browser.write_bytes(replace_one(script, marker, marker + b';(' + adapter + b')(n,i,jm,elmDigest,_L,AC,(' + install + b'))'))

    manifest_path = folder / "package.json"
    manifest = json.loads(manifest_path.read_bytes())
    if manifest.get("version") != "0.86.5":
        raise ValueError("Review the Word reading adapter and version before changing Office")
    manifest["version"] = "0.86.6"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return data
