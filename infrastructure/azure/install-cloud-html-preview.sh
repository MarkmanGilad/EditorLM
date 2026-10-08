#!/usr/bin/env bash
# Microsoft Live Preview; native CLI preserves the profile and existing extensions.
set -euo pipefail
test "$(id -u)" = 0
CODE=/opt/editorlm/code-server/bin/code-server
DATA=/srv/editorlm/user/.local/share/code-server
test -x "$CODE"
test -d "$DATA/extensions"
if runuser -u editorlm -- "$CODE" --user-data-dir "$DATA" --extensions-dir "$DATA/extensions" --list-extensions | grep -Fqx 'ms-vscode.live-server'; then
  printf 'Microsoft Live Preview already installed; existing version preserved.\n'
  exit 0
fi
PACKAGE=$(mktemp -d /var/tmp/editorlm-html-preview.XXXXXXXX)
trap 'rm -f -- "$PACKAGE/live-preview.vsix"; rmdir -- "$PACKAGE"' EXIT
chmod 0755 "$PACKAGE"
curl --fail --silent --show-error --location --proto '=https' --max-time 180 \
  -o "$PACKAGE/live-preview.vsix" \
  https://ms-vscode.gallerycdn.vsassets.io/extensions/ms-vscode/live-server/0.4.20/1786565925425/Microsoft.VisualStudio.Services.VSIXPackage
printf '%s  %s\n' 83e52e4e648ac17fd98261cc3941cd105ba8795a2a53f17fd4500470370a39a6 "$PACKAGE/live-preview.vsix" | sha256sum --check
chmod 0644 "$PACKAGE/live-preview.vsix"
runuser -u editorlm -- "$CODE" --user-data-dir "$DATA" --extensions-dir "$DATA/extensions" \
  --install-extension "$PACKAGE/live-preview.vsix"
runuser -u editorlm -- "$CODE" --user-data-dir "$DATA" --extensions-dir "$DATA/extensions" \
  --list-extensions --show-versions | grep -Fx 'ms-vscode.live-server@0.4.20'
