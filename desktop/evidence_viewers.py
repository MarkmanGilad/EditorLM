"""Keep the desktop viewer adaptations scoped to the pinned packaged inputs."""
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


def adapt_desktop_links(folder, name):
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
        for entry, variable in (("dist/extension.js", b"scheme"), ("media/editor.bundle.js", b"scheme2")):
            file = folder / entry
            check = variable + b' === "vscode-insiders"'
            data = replace_one(file.read_bytes(), check, check + b' || ' + variable + b' === "editorlm"')
            data = replace_one(data, b'target.pathname === "/open-pdf"',
                               b'["/open-pdf", "/open-media"].includes(target.pathname)')
            if entry.startswith("dist/"):
                data = replace_one(data, b'/^vscode(?:-insiders)?:/i.test(raw)', b'/^(?:editorlm|vscode(?:-insiders)?):/i.test(raw)')
            else:
                data = replace_one(data, b'protocols: ["vscode", "vscode-insiders", "file"]',
                                   b'protocols: ["editorlm", "vscode", "vscode-insiders", "file"]')
            file.write_bytes(data)
    elif name == "office-open-xml-viewer":
        adapt_word_story_spacing(folder)
        file = folder / "dist/extension.js"
        data = replace_one(file.read_bytes(), b'o==="vscode-insiders"', b'o==="vscode-insiders"||o==="editorlm"')
        old = (b'if(/^vscode(?:-insiders)?:/i.test(o)){let a=new URL(o),p=a.searchParams.get("path"),'
               b'w=Number(a.searchParams.get("page"));if(!p||!Number.isSafeInteger(w)||w<1)throw new Error("Invalid PDF page link.");'
               b'await l.commands.executeCommand("editorlm.openPdfAtPage",p,w);return}')
        data = replace_one(data, old, b'if(/^(?:editorlm|vscode(?:-insiders)?):/i.test(o)){await l.commands.executeCommand("editorlm.openPdfEvidenceLink",o);return}')
        file.write_bytes(data)
