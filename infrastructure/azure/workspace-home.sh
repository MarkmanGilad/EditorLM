#!/usr/bin/env bash
# One isolated VM per workspace. Data survives VM replacement on its own disk.
set -euo pipefail
umask 077
test "$(id -u)" = 0
DATA=/dev/disk/azure/scsi1/lun0
for attempt in $(seq 1 60); do [ -b "$DATA" ] && break; sleep 2; done
test -b "$DATA"
FS=$(blkid -s TYPE -o value "$DATA" || true)
if [ -z "$FS" ]; then
  test -z "$(wipefs --no-act --noheadings --output TYPE "$DATA")"
  mkfs.ext4 -m 0 -L editorlm-user-data "$DATA"
elif [ "$FS" != ext4 ]; then
  echo 'Unexpected data filesystem; refusing to format.' >&2
  exit 1
fi
install -d -m 0755 /srv/editorlm
UUID=$(blkid -s UUID -o value "$DATA")
grep -q "UUID=$UUID " /etc/fstab || printf 'UUID=%s /srv/editorlm ext4 defaults,nodev,nosuid 0 2\n' "$UUID" >> /etc/fstab
mountpoint -q /srv/editorlm || mount /srv/editorlm
if ! id editorlm >/dev/null 2>&1; then
  useradd --create-home --home-dir /srv/editorlm/user --shell /bin/bash editorlm
fi
test "$(getent passwd editorlm | cut -d: -f6)" = /srv/editorlm/user
test "$(id -u editorlm)" != 0
install -d -m 0700 -o editorlm -g editorlm /srv/editorlm/user
install -d -m 0750 -o root -g editorlm /etc/editorlm
python3 /opt/editorlm/provision/profile.py
systemctl daemon-reload
systemctl enable --now editorlm-editor
printf 'Private workspace home ready on its data disk.\n'
