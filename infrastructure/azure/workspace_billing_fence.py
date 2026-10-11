"""Kernel-backed veto channels for the short native idle handshake.

Root owns each FIFO and its parent. The editor group can write one-byte vetoes
but cannot read, replace or chmod them. No payload or credentials are carried.
"""
import errno
import os
from pathlib import Path
import re
import stat

from workspace_billing_editor import require

ROOT=Path('/run/editorlm-idle-fences')


def protected_directory(path):
    for item in (path,*path.parents):
        info=item.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid==0 and info.st_mode & 0o022==0)


class NativeFences:
    def __init__(self, hosts, hold_id, gid, *, root=ROOT):
        require(os.name=='posix' and os.geteuid()==0 and type(gid) is int and gid>=1000
            and isinstance(hold_id,str) and re.fullmatch(r'[a-f0-9]{64}',hold_id)
            and isinstance(hosts,dict) and 0<len(hosts)<=32
            and all(type(pid) is int and pid>1 for pid in hosts))
        self.entries={}; self.hosts=set(hosts); self.failed=False; self.closed=False; self.gid=gid
        protected_directory(root.parent)
        try: root.mkdir(mode=0o711)
        except FileExistsError: pass
        protected_directory(root)
        # The root guard runs with umask 077. Explicit traversal is needed for
        # group writers to open only their unguessable, root-owned FIFO.
        os.chmod(root,0o711)
        try:
            for pid,provider in ((pid,provider) for pid in hosts for provider in ('claude','codex')):
                key=(pid,provider)
                path=root/(hold_id+'-'+str(pid)+'-'+provider+'.fifo')
                os.mkfifo(path,0o600)  # Never adopt or unlink a pre-existing path.
                fd=None
                try:
                    os.chown(path,0,gid); os.chmod(path,0o620)
                    info=path.lstat()
                    require(stat.S_ISFIFO(info.st_mode) and info.st_uid==0 and info.st_gid==gid
                        and stat.S_IMODE(info.st_mode)==0o620 and info.st_nlink==1)
                    fd=os.open(path,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW)
                    self.entries[key]=(path,fd,info.st_dev,info.st_ino)
                    self._same(self.entries[key])
                except Exception:
                    if key not in self.entries:
                        if fd is not None: os.close(fd)
                        path.unlink()
                    raise
        except Exception:
            self.close(); raise

    def _same(self, entry):
        path,fd,dev,ino=entry
        named=path.lstat(); opened=os.fstat(fd)
        require(stat.S_ISFIFO(named.st_mode) and stat.S_ISFIFO(opened.st_mode)
            and (named.st_dev,named.st_ino)==(dev,ino)==(opened.st_dev,opened.st_ino)
            and named.st_uid==opened.st_uid==0 and named.st_nlink==opened.st_nlink==1
            and named.st_gid==opened.st_gid==self.gid
            and stat.S_IMODE(named.st_mode)==stat.S_IMODE(opened.st_mode)==0o620)

    def quiet(self, required):
        """Call after every participant is frozen, before committing power-off.

        A successful empty nonblocking read raises EAGAIN while a writer is
        alive. EOF means the writer is absent/closed. Once a veto is consumed,
        this object remains failed so a retry cannot erase its evidence.
        """
        if self.closed or self.failed: return False
        try:
            require(isinstance(required,dict) and set(required)==self.hosts)
            for providers in required.values():
                require(isinstance(providers,list) and len(providers)<=2
                    and all(type(provider) is str and provider in ('claude','codex') for provider in providers)
                    and len(set(providers))==len(providers))
            for (pid,provider),entry in self.entries.items():
                self._same(entry)
                try: value=os.read(entry[1],1)
                except BlockingIOError as error:
                    require(error.errno in (errno.EAGAIN,errno.EWOULDBLOCK) and provider in required[pid])
                    continue
                require(value==b'' and provider not in required[pid])
            return True
        except Exception:
            self.failed=True
            return False

    def close(self):
        if self.closed: return
        self.closed=True
        failure=None
        for path,fd,dev,ino in self.entries.values():
            try:
                info=path.lstat()
                if stat.S_ISFIFO(info.st_mode) and (info.st_dev,info.st_ino)==(dev,ino): path.unlink()
            except FileNotFoundError: pass
            except Exception as error: failure=error
            finally:
                try: os.close(fd)
                except Exception as error: failure=error
        self.entries.clear()
        if failure is not None: raise failure
