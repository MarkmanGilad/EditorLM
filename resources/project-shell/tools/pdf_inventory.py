"""Bound eager PDF parsing in a disposable child; publish atomic checkpoints."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

# A nested Python process starts directly from this file. Windows may
# omit the script directory from sys.path when its full path is long.
if __name__ == '__main__' and sys.platform == 'win32':
    _tool_dir = str(Path(__file__).resolve().parent)
    if sys.path[:1] != [_tool_dir]:
        sys.path.insert(0, _tool_dir)

from pdf_inventory_contract import valid_pdf_inventory

INITIAL_SECONDS = 12
CONTINUATION_SECONDS = 60
MEMORY_BYTES = 768 * 1024 * 1024
PUBLICATION_RESERVE_SECONDS = 15


def inventory_needs_continuation(value):
    return not value['scanComplete'] or any(g.get('reason') == 'attachment_scan_time_limit' for g in value['gaps'])


def _scan_status(result):
    complete = all(page['scanStatus'] == 'complete' for page in result['pages'])
    result['scanComplete'] = complete
    result['scanStatus'] = 'complete' if complete else 'partial' if any(p['scanStatus'] != 'not_started' for p in result['pages']) else 'not_started'


def _read_checkpoint(work, sha):
    value = json.loads((work / 'checkpoint.json').read_text(encoding='utf-8'))
    if not isinstance(value, dict) or not valid_pdf_inventory(value.get('inventory'), sha):
        raise ValueError('Invalid PDF inventory checkpoint')
    return value


def _memory_bytes(child):
    if sys.platform == 'win32':
        import ctypes
        from ctypes import wintypes
        class Counters(ctypes.Structure):
            _fields_ = [('cb', wintypes.DWORD), ('faults', wintypes.DWORD)] + [(name, ctypes.c_size_t) for name in
                ('peak', 'working', 'poolPeak', 'pool', 'nonpagedPeak', 'nonpaged', 'pagefile', 'pagefilePeak', 'private')]
        counters = Counters(); counters.cb = ctypes.sizeof(counters)
        get = ctypes.windll.psapi.GetProcessMemoryInfo
        get.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        if not get(wintypes.HANDLE(int(child._handle)), ctypes.byref(counters), counters.cb):
            raise OSError('Cannot supervise PDF inventory memory')
        return max(counters.working, counters.private)
    if sys.platform.startswith('linux'):
        status = Path(f'/proc/{child.pid}/status').read_text()
        return max(int(line.split()[1]) * 1024 for line in status.splitlines() if line.startswith(('VmRSS:', 'VmData:')))
    # macOS ps reports resident KiB and does not inspect source content.
    result = subprocess.run(['ps', '-o', 'rss=', '-p', str(child.pid)], capture_output=True, text=True, timeout=1)
    return int(result.stdout.strip() or 0) * 1024


def bounded_inventory_pdf(source, *, previous=None, continuation=False, seconds=None, operation_limit=None, skip_pages=(), total_limit=None):
    from pdf_source import MAX_OPERATIONS
    source = Path(source)
    if source.stat().st_size > 128000000: raise ValueError('PDF inventory input exceeds its byte limit')
    sha = hashlib.sha256(source.read_bytes()).hexdigest()
    if previous is not None and not valid_pdf_inventory(previous, sha):
        raise ValueError('Invalid cached PDF inventory')
    if previous and not inventory_needs_continuation(previous): return previous
    requested = seconds if seconds is not None else CONTINUATION_SECONDS if continuation else INITIAL_SECONDS
    external = os.environ.get('EDITORLM_PROCESS_DEADLINE')
    if external:
        requested = min(requested, max(0, float(external) - time.time() - PUBLICATION_RESERVE_SECONDS))
    with tempfile.TemporaryDirectory(prefix='editorlm-pdf-inventory-', ignore_cleanup_errors=True) as directory:
        work = Path(directory)
        config = dict(seconds=requested, page_seconds=10 if continuation else 3, attachment_seconds=5 if continuation else 1,
            operation_limit=operation_limit or (1000000 if continuation else MAX_OPERATIONS),
            total_limit=total_limit if total_limit is not None else 8000000 if continuation else 2000000, previous=previous, skip_pages=list(skip_pages))
        (work / 'config.json').write_text(json.dumps(config), encoding='utf-8')
        (work / 'parent.pid').write_text(str(os.getpid()), encoding='ascii')
        child = subprocess.Popen([sys.executable, '-B', str(Path(__file__).resolve()), str(source.resolve()), str(work)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0)
        began = time.monotonic(); stopped = None; snapshot = None; peak_memory = 0
        try:
            while child.poll() is None:
                try:
                    snapshot = _read_checkpoint(work, sha)
                except (FileNotFoundError, PermissionError, ValueError, TypeError, KeyError):
                    pass
                active = (snapshot or {}).get('active') or {}
                elapsed = time.monotonic() - began
                if elapsed > max(3, requested + 1): stopped = 'time'
                elif active.get('pageStarted') and time.monotonic() - active['pageStarted'] > config['page_seconds'] + .5: stopped = 'page_time'
                else:
                    try:
                        peak_memory = max(peak_memory, _memory_bytes(child))
                        if peak_memory > MEMORY_BYTES: stopped = 'memory'
                    except (OSError, ValueError):
                        if child.poll() is None: stopped = 'supervision_unavailable'
                if stopped:
                    # The worker can exit between poll, checkpoint and memory
                    # sampling. A finished checkpoint is authoritative below.
                    if child.poll() is None:
                        try: child.kill()
                        except ProcessLookupError: pass
                    else:
                        stopped = None
                    break
                time.sleep(.05)
            child.wait(timeout=3)
        finally:
            if child.poll() is None: child.kill(); child.wait(timeout=3)
        if (work / 'resource-error.json').exists(): stopped = 'memory'
        worker_error = (work / 'error.json').exists()
        for attempt in range(30):
            try:
                snapshot = _read_checkpoint(work, sha)
                break
            except (FileNotFoundError, PermissionError, ValueError, TypeError, KeyError):
                if attempt == 29: break
                time.sleep(.01)
        if not snapshot:
            if worker_error:
                error = json.loads((work / 'error.json').read_text(encoding='utf-8'))
                raise ValueError(f"{error.get('code', 'pdf_inventory_worker_error')}: PDF inventory failed before establishing physical pages: {error.get('message', 'Unknown worker error')}")
            if stopped in ('time', 'page_time', 'memory'):
                raise ValueError(f'pdf_inventory_resource_limit: PDF inventory could not establish physical page identities ({stopped})')
            raise ValueError(f'pdf_inventory_worker_error: PDF inventory ended before establishing physical pages (exit={child.returncode}, supervision={stopped})')
        result = snapshot['inventory']
        _scan_status(result)
        if not result['scanComplete'] and (stopped or child.returncode or worker_error):
            active = snapshot.get('active') or {}
            number = active.get('pageNumber')
            result['gaps'].append(dict(reason='inventory_worker_error' if worker_error else 'inventory_resource_limit', limitKind=stopped or 'worker_exit',
                pageNumber=number, structuralPath=active.get('structuralPath'), phase=active.get('phase', 'unknown'),
                operationsSeen=result['operationsSeen'], pageOperationsSeen=result['pages'][number - 1]['operationsSeen'] if number else None,
                elapsedSeconds=time.monotonic() - began,
                memoryLimitBytes=MEMORY_BYTES, timeLimitSeconds=requested))
        if previous:
            from copy import deepcopy
            old_attachments = previous.get('attachments') or {}
            attachments = result.get('attachments') or {}
            if not attachments.get('scanComplete') and old_attachments.get('items') is not None:
                # A slower retry cannot discard previously established findings.
                current_gaps = attachments.get('gaps', [])
                result['gaps'] = [g for g in result['gaps'] if g not in current_gaps]
                if old_attachments.get('scanComplete'):
                    attachments = deepcopy(old_attachments)
                else:
                    items = {item['elementId']: deepcopy(item) for item in old_attachments['items']}
                    items.update({item['elementId']: item for item in attachments.get('items', [])})
                    attachments['items'] = list(items.values())
                    attachments['gaps'] = current_gaps + [deepcopy(g) for g in old_attachments.get('gaps', []) if g not in current_gaps]
                result['attachments'] = attachments
                result['attachmentsStatus'] = attachments['status']
                result['gaps'].extend(deepcopy(attachments.get('gaps', [])))
            for index, old in enumerate(previous['pages']):
                current = result['pages'][index]
                if current['scanStatus'] != 'complete' and old.get('operationsSeen', 0) > current['operationsSeen']:
                    result['pages'][index] = deepcopy(old)
                    result['images'] = [i for i in result['images'] if i['pageNumber'] != index + 1] + deepcopy([i for i in previous['images'] if i['pageNumber'] == index + 1])
                    result['gaps'].extend(deepcopy([g for g in previous['gaps'] if g.get('pageNumber') == index + 1]))
        _scan_status(result)
        result['resourceUsage'] = dict(elapsedSeconds=time.monotonic() - began, peakObservedMemoryBytes=peak_memory, memoryLimitBytes=MEMORY_BYTES, timeLimitSeconds=requested)
        result['continuationAttempted'] = continuation
        if hashlib.sha256(source.read_bytes()).hexdigest() != sha: raise ValueError('PDF changed during inventory')
        if not valid_pdf_inventory(result, sha): raise ValueError('PDF worker returned an invalid inventory')
        active = snapshot.get('active') or {}
        remaining = requested - (time.monotonic() - began)
        if stopped in ('page_time', 'memory') and active.get('pageNumber') and remaining > 1 and len(skip_pages) < 32:
            resumed = bounded_inventory_pdf(source, previous=result, continuation=continuation, seconds=remaining,
                operation_limit=config['operation_limit'], skip_pages=(*skip_pages, active['pageNumber']),
                total_limit=max(0, config['total_limit'] - result['operationsSeen']))
            resumed['resourceUsage'].update(elapsedSeconds=time.monotonic() - began,
                peakObservedMemoryBytes=max(peak_memory, resumed['resourceUsage']['peakObservedMemoryBytes']),
                timeLimitSeconds=requested)
            return resumed
        return result


def cached_inventory(root, relative, source, registry):
    """Only reuse an inventory from the currently bound immutable publication."""
    from project_layout import existing_project_path
    record = registry['sources'].get(relative) or {}
    previous = record.get('lastProcessed') or {}
    sha = hashlib.sha256(source.read_bytes()).hexdigest()
    if previous.get('sourceSha256') != sha: return None
    try:
        path = existing_project_path(root, previous['locationMapPath'])
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != previous.get('locationMapSha256'): return None
        mapping = json.loads(raw)
        if mapping.get('sourcePath') != relative or mapping.get('sourceSha256') != sha: return None
        inventory = mapping.get('pdfInventory')
        return inventory if valid_pdf_inventory(inventory, sha) else None
    except (OSError, KeyError, ValueError): return None


def prepare_inventory(root, relative, source, registry):
    previous = cached_inventory(root, relative, source, registry)
    if previous and (not inventory_needs_continuation(previous) or previous.get('continuationAttempted')): return previous
    return bounded_inventory_pdf(source, previous=previous)


if __name__ == '__main__':
    from pdf_source import inventory_pdf
    source, work = Path(sys.argv[1]), Path(sys.argv[2])
    import threading
    def watch_parent():
        parent = int((work / 'parent.pid').read_text(encoding='ascii'))
        if sys.platform == 'win32':
            import ctypes
            from ctypes import wintypes
            open_process = ctypes.windll.kernel32.OpenProcess
            open_process.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            open_process.restype = wintypes.HANDLE
            handle = open_process(0x00100000, False, parent)
            if not handle: os._exit(125)
            wait = ctypes.windll.kernel32.WaitForSingleObject
            wait.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            while wait(handle, 500) == 258: pass
            os._exit(125)
        else:
            while os.getppid() == parent: time.sleep(.5)
            os._exit(125)
    threading.Thread(target=watch_parent, daemon=True).start()

    def checkpoint(inventory, active):
        # Never replace the last verified identities/findings with invalid
        # output. The supervisor can publish that prior checkpoint with a gap.
        if not valid_pdf_inventory(inventory, inventory.get('sourceSha256')):
            raise ValueError('PDF worker produced an invalid checkpoint')
        temporary = work / 'checkpoint.tmp'
        temporary.write_text(json.dumps(dict(inventory=inventory, active=active)), encoding='utf-8')
        for attempt in range(30):
            try:
                os.replace(temporary, work / 'checkpoint.json')
                break
            except PermissionError:
                # Windows readers/antivirus can briefly deny replacement.
                if attempt == 29: raise
                time.sleep(.01)
    try:
        inventory_pdf(source, checkpoint=checkpoint, **json.loads((work / 'config.json').read_text(encoding='utf-8')))
    except MemoryError:
        (work / 'resource-error.json').write_text('{}', encoding='ascii')
        sys.exit(1)
    except Exception as error:
        (work / 'error.json').write_text(json.dumps(dict(code=getattr(error, 'code', 'pdf_inventory_worker_error'), message=str(error))), encoding='utf-8')
        sys.exit(1)
