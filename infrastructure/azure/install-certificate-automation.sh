#!/usr/bin/env bash
# Install only after the owner approves the control identity's scoped DNS role.
set -euo pipefail
umask 077
test "$(id -u)" = 0
test "$(hostname)" = editorlm-control
command -v dig >/dev/null
command -v certbot >/dev/null
SOURCE=${1:?Verified DNS hook source is required}
EXPECTED=${2:?Verified DNS hook SHA-256 is required}
test "$(sha256sum "$SOURCE" | cut -d' ' -f1)" = "$EXPECTED"
install -d -m 0755 /opt/editorlm-control/hooks
install -m 0755 -o root -g root "$SOURCE" /opt/editorlm-control/hooks/azure-dns-hook.py
python3 -m py_compile /opt/editorlm-control/hooks/azure-dns-hook.py
# Exercise real DNS access and the ACME staging service before persisting hooks.
certbot renew --cert-name editorlm-workspaces --dry-run --non-interactive \
    --manual-auth-hook '/usr/bin/python3 /opt/editorlm-control/hooks/azure-dns-hook.py auth' \
    --manual-cleanup-hook '/usr/bin/python3 /opt/editorlm-control/hooks/azure-dns-hook.py cleanup'
python3 - <<'PY'
from pathlib import Path
import os
path = Path('/etc/letsencrypt/renewal/editorlm-workspaces.conf')
data = path.read_text()
assert '[renewalparams]' in data and 'authenticator = manual' in data
backup = path.with_suffix('.conf.before-editorlm-automation')
if not backup.exists():
    backup.write_text(data)
    backup.chmod(0o600)
values = {'manual_auth_hook': '/usr/bin/python3 /opt/editorlm-control/hooks/azure-dns-hook.py auth',
          'manual_cleanup_hook': '/usr/bin/python3 /opt/editorlm-control/hooks/azure-dns-hook.py cleanup'}
lines = data.splitlines()
for key, value in values.items():
    positions = [i for i, line in enumerate(lines) if line.partition('=')[0].strip() == key]
    assert len(positions) <= 1
    if positions:
        lines[positions[0]] = key + ' = ' + value
    else:
        lines.insert(lines.index('[renewalparams]') + 1, key + ' = ' + value)
temporary = path.with_suffix('.conf.editorlm-new')
temporary.write_text('\n'.join(lines) + '\n')
temporary.chmod(0o600)
os.replace(temporary, path)
PY
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
HOOK=/etc/letsencrypt/renewal-hooks/deploy/editorlm-nginx
if [ -e "$HOOK" ]; then
    grep -q '^# EditorLM managed certificate reload$' "$HOOK"
fi
cat > "$HOOK" <<'HOOK'
#!/bin/sh
# EditorLM managed certificate reload
set -eu
case " ${RENEWED_DOMAINS:-} " in
    *' cloud.editorlm.com '*|*' workspaces.editorlm.com '*|*' *.workspaces.editorlm.com '*)
        nginx -t
        systemctl reload nginx
        ;;
esac
HOOK
chmod 0755 "$HOOK"
systemctl enable --now certbot.timer
printf 'Workspace certificate renewal validated and enabled with managed identity.\n'
