#!/usr/bin/env bash
# Dedicated control VM only. No customer files, browser profiles or credentials.
set -euo pipefail
umask 077
exec > >(tee -a /var/log/editorlm-control-bootstrap.log) 2>&1
export DEBIAN_FRONTEND=noninteractive
for attempt in $(seq 1 60); do
  [ -b /dev/disk/azure/scsi1/lun0 ] && break
  sleep 2
done
DATA=/dev/disk/azure/scsi1/lun0
[ -b "$DATA" ]
FS=$(blkid -s TYPE -o value "$DATA" || true)
if [ -z "$FS" ]; then
  # Refuse to overwrite a partitioned or otherwise recognized disk.
  [ -z "$(wipefs --no-act --noheadings --output TYPE "$DATA")" ]
  mkfs.ext4 -L editorlm-control-data "$DATA"
elif [ "$FS" != ext4 ]; then
  echo 'Unexpected data filesystem; refusing to format.' >&2
  exit 1
fi
mkdir -p /srv/editorlm
UUID=$(blkid -s UUID -o value "$DATA")
grep -q "UUID=$UUID " /etc/fstab || printf 'UUID=%s /srv/editorlm ext4 defaults,nodev,nosuid 0 2\n' "$UUID" >> /etc/fstab
mountpoint -q /srv/editorlm || mount /srv/editorlm
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl postgresql nginx certbot python3-requests unzip
# No HTTP service until TLS, first-admin setup and authentication are ready.
systemctl disable --now nginx
systemctl stop postgresql
if [ ! -f /srv/editorlm/postgresql/PG_VERSION ]; then
  [ ! -e /srv/editorlm/postgresql ]
  cp -a /var/lib/postgresql/16/main /srv/editorlm/postgresql
fi
chown postgres:postgres /srv/editorlm/postgresql
chmod 700 /srv/editorlm/postgresql
sed -i "s|^data_directory =.*|data_directory = '/srv/editorlm/postgresql'|" /etc/postgresql/16/main/postgresql.conf
printf "\n# EditorLM: local Unix socket only.\nlisten_addresses = ''\n" >> /etc/postgresql/16/main/postgresql.conf
systemctl start postgresql
id coder >/dev/null 2>&1 || useradd --system --create-home --home-dir /srv/editorlm/coder --shell /usr/sbin/nologin coder
install -d -o coder -g coder -m 700 /srv/editorlm/coder
if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='coder'" | grep -q 1; then
  runuser -u postgres -- createuser coder
fi
if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname='coder'" | grep -q 1; then
  runuser -u postgres -- createdb -O coder coder
fi
PACKAGE=$(mktemp -d)
trap 'rm -rf "$PACKAGE"' EXIT
curl --fail --location --retry 3 --max-time 600 -o "$PACKAGE/coder.tar.gz" https://github.com/coder/coder/releases/download/v2.36.7/coder_2.36.7_linux_amd64.tar.gz
printf '%s  %s\n' 0bdf09731e36174a27db6e09df5345fd1aad13a3a35df9593ba211594f2ff1d1 "$PACKAGE/coder.tar.gz" | sha256sum --check
tar -xzf "$PACKAGE/coder.tar.gz" -C "$PACKAGE"
install -m 0755 "$PACKAGE/coder" /usr/local/bin/coder
install -d -m 0750 -o root -g coder /etc/coder
cat > /etc/coder/editorlm.env <<'ENV'
CODER_ACCESS_URL=https://cloud.editorlm.com
CODER_WILDCARD_ACCESS_URL=*.workspaces.editorlm.com
CODER_HTTP_ADDRESS=127.0.0.1:3000
CODER_PG_CONNECTION_URL=postgresql:///coder?host=/var/run/postgresql
CODER_DISABLE_PATH_APPS=true
CODER_TELEMETRY_ENABLE=false
CODER_CONFIG_DIR=/srv/editorlm/coder
ENV
chown root:coder /etc/coder/editorlm.env
chmod 0640 /etc/coder/editorlm.env
cat > /etc/systemd/system/coder.service <<'UNIT'
[Unit]
Description=EditorLM Coder control plane
After=network-online.target postgresql.service
Wants=network-online.target
RequiresMountsFor=/srv/editorlm
[Service]
Type=simple
User=coder
Group=coder
WorkingDirectory=/srv/editorlm/coder
EnvironmentFile=/etc/coder/editorlm.env
ExecStart=/usr/local/bin/coder server
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/srv/editorlm/coder
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now coder
/usr/local/bin/coder version
printf 'Foundation bootstrap completed; public access remains disabled.\n'