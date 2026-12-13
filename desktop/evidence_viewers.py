"""Keep the desktop viewer adaptations scoped to the pinned packaged inputs."""
# Upgrade inventory and acceptance checks: Docs/Implementation_Plans/Desktop_Package_Upgrade_Checks_HE.md
from pathlib import Path


def adapt_word_story_spacing(folder):
    predicate = Path(__file__).with_name("docx-story-spacing.js").read_bytes().strip()
    # Cover the main-thread viewer and the renderer's separate worker bundle.
    for relative, condition, arguments in (
        ("dist/webview.js", b"if((b||k||P)&&CP(u.flowBounds,m.flowBounds))", b"(x,u,m)"),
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
        data = replace_one(data, b'S.add(i),o.onDidDispose(()=>{S.delete(i)',
                           b'const disk=' + helper + b'.watchLocalFile(t.uri,()=>fe(i),undefined,()=>'
                           b'require("vscode").window.showWarningMessage("The Office preview still shows the previous save. '
                           b'The new file is incomplete or busy. EditorLM will keep checking."));'
                           b'S.add(i),o.onDidDispose(()=>{disk.dispose(),S.delete(i)')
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


def adapt_desktop_links(folder, name):
    adapt_preview_refresh(folder, name)
    if name == "markdown-language-features":
        file = folder / "dist/extension.js"
        data = file.read_bytes()
        # Route through the preview's existing relative-link message to the host.
        marker = b"./?editorlm-evidence="
        citation = rb'/^(?:editorlm|vscode(?:-insiders)?):\/\/editorlm\.editorlm\/open-(?:pdf|media)\?/'
        data = replace_one(data, b't.normalizeLink=r=>{try{',
                           b't.normalizeLink=r=>{if(' + citation + b'.test(r))return n(r);try{')
        data = replace_one(data, b'c.attrSet("data-href",u)', b'c.attrSet("data-href",' + citation +
                           b'.test(u)?"' + marker + b'"+encodeURIComponent(u):u)')
        data = replace_one(data, b'async#x(t){if(Xe.workspace', b'async#x(t){if(t.startsWith("' + marker +
                           b'"))return Xe.commands.executeCommand("editorlm.openPdfEvidenceLink",decodeURIComponent(t.slice(' +
                           str(len(marker)).encode() + b')));if(Xe.workspace')
        file.write_bytes(data)
    elif name == "rtf-markdown-editor":
        # 3.3.11 contains the reviewed allowlist and desktop routes in the maintained
        # sources. Check both halves instead of patching minifier variable names.
        for entry in ("dist/extension.js", "media/editor.bundle.js"):
            data = (folder / entry).read_bytes()
            requirements = [
                b'target.hostname === "editorlm.editorlm"',
                b'["/open-pdf", "/open-media"].includes(target.pathname)',
                b'=== "editorlm"',
            ]
            if entry.startswith("dist/"):
                requirements += [b'/^(?:editorlm|vscode(?:-insiders)?):/i.test(raw)',
                                 b'"editorlm.openPdfEvidenceLink"', b'"editorlm_attachment"']
            else:
                requirements.append(b'protocols: ["editorlm", "vscode", "vscode-insiders", "file"]')
            if any(needle not in data for needle in requirements):
                raise ValueError(f"Review Markdown desktop link integration in {entry}")
    elif name == "office-open-xml-viewer":
        adapt_word_story_spacing(folder)
        file = folder / "dist/extension.js"
        data = replace_one(file.read_bytes(), b'o==="vscode-insiders"', b'o==="vscode-insiders"||o==="editorlm"')
        old = (b'if(/^vscode(?:-insiders)?:/i.test(o)){let a=new URL(o),p=a.searchParams.get("path"),'
               b'w=Number(a.searchParams.get("page"));if(!p||!Number.isSafeInteger(w)||w<1)throw new Error("Invalid PDF page link.");'
               b'await l.commands.executeCommand("editorlm.openPdfAtPage",p,w);return}')
        data = replace_one(data, old, b'if(/^(?:editorlm|vscode(?:-insiders)?):/i.test(o)){await l.commands.executeCommand("editorlm.openPdfEvidenceLink",o);return}')
        file.write_bytes(data)
