#!/usr/bin/env bash
# Expose only after the account authorization gate and Coder OIDC are ready.
set -euo pipefail
umask 077
test "$(id -u)" = 0
test -f /root/editorlm-coder-operator.json
test -f /etc/letsencrypt/live/editorlm-control/fullchain.pem
test -f /etc/letsencrypt/live/editorlm-workspaces/fullchain.pem
python3 - <<'PY'
import requests
session = requests.Session()
session.trust_env = False
methods = session.get('http://127.0.0.1:3000/api/v2/users/authmethods', timeout=15)
methods.raise_for_status()
assert methods.json()['oidc']['enabled'] and not methods.json()['password']['enabled'] and not methods.json()['github']['enabled']
entry = session.get('https://app.editorlm.com/cloud/workspaces', timeout=30, allow_redirects=False)
assert entry.status_code == 401 and 'Sign in to EditorLM' in entry.text, 'Account cloud authorization route is not deployed'
print('Account authorization gate and private OIDC configuration are ready.')
PY
CONFIG=/etc/nginx/sites-available/editorlm
cp "$CONFIG" "$CONFIG.before-cloud-access"
cat > "$CONFIG" <<'NGINX'
# editorlm-authenticated-cloud
map $http_upgrade $editorlm_connection_upgrade {
    default upgrade;
    '' close;
}
server {
    listen 80 default_server;
    server_name cloud.editorlm.com;
    location /.well-known/acme-challenge/ { root /var/www/editorlm-acme; }
    location / { return 301 https://cloud.editorlm.com$request_uri; }
}
server {
    listen 443 ssl;
    server_name cloud.editorlm.com;
    ssl_certificate /etc/letsencrypt/live/editorlm-control/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/editorlm-control/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 100m;
    location = / { return 302 https://app.editorlm.com/cloud; }
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $editorlm_connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
server {
    listen 443 ssl;
    server_name *.workspaces.editorlm.com;
    ssl_certificate /etc/letsencrypt/live/editorlm-workspaces/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/editorlm-workspaces/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 100m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $editorlm_connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
NGINX
chmod 0644 "$CONFIG"
if ! nginx -t; then cp "$CONFIG.before-cloud-access" "$CONFIG"; exit 1; fi
systemctl reload nginx
printf 'Authenticated cloud endpoints enabled.\n'
