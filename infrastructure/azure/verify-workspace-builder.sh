#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
test -f /opt/editorlm/overlay-manifest.json
if [ ! -x /usr/local/bin/coder ]; then
  PACKAGE=$(mktemp -d)
  curl --fail --silent --show-error --location --max-time 300 -o "$PACKAGE/coder.tar.gz" https://github.com/coder/coder/releases/download/v2.36.7/coder_2.36.7_linux_amd64.tar.gz
  printf '%s  %s\n' 0bdf09731e36174a27db6e09df5345fd1aad13a3a35df9593ba211594f2ff1d1 "$PACKAGE/coder.tar.gz" | sha256sum --check
  tar -xzf "$PACKAGE/coder.tar.gz" -C "$PACKAGE"
  install -m 0755 "$PACKAGE/coder" /usr/local/bin/coder
  rm -rf -- "$PACKAGE"
fi
install -d -m 0755 /srv/editorlm
id editorlm >/dev/null 2>&1 || useradd --create-home --home-dir /srv/editorlm/user --shell /bin/bash editorlm
python3 /opt/editorlm/provision/profile.py
systemctl start editorlm-editor
for attempt in $(seq 1 30); do curl --fail --silent http://127.0.0.1:8080/healthz && break; sleep 2; done
curl --fail --silent http://127.0.0.1:8080/healthz >/dev/null
test "$(ps -o user= -p "$(systemctl show -p MainPID --value editorlm-editor)")" = editorlm
runuser -u editorlm -- bash -c 'set -euo pipefail; cd "$HOME"; . /etc/profile.d/editorlm-runtime.sh; /opt/editorlm/runtime/python-3.12.10/bin/python3 -c "import docx,pptx,pypdf,pypdfium2,PIL,openpyxl,bs4,xlrd; print(\"Document libraries loaded as workspace user\")"; pandoc --version | head -n 1; soffice --version; test ! -d /opt/editorlm/runtime/ocr; "$EDITORLM_CHROMIUM" --version'
python3 - <<'PY'
import json, pathlib, socket, subprocess
root = pathlib.Path('/opt/editorlm')
extensions = json.loads((root/'extensions-manifest.json').read_text())
assert {'openai.chatgpt', 'anthropic.claude-code', 'editorlm.copilot-rtl'} <= {x['id'] for x in extensions}
assert list((root/'code-server/lib/vscode/extensions').glob('*copilot*')), 'Built-in Copilot absent'
result = subprocess.check_output(['ss','-ltn']).decode()
assert '127.0.0.1:8080' in result and '0.0.0.0:8080' not in result
print('All agent extensions present; editor listens only on loopback.')
PY
printf '\nWorkspace image non-root checks passed.\n'
