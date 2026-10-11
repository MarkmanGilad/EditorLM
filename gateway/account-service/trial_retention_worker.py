"""Bounded trial notice worker. SQL owns recipients, eligibility and deadlines."""
from dataclasses import replace
import time
from uuid import uuid4

from payment_notice import NoticeConfiguration
from payment_store import PaymentStore, PaymentStoreFault
from trial_retention_notice import TrialRetentionSender


class TrialRetentionStore(PaymentStore):
    role = 'editorlm_trial_notifier'
    schema = 'editorlm_retention'
    signatures = ['editorlm_retention.contract(jsonb)', 'editorlm_retention.status(jsonb)', 'editorlm_retention.prepare_notice(jsonb)',
                  'editorlm_retention.heartbeat(jsonb,uuid,boolean,boolean)',
                  'editorlm_retention.claim_notice(jsonb,jsonb,text)',
                  'editorlm_retention.finish_notice(jsonb,uuid,text,text,uuid)']
    actions = {'contract', 'status', 'prepare_notice', 'claim_notice', 'finish_notice', 'heartbeat'}


class TrialRetentionWorker:
    def __init__(self, store, configuration, *, transport=None, monotonic=time.monotonic):
        if not isinstance(configuration, NoticeConfiguration) or store.target != configuration.target:
            raise ValueError('trial_worker_configuration_invalid')
        self.store, self.configuration = store, configuration
        self.transport, self.monotonic = transport, monotonic

    def send_one(self):
        sender = None
        try:
            job = self.store.call('prepare_notice')
            if job is None:
                return 'idle'
            if not isinstance(job, dict) or set(job) != {'recipient', 'notice'}:
                raise ValueError('trial_worker_job_invalid')
            # The configured address is never a customer-routing fallback.
            # A recipient must come from the SQL-verified Auth identity.
            sender = TrialRetentionSender(replace(self.configuration, recipient=job['recipient']), transport=self.transport)
            route = sender.route_hash(job['notice'])
            started = self.monotonic()
            claim = self.store.call('claim_notice', job, route)
            if not isinstance(claim, dict) or type(claim.get('send_allowed')) is not bool:
                raise ValueError('trial_worker_claim_invalid')
            if not claim['send_allowed']:
                return 'blocked'
            valid_for = claim.get('valid_for_seconds')
            if (type(valid_for) is not int or not 1 <= valid_for <= 30
                    or claim.get('notice_id') != job['notice']['id'] or claim.get('route_sha256') != route):
                raise ValueError('trial_worker_claim_invalid')
            if not 0 <= self.monotonic() - started < valid_for:
                self.store.call('finish_notice', job['notice']['id'], route, 'unknown', None)
                return 'expired'
            result = sender.send(job['notice'], expected_route=route)
            # A commit failure can retry this SAME receipt, never the email.
            for attempt in range(2):
                try:
                    self.store.call('finish_notice', job['notice']['id'], route,
                                    result['outcome'], result['provider_id'])
                    return result['outcome']
                except PaymentStoreFault:
                    if attempt:
                        return 'uncertain'
        except PaymentStoreFault:
            return 'uncertain'  # A lost claim is not permission to send.
        finally:
            if sender is not None:
                sender.close()

    def run_monitored(self):
        run_id = str(uuid4())
        if self.store.call('heartbeat', run_id, False, False) != {'recorded': True}:
            raise PaymentStoreFault()
        notices = self.run_once()
        health = self.store.call('status')
        if (not isinstance(health, dict) or set(health) != {'unresolved', 'pending'}
                or any(type(value) is not int or value < 0 for value in health.values())):
            raise ValueError('trial_worker_health_invalid')
        attention = health['unresolved'] > 0 or any(notices.get(key, 0)
            for key in ('blocked', 'expired', 'uncertain', 'rejected', 'unknown'))
        if self.store.call('heartbeat', run_id, True, not attention) != {'recorded': True}:
            raise PaymentStoreFault()
        return {'status': 'attention' if attention else 'healthy', 'notices': notices, **health}

    def run_once(self, limit=10):
        if type(limit) is not int or not 1 <= limit <= 25:
            raise ValueError('trial_worker_limit_invalid')
        counts = {}
        for _ in range(limit):
            outcome = self.send_one()
            if outcome == 'idle':
                break
            counts[outcome] = counts.get(outcome, 0) + 1
            if outcome in {'uncertain', 'expired', 'unknown', 'rejected', 'blocked'}:
                break
        return counts
