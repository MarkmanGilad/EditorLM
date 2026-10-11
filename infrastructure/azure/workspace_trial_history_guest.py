"""Root-only metadata watcher and persistent trial-history journal on Linux.

Observe the Documents directory itself: any direct project folder or uploaded
file ends empty-trial eligibility, so no recursive source/content reader is
needed. Kernel loss, root replacement and unexplained restarts retain a gap.
Lifecycle admission, quiescent sealing and controller publication compose this
module; instantiating a watcher alone does not authorize an empty-trial report.
"""
from contextlib import contextmanager
import ctypes
import json
import os
from pathlib import Path
import stat
import struct
import tempfile

from workspace_trial_history import require, validate, start, advance, receipt

HOME=Path('/srv/editorlm/user')
DOCUMENTS=HOME/'Documents'
ROOT=Path('/srv/editorlm/.editorlm-system/trial-history')
CREATE=0x100; DELETE=0x200; MOVED_FROM=0x40; MOVED_TO=0x80
ATTRIB=0x4; DELETE_SELF=0x400; MOVE_SELF=0x800; UNMOUNT=0x2000
OVERFLOW=0x4000; IGNORED=0x8000; ISDIR=0x40000000
ONLYDIR=0x01000000; DONT_FOLLOW=0x02000000
WATCH=CREATE|DELETE|MOVED_FROM|MOVED_TO|ATTRIB|DELETE_SELF|MOVE_SELF|ONLYDIR|DONT_FOLLOW
MUTATION=CREATE|DELETE|MOVED_FROM|MOVED_TO
LOSS=DELETE_SELF|MOVE_SELF|UNMOUNT|OVERFLOW|IGNORED


def events(raw, documents_watch, parent_watch):
    """Collapse kernel events to three facts, without retaining their names."""
    require(isinstance(raw,bytes) and len(raw)<=65536)
    project=source=gap=False; offset=0
    while offset<len(raw):
        require(len(raw)-offset>=16)
        watch,mask,cookie,length=struct.unpack_from('=iIII',raw,offset)
        require(length<=4096 and length%4==0 and offset+16+length<=len(raw))
        name=raw[offset+16:offset+16+length]
        if length:
            require(b'\0' in name)
            end=name.index(b'\0'); require(not any(name[end:]))
            name=name[:end]; require(b'/' not in name and name not in {b'.',b'..'})
        offset+=16+length
        if mask&OVERFLOW: gap=True; continue
        require(watch in {documents_watch,parent_watch})
        if mask&LOSS: gap=True
        if watch==parent_watch:
            if name==b'Documents' and mask&(MUTATION|ATTRIB): gap=True
            continue
        if mask&ATTRIB and not name: gap=True
        if mask&MUTATION and name:
            if mask&ISDIR: project=True
            else: source=True
    return dict(project=project,source=source,gap=gap)


def protected(path, *, directory=False, private=False):
    path=Path(path)
    for item in (path,*path.parents):
        info=item.lstat()
        require(info.st_uid==0 and info.st_mode&0o022==0
            and (stat.S_ISREG(info.st_mode) if item==path and not directory else stat.S_ISDIR(info.st_mode)))
        if item==path and not directory: require(info.st_nlink==1 and info.st_mode&0o077==0 and info.st_size<=16384)
        if item==path and private: require(info.st_mode&0o077==0)
    return path


def fsync_folder(path):
    descriptor=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)


