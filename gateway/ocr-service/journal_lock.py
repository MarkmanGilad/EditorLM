"""Per-job process locks shared by sending and protected operator recovery.

Lock files carry no document data and must live beside the private journal.
Never unlink them while a service can run: another inode would bypass a lock.
"""
import os
from contextlib import contextmanager
from pathlib import Path
from provider_accounting import canonical_id


class Busy(Exception):
    pass


@contextmanager
def job(database, identifier):
    canonical_id(identifier)
    path=Path(database).absolute()
    directory=path.with_name(path.name+'.locks')
    directory.mkdir(mode=0o700,exist_ok=True)
    with (directory/identifier).open('a+b') as stream:
        if os.name=='nt':
            import msvcrt
            if stream.seek(0,2)==0:stream.write(b'\0');stream.flush()
            stream.seek(0)
            try:msvcrt.locking(stream.fileno(),msvcrt.LK_NBLCK,1)
            except OSError:raise Busy() from None
            try:yield
            finally:
                stream.seek(0);msvcrt.locking(stream.fileno(),msvcrt.LK_UNLCK,1)
        else:
            import fcntl
            try:fcntl.flock(stream.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:raise Busy() from None
            try:yield
            finally:fcntl.flock(stream.fileno(),fcntl.LOCK_UN)
