#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$(id -u)" != 0
test "$HOME" = /srv/editorlm/user
. /etc/profile.d/editorlm-runtime.sh
exec /opt/editorlm/code-server/bin/code-server \
  --config "$HOME/.config/code-server/config.yaml" \
  --user-data-dir "$HOME/.local/share/code-server" \
  --extensions-dir "$HOME/.local/share/code-server/extensions" \
  --disable-telemetry --disable-update-check
