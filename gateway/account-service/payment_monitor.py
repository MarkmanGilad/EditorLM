"""Independent billing freshness and notification worker, without payment authority."""
import time
from uuid import uuid4

from payment_notice import NoticeSender
from payment_store import PaymentStore, PaymentStoreFault


class MonitorStore(PaymentStore):
    role = 'editorlm_payment_monitor'
    schema = 'editorlm_monitor'
    signatures = ['editorlm_monitor.contract(jsonb)', 'editorlm_monitor.refresh(jsonb)',
                  'editorlm_monitor.heartbeat(jsonb,uuid,boolean,boolean)',
                  'editorlm_monitor.claim_notice(jsonb,uuid,text)',
                  'editorlm_monitor.finish_notice(jsonb,uuid,uuid,uuid,text,uuid)']
    actions = {'contract', 'refresh', 'claim_notice', 'finish_notice', 'heartbeat'}


class PaymentMonitor:
    def __init__(self, store, sender, *, monotonic=time.monotonic):
        if not isinstance(sender, NoticeSender) or store.target != sender.configuration.target:
            raise ValueError('payment_monitor_configuration_invalid')
        self.store, self.sender, self.monotonic = store, sender, monotonic
        self.worker_id = str(uuid4())

    def send_one(self):
        started = self.monotonic()
        try:
            job = self.store.call('claim_notice', self.worker_id, self.sender.configuration.route_hash)
            if job is None:
                return 'idle'
            if job.get('blocked') is True:
                return 'blocked'
            valid_for = job.get('valid_for_seconds')
            if type(valid_for) is not int or not 1 <= valid_for <= 110:
                raise ValueError('payment_notice_lease_invalid')
            if self.monotonic() - started >= valid_for:
                return 'expired'  # No provider send after a stalled claim.
            result = self.sender.send(job['notice'])
            self.store.call('finish_notice', self.worker_id, job['notice']['id'], job['token'],
                            result['outcome'], result['provider_id'])
            return result['outcome']
        except PaymentStoreFault:
            # A lost send-result commit is resolved from its durable receipt;
            # a lost claim cannot authorize an unrecorded provider request.
            return 'uncertain'

    def run_once(self, limit=10):
        if type(limit) is not int or not 1 <= limit <= 25:
            raise ValueError('payment_monitor_limit_invalid')
        run_id = str(uuid4())
        if self.store.call('heartbeat', run_id, False, False) != {'recorded': True}:
            raise PaymentStoreFault()
        self.store.call('refresh')
        counts = {}
        for _ in range(limit):
            outcome = self.send_one()
            if outcome == 'idle':
                break
            counts[outcome] = counts.get(outcome, 0) + 1
            if outcome in {'uncertain', 'expired'}:
                break
        health = self.store.call('refresh')
        healthy = health.get('healthy') is True and not any(
            counts.get(key, 0) for key in ('blocked', 'expired', 'uncertain', 'rejected', 'unknown'))
        if self.store.call('heartbeat', run_id, True, healthy) != {'recorded': True}:
            raise PaymentStoreFault()
        return {'health': health, 'notices': counts}
