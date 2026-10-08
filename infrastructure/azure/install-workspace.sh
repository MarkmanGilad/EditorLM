#!/usr/bin/env bash
# Run on the dedicated, empty image builder. Parameters are root-owned files.
set -euo pipefail
umask 077
export DEBIAN_FRONTEND=noninteractive
[ "$(id -u)" = 0 ]
[ ! -e /opt/editorlm ] || { echo 'Image assets already exist; refusing to overwrite.' >&2; exit 1; }
URL_FILE=$1
EXPECTED_SHA=$2
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{64}$ ]]
[ "$(stat -c %a "$URL_FILE")" = 600 ]
[ "$(stat -c %u "$URL_FILE")" = 0 ]
[ ! -L "$URL_FILE" ]
ARCHIVE=$(mktemp /var/tmp/editorlm-image.XXXXXXXX.tar.gz)
trap 'rm -f "$ARCHIVE" "$URL_FILE"' EXIT
apt-get update -qq
apt-get install -y --no-install-recommends ca-certificates curl git python3 fontconfig fonts-dejavu-core fonts-noto-core libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 libasound2t64 libdrm2 libx11-xcb1 libxcb1 libgtk-3-0t64 libpangocairo-1.0-0 libxinerama1 libglu1-mesa
curl --fail --silent --show-error --location --retry 3 --max-time 1800 -o "$ARCHIVE" "$(cat "$URL_FILE")"
printf '%s  %s\n' "$EXPECTED_SHA" "$ARCHIVE" | sha256sum --check
install -d -m 0755 /opt/editorlm
python3 - "$ARCHIVE" <<'PY'
import hashlib, json, os, pathlib, sys, tarfile
root = pathlib.Path('/opt/editorlm')
with tarfile.open(sys.argv[1]) as archive:
    archive.extractall(root, filter='data')
for entry in json.loads((root/'asset-manifest.json').read_text()):
    path = root/entry['path']
    if 'symlink' in entry:
        assert path.is_symlink() and os.readlink(path) == entry['symlink'], entry['path']
        assert path.resolve().is_relative_to(root), entry['path']
    else:
        assert path.is_file() and path.stat().st_size == entry['bytes'], entry['path']
        with path.open('rb') as source:
            assert hashlib.file_digest(source, 'sha256').hexdigest() == entry['sha256'], entry['path']
print('Verified every packaged asset against its content manifest.')
PY
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-folder-picker.cjs /opt/editorlm/code-server/lib/vscode /opt/editorlm
python3 /opt/editorlm/provision/install-cloud-codex-update.py
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-codex-login.cjs /opt/editorlm
/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-claude-login.cjs /opt/editorlm
# Directory modes from the image must permit all isolated workspace users to read assets.
find /opt/editorlm -type d -exec chmod 0755 {} +
chown -R root:root /opt/editorlm
install -d -m 0755 /opt/editorlm/bin
ln -s ../code-server/lib/node /opt/editorlm/bin/node
ln -s ../runtime/pandoc-3.10.2/bin/pandoc /opt/editorlm/bin/pandoc
ln -s ../runtime/libreoffice-26.8.0/opt/libreoffice26.8/program/soffice /opt/editorlm/bin/soffice
ln -s ../runtime/ocr/tesseract-5.5.3/bin/tesseract /opt/editorlm/bin/tesseract
cat > /etc/profile.d/editorlm-runtime.sh <<'ENV'
export PATH=/opt/editorlm/bin:$PATH
export EDITORLM_CHROMIUM=/opt/editorlm/runtime/chromium-155.0.8059.39/chrome-headless-shell-linux64/chrome-headless-shell
export LD_LIBRARY_PATH=/opt/editorlm/runtime/libreoffice-26.8.0/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
export TESSDATA_PREFIX=/opt/editorlm/runtime/ocr/tesseract-5.5.3/tessdata
ENV
chmod 0644 /etc/profile.d/editorlm-runtime.sh
. /etc/profile.d/editorlm-runtime.sh
/opt/editorlm/code-server/bin/code-server --version
/opt/editorlm/runtime/python-3.12.10/bin/python3 -c 'import docx,pptx,pypdf,pypdfium2,PIL,openpyxl,bs4,xlrd; print("Python document dependencies loaded")'
pandoc --version | head -n 1
soffice --version
tesseract --list-langs
"$EDITORLM_CHROMIUM" --version
printf 'Clean image assets installed and runtime probes passed.\n'
