"""One isolated pool worker; never blocks account renewal or user entry.

No policy means no catalog, worker, cloud call or filesystem change. A disabled
policy still reconciles already recorded anonymous slots for safe retirement.
Claim/attachment is deliberately owned by the separately fenced entry path.
"""
from concurrent.futures import ThreadPoolExecutor
import threading

from workspace_warm_pool import WarmPool
from workspace_warm_pool_catalog import WarmCatalog
from workspace_warm_pool_contract import policy
from workspace_warm_pool_guest import GuestReadiness


class WarmScheduler:
    def __init__(self, pool):
        self.pool = pool
        self.assignment_lock = threading.Lock()
        self.lock = threading.Lock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='anonymous-warm-pool')
        self.future = None
        self.stopping = False
        self.failed = False
        self.assignment_failures = set()

    def schedule(self):
        with self.lock:
            if self.stopping or self.future is not None and not self.future.done():
                return False
            if self.future is not None:
                try:
                    result = self.future.result()
                    self.failed = result['action'] == 'quarantined'
                except Exception:
                    self.failed = True
            self.future = self.executor.submit(self.pool.advance)
            return True

    def errors(self):
        with self.lock:
            return int(self.failed) + len(self.assignment_failures)

    def assignment_result(self, user, result):
        with self.lock:
            if result.get('action')=='failed':self.assignment_failures.add(user)
            elif result.get('action')=='continue':self.assignment_failures.discard(user)

    def quiesce(self):
        with self.lock:
            self.stopping = True

    def close(self):
        self.quiesce()
        self.executor.shutdown(wait=True, cancel_futures=True)


def compose(control, *, clock):
    selected = policy(control.configuration)
    if selected is None:
        return None
    # An enabled service must not advertise an OS-only slot as warm. Pure
    # contract tests may still exercise the disk/identity protocol in isolation.
    if selected['enabled']:
        from workspace_warm_pool_cache import release_pointer
        release_pointer(control.configuration.get('warmPoolRelease'))
    catalog = WarmCatalog(control.root / 'warm-pool', control.configuration, control.lock)
    # Validate the durable catalog before opening the service, even disabled.
    catalog.read()
    overlay = None
    configuration = control.configuration
    if hasattr(control, 'issue_warm_download') and 'assets' in configuration and 'overlayHash' in configuration:
        from pathlib import Path
        from workspace_target import target as deployment_target
        # Standbys install the user-independent editor overlay in advance, so
        # owner entry can skip it. Failure only means entry does it as before.
        overlay = dict(issue=control.issue_warm_download, revoke=control.revoke_download,
                       assets=Path(configuration['assets']), overlayHash=configuration['overlayHash'],
                       origin=deployment_target(configuration).control_origin)
    guest = GuestReadiness(configuration, control.azure, overlay=overlay)
    from workspace_cloud_availability import enabled
    return WarmScheduler(WarmPool(catalog, control.azure, guest, clock=clock, availability=lambda: enabled(control)))
