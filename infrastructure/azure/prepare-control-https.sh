#!/usr/bin/env bash
# Dedicated control VM. Public Coder access stays closed until authentication is configured.
set -euo pipefail
umask 077
test "$(id -u)" = 0
test -x /usr/bin/certbot
test -f /etc/coder/editorlm.env
install -d -m 0755 /var/www/editorlm-acme/.well-known/acme-challenge
CONFIG=/etc/nginx/sites-available/editorlm
# Do not replace an already configured public application on a repeated invocation.
if [ -f "$CONFIG" ] && ! grep -q 'editorlm-pre-authentication' "$CONFIG"; then
  echo 'An existing application configuration needs explicit review.' >&2
  exit 1
fi
cat > "$CONFIG" <<'NGINX'
# editorlm-pre-authentication
server {
    listen 80 default_server;
    server_name cloud.editorlm.com;
    location /.well-known/acme-challenge/ { root /var/www/editorlm-acme; }
    location / { return 503; }
}
NGINX
chmod 0644 "$CONFIG"
if [ -L /etc/nginx/sites-enabled/default ]; then unlink /etc/nginx/sites-enabled/default; fi
ln -sfn "$CONFIG" /etc/nginx/sites-enabled/editorlm
nginx -t
systemctl enable --now nginx
systemctl reload nginx
certbot certonly --webroot -w /var/www/editorlm-acme \
  --non-interactive --agree-tos --register-unsafely-without-email \
  --cert-name editorlm-control -d cloud.editorlm.com --keep-until-expiring
cat >> "$CONFIG" <<'NGINX'
server {
    listen 443 ssl;
    server_name cloud.editorlm.com;
    ssl_certificate /etc/letsencrypt/live/editorlm-control/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/editorlm-control/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    location / { return 503; }
}
NGINX
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\n/usr/sbin/nginx -t && /bin/systemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/editorlm-nginx
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/editorlm-nginx
nginx -t
systemctl reload nginx
openssl x509 -in /etc/letsencrypt/live/editorlm-control/fullchain.pem -noout -subject -issuer -dates
printf 'Public HTTPS prepared; Coder remains bound to loopback and is not exposed.\n'
