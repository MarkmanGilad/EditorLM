"""Adapt the two pinned code-server Markdown Preview builds at provisioning time."""
import hashlib
import json
from pathlib import Path
import os
import tempfile


BUNDLE = 'code-server/lib/vscode/extensions/markdown-language-features/dist/extension.js'
BUILDS = {
    'e36caf4a8210beba3b1455211159719450c913c679ee7db6de16b4ed07e24b4f': ('Xe', '#T'),
    'ea9f7fd853f6e703960fc10c241c5806108e8e2bc7157d21609a3f59f8e6dbbf': ('je', '#C'),
}
MARK = '/*EditorLM:MarkdownPdfPage*/'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def patch(data):
    """Keep native path resolution (including escaping); bypass its generic file opener for page links."""
    for digest, (api, resolver) in BUILDS.items():
        anchor = ('async#x(t){if(' + api + '.workspace.getConfiguration("markdown",this.resource)').encode()
        hook = (MARK + r"""
const page = /^[^?#]+\.pdf#(page=([0-9]+))$/i.exec(t);
if (page && !/^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(t)
    && Number.isSafeInteger(Number(page[2])) && Number(page[2]) > 0) {
    const command = "editorlm.openPreviewPdfPage";
    // An older core may remain installed until its signed update is activated.
    if (API.extensions.getExtension("editorlm.editorlm")?.packageJSON.activationEvents?.includes("onCommand:" + command)) {
        const target = await this.RESOLVER.resolveDocumentLink(t, this.resource);
        if (target?.kind === "file") {
            return API.commands.executeCommand(command, API.Uri.from(target.uri).with({fragment: page[1]}));
        }
    }
}
""".replace('API.', api + '.').replace('this.RESOLVER.', 'this.' + resolver + '.')).encode()
        # A second preparation is a no-op only for exactly our derived bytes.
        original = data.replace(hook, b'', 1)
        if sha(original) == digest and original.count(anchor) == 1:
            return original.replace(anchor, anchor.replace(b'{if(', b'{' + hook + b'if('), 1)
    raise ValueError('Unknown Markdown Preview build; nothing changed')


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
        except BaseException:
            tmp.unlink()
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def install(root):
    bundle, inventory = root / BUNDLE, root / 'asset-manifest.json'
    for path in (bundle, inventory):
        if path.resolve(strict=True) != path or not path.is_file():
            raise ValueError('Unexpected Markdown Preview installation path')
    original = bundle.read_bytes()
    entries = json.loads(inventory.read_bytes())
    rows = [row for row in entries if row['path'] == BUNDLE]
    if len(rows) != 1 or rows[0]['sha256'] != sha(original) or rows[0]['bytes'] != len(original):
        raise ValueError('Markdown Preview inventory mismatch')
    prepared = patch(original)
    if prepared == original:
        return
    rows[0].update(sha256=sha(prepared), bytes=len(prepared))
    atomic(bundle, prepared)
    try:
        atomic(inventory, json.dumps(entries).encode())
    except BaseException:
        atomic(bundle, original)
        raise


if __name__ == '__main__':
    install(Path('/opt/editorlm'))
