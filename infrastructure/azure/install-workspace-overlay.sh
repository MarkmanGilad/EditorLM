#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
URL_FILE=$1
EXPECTED_SHA=$2
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{64}$ ]]
test "$(stat -c %a "$URL_FILE")" = 600
test "$(stat -c %u "$URL_FILE")" = 0
ARCHIVE=$(mktemp /var/tmp/editorlm-overlay.XXXXXXXX.tar.gz)
trap 'rm -f "$ARCHIVE" "$URL_FILE"' EXIT
curl --fail --silent --show-error --location --max-time 300 -o "$ARCHIVE" "$(cat "$URL_FILE")"
printf '%s  %s\n' "$EXPECTED_SHA" "$ARCHIVE" | sha256sum --check
python3 - "$ARCHIVE" <<'PY'
import hashlib, json, pathlib, re, sys, tarfile
root = pathlib.Path('/opt/editorlm')
assert (root/'asset-manifest.json').is_file()
with tarfile.open(sys.argv[1]) as archive:
    members = archive.getmembers()
    cores = {pathlib.PurePosixPath(item.name).parts[1] for item in members
             if item.name.startswith('extensions/') and len(pathlib.PurePosixPath(item.name).parts) > 1}
    assert len(cores) == 1
    core = next(iter(cores))
    assert re.fullmatch(r'editorlm\.editorlm-[0-9]+\.[0-9]+\.[0-9]+', core)
    for item in members:
        assert item.isfile() and not item.name.startswith('/') and '..' not in pathlib.PurePosixPath(item.name).parts
        assert item.name.startswith(('extensions/'+core+'/', 'provision/')) or item.name == 'overlay-manifest.json'
    archive.extractall(root, filter='data')
entries = json.loads((root/'overlay-manifest.json').read_text())
for item in entries:
    assert hashlib.sha256((root/item['path']).read_bytes()).hexdigest() == item['sha256']
base = {item['path']: item for item in json.loads((root/'asset-manifest.json').read_text())}
base.update({item['path']: item for item in entries})
(root/'asset-manifest.json').write_text(json.dumps(list(base.values())))
print('Updated compiled extension and verified all overlay files.')
PY
python3 /opt/editorlm/provision/retire-local-ocr.py --overlay
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-folder-picker.cjs /opt/editorlm/code-server/lib/vscode /opt/editorlm
python3 /opt/editorlm/provision/install-cloud-codex-update.py
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-codex-login.cjs /opt/editorlm
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-claude-login.cjs /opt/editorlm
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-agent-update.cjs /opt/editorlm
chmod 0755 /opt/editorlm/provision
install -m 0644 /opt/editorlm/provision/editor.service /etc/systemd/system/editorlm-editor.service
install -m 0644 /opt/editorlm/provision/agent.service /etc/systemd/system/editorlm-agent.service
systemctl daemon-reload
# Coder is fixed to the same verified release as the control plane.
PACKAGE=$(mktemp -d)
curl --fail --silent --show-error --location --max-time 300 -o "$PACKAGE/coder.tar.gz" https://github.com/coder/coder/releases/download/v2.36.7/coder_2.36.7_linux_amd64.tar.gz
printf '%s  %s\n' 0bdf09731e36174a27db6e09df5345fd1aad13a3a35df9593ba211594f2ff1d1 "$PACKAGE/coder.tar.gz" | sha256sum --check
tar -xzf "$PACKAGE/coder.tar.gz" -C "$PACKAGE"
install -m 0755 "$PACKAGE/coder" /usr/local/bin/coder
rm -rf -- "$PACKAGE"
/usr/local/bin/coder version
