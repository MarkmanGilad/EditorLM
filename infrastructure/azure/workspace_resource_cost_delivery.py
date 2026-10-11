"""Durable bounded sampling queue, independent of the financial renewal worker."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import threading
from uuid import uuid4

from workspace_billing import identifier, integer
from workspace_resource_cost_observer import ResourceCostObserver, checked_resources

FIELD = 'billingResourceCosts'
# Operational collection/storage bounds, not prices, credit limits or retention.
SAMPLE_US = 300_000000
MAX_PENDING = 288
SEND_BATCH = 8
STATE_FIELDS = {'schemaVersion', 'last_id', 'last_at', 'last_resources', 'queue'}
SAMPLE_FIELDS = {'id', 'previous_id', 'account_id', 'workspace_id', 'instance_id', 'binding_revision', 'sampled_at', 'resources'}


def require(value):
    if not value: raise ValueError('resource_cost_journal_invalid')


def instant(value):
    require(isinstance(value, str) and len(value) == 27 and value.endswith('Z'))
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    require(result.isoformat(timespec='microseconds').replace('+00:00', 'Z') == value)
    return result


def checked(value, user):
    if value is None:
        return dict(schemaVersion=1, last_id=None, last_at=None, last_resources=None, queue=[])
    require(isinstance(value, dict) and set(value) == STATE_FIELDS and type(value['schemaVersion']) is int and value['schemaVersion'] == 1
            and isinstance(value['queue'], list) and len(value['queue']) <= MAX_PENDING)
    previous, at = value['last_id'], value['last_at']
    if previous is None: require(at is None and value['last_resources'] is None)
    else:
        require(identifier(previous) == previous); instant(at)
        checked_resources(value['last_resources'])
    for sample in value['queue']:
        require(isinstance(sample, dict) and set(sample) == SAMPLE_FIELDS and sample['account_id'] == user
                and sample['previous_id'] == previous and type(sample['binding_revision']) is int and 1 <= sample['binding_revision'] <= 2147483647
                and len(json.dumps(sample, separators=(',', ':')).encode()) <= 4096)
        checked_resources(sample['resources'])
        for key in ('id', 'account_id', 'workspace_id', 'instance_id'): require(identifier(sample[key]) == sample[key])
        require(sample['id'] != previous and (at is None or instant(sample['sampled_at']) > instant(at)))
        instant(sample['sampled_at'])
        previous, at = sample['id'], sample['sampled_at']
    return deepcopy(value)


class ResourceCostDelivery:
    def __init__(self, control, client, *, clock, observer=None):
        self.c, self.client, self.clock = control, client, clock
        self.observer = observer or ResourceCostObserver(control, clock=clock)
        self.controller = identifier(control.configuration.get('billingControllerId'))

    def _read(self, user):
        record = self.c.read(user)
        require(isinstance(record, dict) and record.get('userId') == user)
        raw = record.get(FIELD)
        return raw, checked(raw, user)

    def step(self, user):
        user = identifier(user)
        with self.c.lock:
            raw, state = self._read(user)
            can_collect = bool((self.c.read(user).get('billingRegistration') or {}).get('current'))
        newest = state['queue'][-1]['sampled_at'] if state['queue'] else state['last_at']
        now = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(microseconds=integer(self.clock()))
        require(newest is None or now >= instant(newest))
        due = can_collect and (newest is None or now - instant(newest) >= timedelta(microseconds=SAMPLE_US))
        full = due and len(state['queue']) == MAX_PENDING
        collection_error = None
        if due and not full:
            try: observed = self.observer.collect(user)
            except Exception as error:
                # A missing current binding must not strand previously saved
                # observations, which retain their historical binding receipt.
                collection_error = error
        if due and not full and collection_error is None:
            require(isinstance(observed, dict) and set(observed) == {'account_id', 'workspace_id', 'instance_id', 'binding_revision', 'resources'}
                    and observed['account_id'] == user)
            sampled = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(microseconds=integer(self.clock()))
            require(newest is None or sampled > instant(newest))
            pending = observed | dict(id=str(uuid4()), previous_id=state['queue'][-1]['id'] if state['queue'] else state['last_id'],
                                     sampled_at=sampled.isoformat(timespec='microseconds').replace('+00:00', 'Z'))
            next_state = state | {'queue': state['queue'] + [pending]}
            checked(next_state, user)
            with self.c.lock:
                current, _ = self._read(user)
                if current != raw: return {'action': 'retry'}
                self.c.save_billing_resource_costs(user, raw, next_state)
        sent = 0
        for _ in range(SEND_BATCH):
            with self.c.lock:
                raw, state = self._read(user)
                if not state['queue']: break
                pending = deepcopy(state['queue'][0])
            receipt = self.client.observe_resources(self.controller, pending)
            require(isinstance(receipt, dict) and set(receipt) == {'id', 'controller_id', 'account_id', 'sampled_at', 'recorded_at'}
                    and receipt['controller_id'] == self.controller
                    and all(receipt[k] == pending[k] for k in ('id', 'account_id', 'sampled_at')))
            require(isinstance(receipt['recorded_at'], str) and len(receipt['recorded_at']) <= 40
                    and datetime.fromisoformat(receipt['recorded_at'].replace('Z', '+00:00')).tzinfo is not None)
            with self.c.lock:
                raw, state = self._read(user)
                require(bool(state['queue']) and state['queue'][0] == pending)
                next_state = dict(schemaVersion=1, last_id=pending['id'], last_at=pending['sampled_at'],
                                  last_resources=pending['resources'], queue=state['queue'][1:])
                self.c.save_billing_resource_costs(user, raw, next_state)
            sent += 1
        if full: raise ValueError('resource_cost_sampling_gap')
        if collection_error is not None: raise collection_error
        return {'action': 'delivered' if sent else 'current', 'sent': sent}


class ResourceCostScheduler:
    """Separate workers keep slow metadata/account requests off the renewal loop."""
    def __init__(self, delivery):
        self.delivery = delivery
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='resource-cost')
        self.lock = threading.RLock()
        self.stopping = False
        self.jobs, self.failed = {}, set()
        self.last_scheduled = None

    def schedule_many(self, users):
        # Round-robin admission prevents early records from repeatedly filling
        # the bounded queue while later dormant accounts are never sampled.
        users=list(dict.fromkeys(users))
        if not users:return
        with self.lock:
            start=users.index(self.last_scheduled)+1 if self.last_scheduled in users else 0
            for user in users[start:]+users[:start]:
                if self.schedule(user):self.last_scheduled=user

    def schedule(self, user):
        with self.lock:
            if self.stopping: return False
            for who in [who for who, job in self.jobs.items() if job.done()]: self.jobs.pop(who)
            if user in self.jobs or len(self.jobs) >= 64: return False
            self.jobs[user] = self.executor.submit(self._run, user)
            return True

    def _run(self, user):
        try: self.delivery.step(user)
        except Exception:
            with self.lock: self.failed.add(user)
            print('Resource cost evidence delivery pending.', flush=True)
        else:
            with self.lock: self.failed.discard(user)

    def errors(self):
        with self.lock: return len(self.failed)

    def quiesce(self):
        with self.lock: self.stopping = True

    def close(self):
        self.quiesce()
        self.executor.shutdown(wait=True, cancel_futures=True)
