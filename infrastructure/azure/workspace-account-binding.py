"""Run as root on one workspace after verifying its owner. Prints only key hash.

Never bake this file's output credential into an image or an extension package.
Register the printed owner/hash in EDITORLM_CLOUD_BRIDGE_KEY_HASHES on the service.
"""
import grp
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
from uuid import UUID

assert os.getuid() == 0
owner = str(UUID(sys.argv[1]))
path = Path('/etc/editorlm/account-bridge.json')
path.parent.mkdir(mode=0o755, exist_ok=True)
if path.exists():
    assert not path.is_symlink() and path.stat().st_uid == 0
    value = json.loads(path.read_text())
    assert value['userId'] == owner
else:
    value = {'userId': owner, 'key': secrets.token_urlsafe(32)}
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w') as stream:
        json.dump(value, stream)
os.chown(path, 0, grp.getgrnam('editorlm').gr_gid)
os.chmod(path, 0o640)
print(json.dumps({owner: hashlib.sha256(value['key'].encode('ascii')).hexdigest()}))
