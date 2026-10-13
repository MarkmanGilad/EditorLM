"""Small source/runtime bootstrap overlay for the verified cloud image builder."""
import hashlib
import io
import json
from pathlib import Path
import tarfile

root = Path(__file__).resolve().parents[2]
destination = root / '.test-runtime/cloud-editor-poc-20261007/workspace-overlay.tar.gz'
core = 'extensions/editorlm.editorlm-2.6.48'
sources = [(root/'out/src', core+'/out/src'), (root/'package.json', core+'/package.json')]
for source, target in [('workspace-home.sh', 'home.sh'), ('workspace-profile.py', 'profile.py'),
                       ('workspace-editor.sh', 'editor.sh'), ('workspace-editor.service', 'editor.service'),
                       ('workspace-agent.service', 'agent.service'), ('cloud-folder-picker.cjs', 'cloud-folder-picker.cjs'),
                       ('cloud-documents-trust.cjs', 'cloud-documents-trust.cjs'),
                       ('cloud-project-titlebar.cjs', 'cloud-project-titlebar.cjs'),
                       ('cloud-source-hover.cjs', 'cloud-source-hover.cjs'),
                       ('cloud-source-spinner.cjs', 'cloud-source-spinner.cjs'),
                       ('cloud-codex-login.cjs', 'cloud-codex-login.cjs'),
                       ('cloud-claude-login.cjs', 'cloud-claude-login.cjs'),
                       ('cloud-agent-update.cjs', 'cloud-agent-update.cjs'),
                       ('install-cloud-codex-update.py', 'install-cloud-codex-update.py'),
                       ('install-cloud-html-preview.sh', 'install-cloud-html-preview.sh'),
                       ('codex-cloud-release.json', 'codex-cloud-release.json')]:
    sources.append((root/'infrastructure/azure'/source, 'provision/'+target))
# Retain the approved PDF repair in fresh workspaces, as well as existing ones.
for name in ['pdf_reader.py', 'pdf_source.py', 'pdf_inventory.py', 'extract-source.py', 'ocr-source.py']:
    sources.append((root/'resources/project-shell/tools'/name, core+'/resources/project-shell/tools/'+name))
manifest = []
with tarfile.open(destination, 'w:gz') as archive:
    for source, target in sources:
        files = sorted(source.rglob('*')) if source.is_dir() else [source]
        for path in files:
            if not path.is_file():
                continue
            assert not path.is_symlink()
            name = target+'/'+path.relative_to(source).as_posix() if source.is_dir() else target
            content = path.read_bytes()
            if name.startswith('provision/'):
                content = content.replace(b'\r\n', b'\n')
            entry = tarfile.TarInfo(name)
            entry.size = len(content)
            entry.mode = 0o755 if name.endswith('.sh') else 0o644
            archive.addfile(entry, io.BytesIO(content))
            manifest.append({'path': name, 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content)})
    content = json.dumps(manifest).encode()
    entry = tarfile.TarInfo('overlay-manifest.json')
    entry.size, entry.mode = len(content), 0o644
    archive.addfile(entry, io.BytesIO(content))
result = {'file': destination.name, 'sha256': hashlib.sha256(destination.read_bytes()).hexdigest(),
          'bytes': destination.stat().st_size, 'entries': len(manifest)}
destination.with_suffix('.receipt.json').write_text(json.dumps(result))
print(json.dumps(result))
