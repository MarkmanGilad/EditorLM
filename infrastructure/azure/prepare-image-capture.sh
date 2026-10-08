#!/usr/bin/env bash
# Destructive only to the dedicated disposable image-builder's test state.
set -euo pipefail
umask 077
test "$(hostname)" = editorlm-builder
test -f /opt/editorlm/asset-manifest.json
test ! -e /etc/editorlm/agent.env
systemctl stop editorlm-editor
systemctl disable editorlm-editor editorlm-agent || true
python3 - <<'PY'
from pathlib import Path
import glob, json, shutil
root=Path('/opt/editorlm')
for folder in ('/root/.codex', '/root/.claude', '/root/.azure'):
    assert not Path(folder).exists(), 'Unexpected operator credentials on builder'
# No users ever worked in this builder: only generated runtime probes and the blank profile.
home=Path('/srv/editorlm/user')
assert not list((home/'Documents').iterdir()), 'Unexpected documents on builder'
assert not (home/'.codex').exists() and not (home/'.claude').exists()
shutil.rmtree(home)
for raw in ('/root/.config/code-server', '/root/.local/share/code-server'):
    p=Path(raw)
    if p.exists(): shutil.rmtree(p)
# RunCommand payloads contain expired download URLs. They must not enter the image.
for raw in glob.glob('/var/lib/waagent/run-command/download/*/script.sh'):
    Path(raw).unlink(missing_ok=True)
for raw in glob.glob('/root/editorlm-*.sh'):
    Path(raw).unlink(missing_ok=True)
for raw in ('/root/editorlm-workspace-download-url', '/root/.bash_history', '/home/editorlmadmin/.bash_history'):
    Path(raw).unlink(missing_ok=True)
config=root/'code-server/lib/vscode/out/vs/code/browser/workbench/vscode-copilot-rtl/copilot-rtl-config.json'
config.write_text(json.dumps({'direction':'auto','fontFamily':'Vazirmatn','fontSize':13,'lineHeight':1.6}))
print('Synthetic profile and temporary operator payloads removed.')
PY
chown root:root /opt/editorlm/code-server/lib/vscode/out/vs/code/browser/workbench/vscode-copilot-rtl/copilot-rtl-config.json
cloud-init clean --logs --seed
waagent -deprovision+user -force
printf 'Dedicated builder prepared for generalized image capture.\n'
