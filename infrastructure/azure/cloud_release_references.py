"""Bounded Linux reference inspection for signed retention candidates.

This is a point-in-time guard, never deletion authority. The caller must hold
installation locks and an exclusive activity barrier, stop managed services,
revalidate signed candidates and repeat inspection at the cleanup transaction.
Loaded interpreted code may have no open descriptor; a proc scan alone cannot
replace that barrier. User documents, command lines and environments are unread.
"""
import os
from pathlib import Path
import stat
import sys
import time

from cloud_release_contract import require, safe_path
from cloud_release_installer import plain

MAX_ENTRIES = 250000
MAX_TASKS = 16384
MAX_FDS = 16384
MAX_MAP_BYTES = 8 * 1024 * 1024


class Deferred(Exception):
    pass


class Budget:
    def __init__(self):
        self.deadline = time.monotonic() + 15
        self.entries = 0

    def step(self):
        self.entries += 1
        if self.entries > MAX_ENTRIES or time.monotonic() > self.deadline:
            raise Deferred('reference_inspection_limit')


def bounded_text(path, limit):
    with path.open('rb') as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise Deferred('reference_inspection_limit')
    return raw.decode('utf-8', errors='strict')


def identity(info):
    return info.st_dev, info.st_ino


def candidate_inventory(candidates, budget):
    identities = set()
    for candidate in candidates:
        device = candidate.stat().st_dev
        pending = [candidate]
        while pending:
            path = pending.pop(); budget.step()
            info = path.lstat()
            if info.st_dev != device or path.is_mount():
                raise Deferred('candidate_mount_unverified')
            if stat.S_ISLNK(info.st_mode):
                continue  # Signed content validation is the caller's separate gate.
            identities.add(identity(info))
            if stat.S_ISDIR(info.st_mode):
                with os.scandir(path) as entries:
                    for item in entries:
                        budget.step();pending.append(Path(item.path))
            elif not stat.S_ISREG(info.st_mode):
                raise Deferred('candidate_type_unverified')
            elif info.st_nlink != 1:
                raise Deferred('candidate_hardlink_present')
    return identities


def points_inside(target, candidates):
    return target.is_absolute() and any(target == c or target.is_relative_to(c) for c in candidates)


def managed_links(roots, candidates, budget):
    """Inspect software/extension link metadata only, never the project tree."""
    pending = list(roots)
    while pending:
        path = pending.pop(); budget.step()
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode):
            target = path.resolve(strict=True)
            # Internal links vanish with their own candidate directory. An
            # external alias to a candidate or its parent must be retained.
            internal = any(path.is_relative_to(c) and target.is_relative_to(c) for c in candidates)
            if not internal and any(target == c or target.is_relative_to(c) or c.is_relative_to(target)
                                    for c in candidates):
                raise Deferred('managed_link_in_use')
        elif stat.S_ISDIR(info.st_mode):
            with os.scandir(path) as entries:
                for item in entries:
                    budget.step();pending.append(Path(item.path))
        elif not stat.S_ISREG(info.st_mode):
            raise Deferred('managed_link_inventory_unknown')


def process_identity(task, tid):
    value = bounded_text(task/'stat', 8192)
    closing = value.rfind(')')
    if closing < 0 or int(value.split('(', 1)[0]) != int(tid):
        raise Deferred('process_identity_unknown')
    fields = value[closing+1:].split()
    if len(fields) < 20:
        raise Deferred('process_identity_unknown')
    return fields[0], int(fields[6]), int(fields[19])


def numeric_children(path, limit):
    result = set()
    with os.scandir(path) as entries:
        for item in entries:
            if item.name.isascii() and item.name.isdecimal():
                result.add(item.name)
                if len(result) > limit:
                    raise Deferred('reference_inspection_limit')
    return result


def process_link(path, candidates, identities, budget):
    budget.step()
    target = os.readlink(path)
    if target.endswith(' (deleted)'):
        target = target[:-10]
    file_identity = identity(path.stat())
    if points_inside(Path(target), candidates) or file_identity in identities:
        raise Deferred('process_reference_in_use')
    return target, file_identity


def process_fds(task, candidates, identities, budget):
    # Keep the enumeration handle open while inspecting descriptors. Otherwise
    # inspecting our own fd directory observes its just-closed enumeration fd.
    descriptors = {}
    with os.scandir(task/'fd') as entries:
        for item in entries:
            if item.name.isascii() and item.name.isdecimal():
                if len(descriptors) >= MAX_FDS:
                    raise Deferred('reference_inspection_limit')
                descriptors[item.name] = process_link(Path(item.path), candidates, identities, budget)
    return descriptors


