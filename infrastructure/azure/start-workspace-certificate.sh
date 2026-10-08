#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
test -f /root/editorlm-certificate/hook.py
test ! -e /etc/letsencrypt/live/editorlm-workspaces/fullchain.pem
systemd-run --unit=editorlm-workspace-certificate --collect \
  /usr/bin/certbot certonly --manual --preferred-challenges dns \
  --manual-auth-hook '/usr/bin/python3 /root/editorlm-certificate/hook.py' \
  --non-interactive --agree-tos --register-unsafely-without-email \
  --cert-name editorlm-workspaces -d '*.workspaces.editorlm.com'
printf 'Workspace certificate request started; publish the challenge from challenge.json using the operator Azure session.\n'
