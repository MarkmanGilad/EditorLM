#!/usr/bin/python3
"""Initialize only missing profile files; preserve account sessions and preferences."""
import json
import os
from pathlib import Path
import pwd
import sys

user = pwd.getpwnam('editorlm')
home = Path(user.pw_dir)
assert home == Path('/srv/editorlm/user') and user.pw_uid != 0

# A signed release replaces root-owned application files after the ordinary
# boot profile has run. Keep this runtime-only repair separate from the
# retained personal profile.
rtl = Path('/opt/editorlm/code-server/lib/vscode/out/vs/code/browser/workbench/vscode-copilot-rtl/copilot-rtl-config.json')
if sys.argv[1:] == ['--runtime-only']:
    assert rtl.is_file() and not rtl.is_symlink()
    rtl.chmod(0o644)
    os.chown(rtl, user.pw_uid, user.pw_gid)
    print('Runtime editor configuration ready; personal profile preserved.')
    raise SystemExit(0)
assert not sys.argv[1:], 'Unknown profile mode'

def directory(path):
    path.mkdir(parents=True, exist_ok=True)
    os.chown(path, user.pw_uid, user.pw_gid)
    return path

def missing(path, content):
    directory(path.parent)
    if not path.exists():
        with path.open('x') as output:
            output.write(content)
        path.chmod(0o600)
        os.chown(path, user.pw_uid, user.pw_gid)

for relative in ['Documents', '.config', '.local', '.local/share', '.local/share/EditorLM',
                 '.local/share/code-server', '.local/share/code-server/User']:
    directory(home / relative)
runtime = home / '.local/share/EditorLM/runtime'
if not runtime.exists():
    runtime.symlink_to('/opt/editorlm/runtime', target_is_directory=True)
extensions = directory(home / '.local/share/code-server/extensions')
entries = []
# Fail before opening an incomplete image; user setup never downloads agents.
agent_ids = set()
for root in [Path('/opt/editorlm/extensions'), Path('/opt/editorlm/code-server/lib/vscode/extensions')]:
    for manifest in root.glob('*/package.json'):
        item = json.loads(manifest.read_text())
        agent_ids.add((item.get('publisher', '') + '.' + item.get('name', '')).lower())
assert {'openai.chatgpt', 'anthropic.claude-code', 'github.copilot-chat'} <= agent_ids, 'Cloud image is missing a preinstalled agent'
for item in json.loads(Path('/opt/editorlm/extensions-manifest.json').read_text()):
    target = extensions / item['directory']
    if not target.exists():
        target.symlink_to(Path('/opt/editorlm/extensions') / item['directory'], target_is_directory=True)
    entries.append({'identifier': {'id': item['id']}, 'version': item['version'],
                    'location': {'$mid': 1, 'scheme': 'file', 'path': str(target)},
                    'relativeLocation': item['directory'], 'metadata': {'isApplicationScoped': True, 'pinned': True}})
missing(extensions / 'extensions.json', json.dumps(entries))
missing(home / '.config/code-server/config.yaml', 'bind-addr: 127.0.0.1:8080\nauth: none\ncert: false\n')
missing(home / '.local/share/code-server/User/settings.json', json.dumps({
    'telemetry.telemetryLevel': 'off', 'update.mode': 'none',
    'workbench.startupEditor': 'none',
    'workbench.editorAssociations': {
        '*.md': 'vscode.markdown.preview.editor',
        '*.markdown': 'vscode.markdown.preview.editor',
    },
}, indent=2))
# Only the maintained RTL configuration is writable; code assets stay root-owned.
rtl.chmod(0o644)
os.chown(rtl, user.pw_uid, user.pw_gid)
print('Isolated editor profile initialized; existing profile files preserved.')
