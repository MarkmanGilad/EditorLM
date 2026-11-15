"""Prime the Linux page cache for signed software on the next owner VM boot."""
from pathlib import Path
import re
import subprocess

from cloud_release_installer import codex, plain


UNIT = 'editorlm-software-readahead.service'
HEADER = '# Managed by EditorLM for installed software read-ahead.\n'


def unit_body(components):
    paths = []
    for component in components:
        area, folder = component['area'], component['directory']
        if area not in ('extensions', 'runtime') or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._+-]*', folder):
            raise ValueError('invalid software read-ahead directory')
        paths.append(f'/opt/editorlm/{area}/{folder}')
    if not paths:
        raise ValueError('missing software read-ahead directories')
    # Type=exec lets the rest of boot progress while cat reads into the kernel cache.
    # find does not follow symlinks. Nothing this service reads is an admission receipt.
    return HEADER + '''[Unit]
Description=Read installed EditorLM software into the page cache
ConditionPathExists=!/run/editorlm-admission/permit

[Service]
Type=exec
DynamicUser=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
PrivateDevices=yes
PrivateNetwork=yes
ProtectSystem=strict
ProtectHome=yes
InaccessiblePaths=-/srv/editorlm
Nice=10
RuntimeMaxSec=90
StandardOutput=null
StandardError=null
ExecStart=/usr/bin/find ''' + ' '.join(paths) + ''' -xdev -type f -exec /usr/bin/cat -- {} +

[Install]
WantedBy=multi-user.target
'''


def prepare_next_boot(components, *, units=Path('/etc/systemd/system')):
    unit = plain(units / UNIT)
    body = unit_body(components).encode()
    previous = unit.read_bytes() if unit.exists() else b''
    if previous != body:
        if previous and not previous.startswith(HEADER.encode()):
            raise ValueError('unmanaged software read-ahead unit')
        codex.atomic(unit, body, 0o644)
    enabled = units / 'multi-user.target.wants' / UNIT
    if not enabled.is_symlink() or enabled.resolve() != unit:
        # The current boot already completed verification. Enable for subsequent boots only.
        subprocess.run(['systemctl', '--no-reload', 'enable', UNIT], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
