#!/bin/bash
# Removes everything run-spike.sh added: the test add-in, the trusted certificate and its files.
set -uo pipefail
STATE="$HOME/Library/Application Support/EditorLM-office-test"
for app in com.microsoft.Word com.microsoft.Excel com.microsoft.Powerpoint; do
  rm -f "$HOME/Library/Containers/$app/Data/Documents/wef/editorlm-office-test.xml"
done
if [ -f "$STATE/cert.pem" ]; then
  hash="$(/usr/bin/openssl x509 -in "$STATE/cert.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)"
  /usr/bin/security remove-trusted-cert "$STATE/cert.pem" 2>/dev/null || true
  /usr/bin/security delete-certificate -Z "$hash" "$HOME/Library/Keychains/login.keychain-db" 2>/dev/null || true
fi
echo "Reports kept in: $STATE (delete the folder when no longer needed)."
rm -f "$STATE/key.pem" "$STATE/cert.pem" "$STATE/openssl.cnf"
echo "Test add-in and certificate removed. Restart Word, Excel and PowerPoint."
