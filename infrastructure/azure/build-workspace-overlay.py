"""Small source/runtime bootstrap overlay for the verified cloud image builder."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description='Build a local workspace overlay; never deploy or replace an archive')
parser.add_argument('--output', required=True, type=Path)
destination = parser.parse_args().output.absolute()
receipt_path = destination.with_suffix('.receipt.json')
if destination.exists() or destination.is_symlink() or receipt_path.exists() or receipt_path.is_symlink():
    raise ValueError('overlay_output_already_exists')
version = json.loads((root / 'package.json').read_text(encoding='utf-8'))['version']
if not isinstance(version, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
    raise ValueError('overlay_version_invalid')
core = 'extensions/editorlm.editorlm-' + version
for name in ['gateway/ocrGatewayClient', 'sources/azureOcrWork', 'sources/sourceProcessingQueue',
             'sources/sourceReadinessFeedback', 'ui/sourceReadinessFeedback']:
    if not (root/'out/src'/(name+'.js')).is_file():
        raise RuntimeError('Compile the current cloud extension before packaging: '+name)
sources = [(root/'out/src', core+'/out/src'), (root/'package.json', core+'/package.json')]
for source, target in [('workspace-home.sh', 'home.sh'), ('workspace-profile.py', 'profile.py'),
                       ('workspace-editor.sh', 'editor.sh'), ('workspace-editor.service', 'editor.service'),
                       ('workspace-agent.service', 'agent.service'), ('cloud-folder-picker.cjs', 'cloud-folder-picker.cjs'),
                       ('cloud-documents-trust.cjs', 'cloud-documents-trust.cjs'),
                       ('cloud-idle-activity.cjs', 'cloud-idle-activity.cjs'),
                       ('install-cloud-idle-browser.cjs', 'install-cloud-idle-browser.cjs'),
                       ('cloud-project-titlebar.cjs', 'cloud-project-titlebar.cjs'),
                       ('cloud-source-hover.cjs', 'cloud-source-hover.cjs'),
                       ('cloud-source-spinner.cjs', 'cloud-source-spinner.cjs'),
                       ('retire-local-ocr.py', 'retire-local-ocr.py'),
                       ('cloud-codex-login.cjs', 'cloud-codex-login.cjs'),
                       ('cloud-claude-login.cjs', 'cloud-claude-login.cjs'),
                       ('cloud-claude-activity.cjs', 'cloud-claude-activity.cjs'),
                       ('cloud-codex-activity.cjs', 'cloud-codex-activity.cjs'),
                       ('cloud-claude-funding.cjs', 'cloud-claude-funding.cjs'),
                       ('cloud-agent-update.cjs', 'cloud-agent-update.cjs'),
                       ('install-cloud-codex-update.py', 'install-cloud-codex-update.py'),
                       ('install-cloud-html-preview.sh', 'install-cloud-html-preview.sh'),
                       ('codex-cloud-release.json', 'codex-cloud-release.json')]:
    sources.append((root/'infrastructure/azure'/source, 'provision/'+target))
sources.append((root/'resources/pdf-viewer/assets/main.mjs', core+'/resources/pdf-viewer/assets/main.mjs'))
sources.append((root/'src/gateway/cloudFundingReader.js', 'provision/cloud-funding-admission.cjs'))
# Retain the approved PDF repair in fresh workspaces, as well as existing ones.
for name in ['cloud_release_contract.py', 'cloud-release-signature.cjs', 'cloud_release_download.py',
             'cloud_release_installer.py', 'cloud_release_activity.py', 'cloud_release_generation.py', 'cloud_release_inspection.py',
             'cloud_release_retention.py', 'cloud_release_references.py', 'cloud_release_cleanup.py',
             'workspace_billing_cleanup.py',
             'workspace_billing_install.py', 'workspace_billing_activation_guest.py', 'workspace_billing_editor.py',
             'workspace_billing_funding.py', 'workspace_billing_storage.py', 'workspace_disk_usage.py', 'workspace_filesystem_growth.py',
             'workspace_trial_history.py', 'workspace_trial_history_guest.py', 'workspace_trial_history_service.py',
             'workspace_trial_history_lifecycle.py', 'workspace_rebuild.py', 'workspace_target.py', 'workspace_http.py']:
    sources.append((root/'infrastructure/azure'/name, 'provision/'+name))
# Keep the managed processing runtime together. Selecting only entry points left
# fresh workspaces without Azure OCR and on-demand review helper dependencies.
tool_root = root/'resources/project-shell/tools'
for tool in sorted([*tool_root.glob('*.py'), tool_root/'msg-converter.cjs']):
    sources.append((tool, core+'/resources/project-shell/tools/'+tool.name))
manifest = []
for source, _ in sources:
    if source.is_symlink() or not source.exists():
        raise ValueError('overlay_source_missing_or_linked')
if not any((root / 'out/src').glob('*.js')):
    raise ValueError('overlay_compiled_source_required')
with destination.open('xb') as output, gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as compressed, tarfile.open(fileobj=compressed, mode='w') as archive:
    for source, target in sources:
        files = sorted(source.rglob('*')) if source.is_dir() else [source]
        for path in files:
            # Match the core VSIX boundary: medical capability code is delivered
            # separately and must not return through the cloud overlay.
            if source == root / 'out/src' and path.relative_to(source).parts[0] == 'impairmentSchedule':
                continue
            if path.is_symlink():
                raise ValueError('overlay_source_linked')
            if not path.is_file():
                continue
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
with receipt_path.open('x', encoding='utf-8') as receipt:
    receipt.write(json.dumps(result))
print(json.dumps(result))
