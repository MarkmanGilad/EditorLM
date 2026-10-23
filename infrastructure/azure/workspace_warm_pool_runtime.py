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
        self.lock = threading.Lock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='anonymous-warm-pool')
        self.future = None
        self.stopping = False
        self.failed = False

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
            return int(self.failed)

    def quiesce(self):
        with self.lock:
            self.stopping = True

    def close(self):
        self.quiesce()
        self.executor.shutdown(wait=True, cancel_futures=True)


def compose(control, *, clock):
    if policy(control.configuration) is None:
        return None
    catalog = WarmCatalog(control.root / 'warm-pool', control.configuration, control.lock)
    # Validate the durable catalog before opening the service, even disabled.
    catalog.read()
    guest = GuestReadiness(control.configuration, control.azure)
    return WarmScheduler(WarmPool(catalog, control.azure, guest, clock=clock))
