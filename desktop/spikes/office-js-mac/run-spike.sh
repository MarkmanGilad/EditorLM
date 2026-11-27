#!/bin/bash
# EditorLM Office.js feasibility test for macOS. Internal test only; undo with remove-spike.sh.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
STATE="$HOME/Library/Application Support/EditorLM-office-test"
NAME="EditorLM office test localhost"
mkdir -p "$STATE"

PYTHON=""
for candidate in "$HOME/Applications/EditorLM.app/Contents/Resources/app/editorlm-runtime/python/bin/python3" \
                 "/Applications/EditorLM.app/Contents/Resources/app/editorlm-runtime/python/bin/python3" \
                 "$(command -v python3 2>/dev/null || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ] && "$candidate" -c "import ssl" >/dev/null 2>&1; then PYTHON="$candidate"; break; fi
done
if [ -z "$PYTHON" ]; then echo "Python 3 was not found. Install the EditorLM pilot first."; exit 1; fi

if [ ! -f "$STATE/cert.pem" ]; then
  cat > "$STATE/openssl.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
subjectAltName = DNS:localhost,IP:127.0.0.1
basicConstraints = critical,CA:TRUE
keyUsage = critical,digitalSignature,keyCertSign
extendedKeyUsage = serverAuth
EOF
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout "$STATE/key.pem" -out "$STATE/cert.pem" -config "$STATE/openssl.cnf" >/dev/null 2>&1
  chmod 600 "$STATE/key.pem"
  echo "macOS will ask for your password to trust the local test certificate (localhost only, 30 days)."
  /usr/bin/security add-trusted-cert -r trustRoot -p ssl -k "$HOME/Library/Keychains/login.keychain-db" "$STATE/cert.pem"
fi

for app in com.microsoft.Word com.microsoft.Excel com.microsoft.Powerpoint; do
  folder="$HOME/Library/Containers/$app/Data/Documents/wef"
  mkdir -p "$folder"
  cp "$HERE/manifest.xml" "$folder/editorlm-office-test.xml"
done

REPORT="$STATE/report-$(date +%Y%m%d-%H%M%S).jsonl"
echo
echo "Test add-in installed for Word, Excel and PowerPoint. Restart those apps if they are open."
echo "Report file: $REPORT"
echo
exec "$PYTHON" "$HERE/server.py" --cert "$STATE/cert.pem" --key "$STATE/key.pem" --report "$REPORT"
