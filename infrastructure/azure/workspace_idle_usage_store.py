"""Root-owned, boot-local warning checkpoint; never a shutdown permission."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets
import stat

from workspace_billing_editor import require, protected_read


class Store:
    def __init__(self, root):
        self.root = Path(root)
        self.path = self.root / 'usage-warning.json'

    def read(self):
        try: return protected_read(self.path, 0)
        except FileNotFoundError: return None

    def write(self, value):
        data = json.dumps(value, separators=(',', ':')).encode()
        require(len(data) <= 8192)
        temporary = self.root / ('usage-' + secrets.token_hex(16) + '.next')
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            try:
                with os.fdopen(fd, 'wb', closefd=False) as stream:
                    stream.write(data); stream.flush(); os.fsync(fd)
            finally: os.close(fd)
            os.replace(temporary, self.path)
        finally:
            temporary.unlink(missing_ok=True)


@contextmanager
def locked(root):
    import fcntl
    root = Path(root)
    for item in (root, *root.parents):
        info = item.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and info.st_mode & 0o022 == 0)
    require(root.stat().st_mode & 0o077 == 0)
    fd = os.open(root / 'usage-warning.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and info.st_mode & 0o077 == 0)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield Store(root)
    finally: os.close(fd)