def process_maps(task, identities, budget):
    for line in bounded_text(task/'maps', MAX_MAP_BYTES).splitlines():
        budget.step()
        fields = line.split(None, 5)
        if len(fields) < 5:
            raise Deferred('process_maps_unknown')
        major, minor = (int(part, 16) for part in fields[3].split(':'))
        inode = int(fields[4])
        if inode and (os.makedev(major, minor), inode) in identities:
            raise Deferred('process_mapping_in_use')


def process_references(proc, candidates, identities, budget):
    before = numeric_children(proc, MAX_TASKS)
    count = 0
    for pid in sorted(before, key=int):
        task_root = proc/pid/'task'
        tasks = numeric_children(task_root, MAX_TASKS)
        if not tasks:
            raise Deferred('process_inventory_changed')
        for tid in sorted(tasks, key=int):
            count += 1; budget.step()
            if count > MAX_TASKS:
                raise Deferred('reference_inspection_limit')
            task = task_root/tid
            initial = process_identity(task, tid)
            # Kernel threads and zombies have no live user address space. The
            # identity is checked again rather than treating absent exe as idle.
            if initial[0] != 'Z' and not initial[1] & 0x00200000:
                for name in ('exe', 'cwd', 'root'):
                    process_link(task/name, candidates, identities, budget)
                fds = process_fds(task, candidates, identities, budget)
                process_maps(task, identities, budget)
                if process_fds(task, candidates, identities, budget) != fds:
                    raise Deferred('process_inventory_changed')
            final = process_identity(task, tid)
            # Running/sleeping transitions are harmless; PID reuse and a change
            # between live, zombie or kernel-thread state are not.
            if (initial[2], initial[0] == 'Z', bool(initial[1] & 0x00200000)) != (
                    final[2], final[0] == 'Z', bool(final[1] & 0x00200000)):
                raise Deferred('process_inventory_changed')
        if numeric_children(task_root, MAX_TASKS) != tasks:
            raise Deferred('process_inventory_changed')
    if numeric_children(proc, MAX_TASKS) != before:
        raise Deferred('process_inventory_changed')
    return count


def native_proc():
    if sys.platform != 'linux' or os.geteuid() != 0:
        raise Deferred('reference_inspection_requires_linux_root')
    proc = Path('/proc')
    if identity((proc/'self/ns/pid').stat()) != identity((proc/'1/ns/pid').stat()):
        raise Deferred('process_namespace_unverified')
    return proc


def inspect_references(*, root, home, candidate_directories):
    """Inspect only caller-verified signed candidates; do not remove any file."""
    root, home = (Path(p) for p in (root, home))
    require(root.is_absolute() and home.is_absolute(), 'retention_reference_scope_invalid')
    root, home = plain(root).resolve(), plain(home).resolve()
    require(root != home and not root.is_relative_to(home) and not home.is_relative_to(root),
            'retention_reference_scope_invalid')
    require(isinstance(candidate_directories, list) and len(candidate_directories) <= 1024,
            'retention_reference_scope_invalid')
    candidates = []
    for relative in candidate_directories:
        name = safe_path(relative)
        parts = name.split('/')
        require(len(parts) == 2 and parts[0] in ('extensions','runtime'), 'retention_reference_scope_invalid')
        path = plain(root/name)
        require(path.is_dir() and path not in candidates, 'retention_reference_scope_invalid')
        candidates.append(path)
    result = {'schemaVersion':1, 'status':'deferred', 'reason':None,
              'deletionAuthorized':False, 'requiresExclusiveActivityBarrier':True,
              'processSnapshotOnly':True}
    try:
        proc = native_proc()
        budget = Budget()
        identities = candidate_inventory(candidates, budget)
        roots = [plain(root/name) for name in ('bin','runtime','extensions')]
        roots.append(plain(home/'.local/share/code-server/extensions'))
        managed_links(roots, candidates, budget)
        count = process_references(proc, candidates, identities, budget)
        # A second link/inode inventory detects changes during process sampling.
        managed_links(roots, candidates, budget)
        if candidate_inventory(candidates, budget) != identities:
            raise Deferred('candidate_inventory_changed')
        return dict(result, status='clear', tasksInspected=count)
    except Deferred as error:
        return dict(result, reason=str(error))
    except (OSError, ValueError, RuntimeError):
        return dict(result, reason='reference_inspection_unknown')