class Journal:
    """Root storage; external lifecycle code supplies verified origin/continuity."""
    def __init__(self, binding, *, root=ROOT):
        require(os.name=='posix' and os.geteuid()==0)
        self.root=Path(root); protected(self.root.parent,directory=True)
        self.root.mkdir(mode=0o700,exist_ok=True); protected(self.root,directory=True)
        require(self.root.stat().st_mode&0o077==0)
        self.binding=binding
        fsync_folder(self.root.parent)

    @contextmanager
    def locked(self):
        import fcntl
        descriptor=os.open(self.root/'state.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
        try:
            protected(self.root/'state.lock')
            fcntl.flock(descriptor,fcntl.LOCK_EX|fcntl.LOCK_NB)
            yield
        finally: os.close(descriptor)

    def read(self):
        path=self.root/'history.json'
        require(not path.is_symlink())
        if not path.exists(): return None
        protected(path)
        value=validate(json.loads(path.read_bytes()),self.binding)
        marker=self.root/'gap'
        if marker.exists():
            protected(marker); require(marker.read_bytes()==b'incomplete\n')
            value=advance(value,gap=True)
        return value

    def write(self,value):
        validate(value,self.binding)
        path=self.root/'history.json'
        require(not path.is_symlink())
        if path.exists(): protected(path)
        temporary=None
        try:
            with tempfile.NamedTemporaryFile(mode='wb',dir=self.root,prefix='.history-',delete=False) as output:
                temporary=output.name; os.fchmod(output.fileno(),0o600)
                output.write(json.dumps(value,sort_keys=True,separators=(',',':')).encode())
                output.flush(); os.fsync(output.fileno())
            os.replace(temporary,path); temporary=None; fsync_folder(self.root)
        finally:
            if temporary is not None: os.unlink(temporary)

    def gap(self):
        # Independent sticky evidence lets a lifecycle caller invalidate a
        # seal even if a daemon is unavailable. No writer may clear this file.
        path=self.root/'gap'
        try:
            descriptor=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        except FileExistsError:
            protected(path); require(path.read_bytes()==b'incomplete\n')
            descriptor=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        try:
            if os.fstat(descriptor).st_size==0: os.write(descriptor,b'incomplete\n')
            os.fsync(descriptor)
        finally: os.close(descriptor)
        fsync_folder(self.root)

    def begin(self,boot,monitor,inode,*,origin=None,continuity=None):
        with self.locked():
            previous=self.read(); marker=self.root/'started'
            require(not marker.is_symlink())
            if marker.exists():
                protected(marker); require(marker.read_bytes()==b'started\n')
                origin=None # A lost history.json must never reuse the virgin-disk receipt.
            else:
                if previous is not None: self.gap()
                descriptor=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
                try:
                    require(os.write(descriptor,b'started\n')==8); os.fsync(descriptor)
                finally: os.close(descriptor)
                fsync_folder(self.root)
            value=start(previous,self.binding,boot,monitor,inode,origin=origin,continuity=continuity)
            if (self.root/'gap').exists(): value=advance(value,gap=True)
            self.write(value)
            return receipt(value)

    def change(self,**kwargs):
        with self.locked():
            value=self.read(); require(value is not None)
            value=advance(value,**kwargs); self.write(value)
            return receipt(value)


class Watcher:
    """Attach before scanning or opening editor admission. No recursion race."""
    def __init__(self, *, documents=DOCUMENTS):
        require(os.name=='posix' and os.geteuid()==0)
        self.documents=Path(documents); self.parent=self.documents.parent
        # User-owned Documents is expected; reject links and pin both inodes.
        require(all(stat.S_ISDIR(p.lstat().st_mode) for p in (self.documents,*self.documents.parents)))
        self.identity=self.identities()
        library=ctypes.CDLL(None,use_errno=True)
        library.inotify_init1.argtypes=[ctypes.c_int]; library.inotify_init1.restype=ctypes.c_int
        library.inotify_add_watch.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_uint32]
        library.inotify_add_watch.restype=ctypes.c_int
        self.fd=library.inotify_init1(os.O_CLOEXEC|os.O_NONBLOCK)
        if self.fd<0: raise OSError(ctypes.get_errno(),'history_watch_unavailable')
        try:
            self.parent_watch=library.inotify_add_watch(self.fd,os.fsencode(self.parent),WATCH)
            self.documents_watch=library.inotify_add_watch(self.fd,os.fsencode(self.documents),WATCH)
            require(self.parent_watch>=0 and self.documents_watch>=0 and self.parent_watch!=self.documents_watch)
            require(self.identities()==self.identity)
        except BaseException:
            self.close(); raise

    def identities(self):
        return tuple((p.lstat().st_dev,p.lstat().st_ino) for p in (self.parent,self.documents))

    def initial(self):
        result=dict(project=False,source=False,gap=False)
        try:
            with os.scandir(self.documents) as entries:
                for item in entries:
                    result['project' if item.is_dir(follow_symlinks=False) else 'source']=True
        except OSError: result['gap']=True
        return self.combine(result,self.drain())

    @staticmethod
    def combine(left,right): return {k:left[k] or right[k] for k in ('project','source','gap')}

    def drain(self):
        result=dict(project=False,source=False,gap=False)
        for _ in range(64):
            try: raw=os.read(self.fd,65536)
            except BlockingIOError: break
            except OSError: result['gap']=True; break
            if not raw: result['gap']=True; break
            try: result=self.combine(result,events(raw,self.documents_watch,self.parent_watch))
            except ValueError: result['gap']=True
        else:
            # Do not spin forever on an active writer or report an undrained
            # queue as complete. User work continues; only short retention is lost.
            result['gap']=True
        try:
            if self.identities()!=self.identity: result['gap']=True
        except OSError: result['gap']=True
        return result

    def close(self):
        if self.fd is not None: os.close(self.fd); self.fd=None


class Collector:
    """Single-writer composition, with an already-attached watcher.

    Lifecycle integration owns the process lease and real quiescence check.
    A watcher failure preserves a gap before any snapshot can be reported.
    """
    def __init__(self,journal,watcher,boot,monitor,*,origin=None,continuity=None,quiescent):
        require(callable(quiescent))
        self.journal,self.watcher,self.quiescent=journal,watcher,quiescent
        self.boot,self.monitor=boot,monitor
        self.journal.begin(boot,monitor,watcher.identity[1][1],origin=origin,continuity=continuity)
        self.journal.change(**watcher.initial())

    def drain(self):
        try: changes=self.watcher.drain()
        except Exception:
            self.journal.gap()
            changes=dict(project=False,source=False,gap=True)
        result=self.journal.change(**changes)
        require((result['bootId'],result['monitorId'])==(self.boot,self.monitor))
        return result

    def snapshot(self):
        result=self.drain()
        if result['phase']=='sealed':
            try: quiet=self.quiescent() is True
            except Exception: quiet=False
            if not quiet:
                self.journal.gap()
                result=self.journal.change(gap=True)
        return result

    def seal(self,identity):
        require(self.quiescent() is True)
        self.drain()
        require(self.quiescent() is True)
        self.journal.change(action='seal',seal=identity)
        result=self.snapshot()
        require(result['phase']=='sealed' and result['sealedFor']==identity)
        return result

    def resume(self):
        self.drain()
        # Caller must wait for this durable transition before thaw/admission.
        return self.journal.change(action='resume')
