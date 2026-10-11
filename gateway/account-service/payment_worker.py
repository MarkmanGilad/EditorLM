"""Paddle verification, settlement and consent-bound account-closure cancellation."""
import hashlib
import json
import re
import time
from uuid import uuid4

from paddle_api import PaddleAPI, PaddleFault, provider_id, scan_time
from paddle_payment import PaymentEvidenceFault, payment_observation, tags as payment_tags, timestamp, iso, require
from paddle_subscription import subscription_observation
from paddle_adjustment import adjustment_observation
from paddle_upgrade_payment import read_upgrade_payment
from paddle_addon_payment import read_addon_payment
from paddle_recurring_invoice import recurring_invoice_observation
from paddle_addon_reconciliation import scan_addon_page, verify_addon_candidate
from paddle_upgrade_reconciliation import scan_upgrade_page, verify_upgrade_candidate
from paddle_upgrade_nonpayment import read_upgrade_nonpayment
from paddle_addon_nonpayment import read_addon_nonpayment
from paddle_renewal_dispatch import renewal_change_observation, ended_before_renewal_change
from paddle_reconciliation import scan_page, verify_candidate
from payment_store import PaymentStoreFault


class PaymentWorker:
    def __init__(self, store, api, *, monotonic=time.monotonic):
        if not isinstance(api, PaddleAPI) or store.target != api.configuration.target:
            raise ValueError('payment_worker_configuration_invalid')
        self.store, self.api = store, api
        self.monotonic = monotonic
        self.worker_id = str(uuid4())

    def finish(self, job, outcome, code=None):
        self.store.call('finish', self.worker_id, job['event_id'], job['lease_token'], outcome, code)
        return outcome

    def process_one(self):
        job = self.store.call('claim', self.worker_id)
        if job is None:
            return 'idle'
        try:
            if job['resource_kind'] == 'adjustment':
                response = self.api.adjustment(job['resource_id'])
                result = self.store.call('record_adjustment', self.worker_id, job['event_id'], job['lease_token'],
                                         adjustment_observation(response.data), response.sha256)
                return result['outcome']
            if job['event_type'] == 'upgrade.recheck':
                return self.process_upgrade_recheck(job)
            if job['event_type'] == 'addon.recheck':
                return self.process_addon_recheck(job)
            if job['resource_kind'] == 'customer' and job['event_type'] == 'checkout.recheck':
                return self.process_checkout(job)
            if job['resource_kind'] == 'subscription':
                return self.process_subscription(job)
            if job['resource_kind'] != 'transaction':
                return self.finish(job, 'attention', 'payment_resource_adapter_required')
            response = self.api.get('transactions', provider_id(job['resource_id'], 'txn'))
            value = response.data
            if value.get('status') != 'completed':
                if job['event_type'] in {'transaction.completed', 'transaction.reconciled'}:
                    return self.finish(job, 'retry', 'payment_not_completed')
                return self.finish(job, 'processed')
            if value.get('origin') == 'subscription_update':
                identity = {key: value.get(key) for key in ('status','origin','customer_id','subscription_id','custom_data')}
                custom = value.get('custom_data')
                kind = 'addon' if isinstance(custom, dict) and 'editorlm_addon_id' in custom else 'upgrade'
                context = self.store.call(kind + '_context', self.worker_id, job['event_id'], job['lease_token'], identity)
                if context is None:
                    return self.finish(job, 'attention', 'payment_' + kind + '_not_found')
                if context['settled']:
                    projection, proof = None, {'transaction_identity_sha256': response.sha256}
                else:
                    reader = read_addon_payment if kind == 'addon' else read_upgrade_payment
                    projection, hashes = reader(self.api, context['permission'], job['resource_id'])
                    proof = {'responses_sha256': hashes}
                self.store.call('settle_' + kind, self.worker_id, job['event_id'], job['lease_token'],
                                context['preparation_id'], projection, proof, identity)
                return 'settled'
            subscription_id = value.get('subscription_id')
            if subscription_id is not None:
                provider_id(subscription_id, 'sub')
                self.reconcile_renewal_change(job, subscription_id)
            custom = value.get('custom_data')
            if not isinstance(custom, dict) or (value.get('origin') == 'subscription_recurring'
                    and not isinstance(value.get('billing_period'), dict)):
                raise PaymentEvidenceFault()
            reference = None
            if isinstance(custom, dict):
                reference = {key: custom.get('editorlm_' + key) for key in ('intent_id', 'dispatch_id', 'account_id', 'environment', 'project_ref')}
                reference['customer_id'] = value.get('customer_id')
            lookup_reference = reference
            if reference is not None and value.get('billing_period') is not None:
                period = value['billing_period']
                if not isinstance(period, dict):
                    raise PaymentEvidenceFault()
                lookup_reference = reference | {'billing_start': iso(timestamp(period.get('starts_at')))}
                if 'editorlm_renewal_change_id' in custom:
                    change=custom['editorlm_renewal_change_id']
                    require(isinstance(change,str) and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',change))
                    lookup_reference['renewal_change_id']=change
            resolved = self.store.call('lookup', self.worker_id, job['event_id'], job['lease_token'], subscription_id, lookup_reference)
            if resolved is None:
                # The checkout's committed provider response may still be on
                # its way to SQL. Never adopt custom_data as ownership proof.
                return self.finish(job, 'retry', 'payment_purchase_not_ready')
            intent = resolved['intent']
            pending = resolved.get('pending') is True
            if pending:
                # Validate every financial fact against the durable dispatched
                # intent BEFORE attaching the authoritative transaction ID.
                intent = intent | {'transaction_id': job['resource_id']}
            elif intent['state'] not in {'checkout_ready', 'paid'}:
                return self.finish(job, 'retry', 'payment_purchase_not_ready')
            subscription, hashes = None, {'transaction': response.sha256}
            if intent['offer']['kind'] == 'base':
                observed = self.api.get('subscriptions', provider_id(subscription_id, 'sub'))
                subscription, hashes['subscription'] = observed.data, observed.sha256
            if resolved['renewal'] and intent.get('addon_offers'):
                observation = recurring_invoice_observation(self.store.target, intent, value, subscription)
                self.store.call('settle_invoice', self.worker_id, job['event_id'], job['lease_token'], intent['id'],
                                observation, [hashes['transaction'], hashes['subscription']])
                return 'settled'
            observation = payment_observation(self.store.target, intent, value, subscription, renewal=resolved['renewal'])
            digest = hashlib.sha256(json.dumps(hashes, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            if pending:
                self.store.call('recover_checkout', self.worker_id, job['event_id'], job['lease_token'], intent['id'], reference, response.sha256)
            self.store.call('settle', self.worker_id, job['event_id'], job['lease_token'], intent['id'],
                            observation, digest, resolved['renewal'])
            return 'settled'
        except PaddleFault:
            return self.finish(job, 'retry', 'payment_provider_unavailable')
        except PaymentEvidenceFault as error:
            return self.finish(job, 'attention', error.code)
        except PaymentStoreFault:
            # A lost settlement response may already have committed. Keep the
            # lease/receipt as-is; subsequent claims recover or observe done.
            return 'uncertain'

    def reconcile_renewal_change(self, job, subscription):
        permit = self.store.call('pending_renewal_change', self.worker_id, job['event_id'], job['lease_token'], subscription)
        if permit is None:
            return
        response = self.api.get('subscriptions', provider_id(subscription, 'sub'))
        if ended_before_renewal_change(permit,response.data):
            return
        projection = renewal_change_observation(permit, response.data)
        self.store.call('confirm_renewal_change', self.worker_id, job['event_id'], job['lease_token'],
                        permit['preparation_id'], projection, response.sha256)

    def process_subscription(self, job):
        self.reconcile_renewal_change(job, job['resource_id'])
        resolved = self.store.call('begin_lifecycle', self.worker_id, job['event_id'], job['lease_token'])
        if resolved is None:
            return self.finish(job, 'retry', 'payment_purchase_not_ready')
        response = self.api.get('subscriptions', provider_id(job['resource_id'], 'sub'))
        observation = subscription_observation(self.store.target, resolved['intent'], response.data)
        if job['event_type'] == 'subscription.closure' and observation['state'] != 'ended':
            started = self.monotonic()
            permit = self.store.call('authorize_closure_cancel', self.worker_id, resolved['read_id'], response.sha256)
            if permit == {'permitted': False}:
                return self.finish(job, 'retry', 'closure_cancel_waiting')
            if (not isinstance(permit, dict) or set(permit) != {'permitted', 'subscription_id', 'valid_for_seconds'}
                    or permit['permitted'] is not True or permit['subscription_id'] != job['resource_id']
                    or type(permit['valid_for_seconds']) is not int or not 1 <= permit['valid_for_seconds'] <= 60):
                raise PaymentStoreFault()
            if self.monotonic() - started >= permit['valid_for_seconds']:
                return self.finish(job, 'retry', 'closure_cancel_waiting')
            response = self.api.cancel_subscription_for_closure(job['resource_id'])
            observation = subscription_observation(self.store.target, resolved['intent'], response.data)
            if observation['state'] != 'ended':
                raise PaymentEvidenceFault('closure_cancel_not_confirmed')
        result = self.store.call('apply_lifecycle', self.worker_id, resolved['read_id'], observation, response.sha256)
        if result.get('retry') is True:
            return self.finish(job, 'retry', 'subscription_read_stale')
        if result.get('attention') in {'subscription_observation_invalid', 'subscription_owner_mismatch',
                                      'subscription_terminal_conflict', 'subscription_paid_coverage_conflict'}:
            return self.finish(job, 'attention', result['attention'])
        return 'subscription_updated'

    def run_once(self, limit=10):
        if type(limit) is not int or not 1 <= limit <= 25:
            raise ValueError('payment_worker_limit_invalid')
        self.store.call('heartbeat', self.worker_id, False)
        counts = {}
        scheduled = self.store.call('schedule_rechecks')['scheduled']
        if scheduled:
            counts['rechecks_scheduled'] = scheduled
        for _ in range(limit):
            outcome = self.process_one()
            if outcome == 'idle':
                break
            counts[outcome] = counts.get(outcome, 0) + 1
        self.store.call('periods')
        # Event processing remains independent of a failed provider list.
        # A page's inbox jobs and cursor commit together; list bodies never
        # grant funds. Each queued candidate still needs authoritative GETs.
        scan = self.reconcile_one()
        if scan != 'scan_idle':
            counts[scan] = 1
        for _ in range(3):
            adjustment_scan = self.reconcile_adjustments_one()
            if adjustment_scan != 'adjustment_scan_idle':
                counts[adjustment_scan] = counts.get(adjustment_scan, 0) + 1
            if adjustment_scan != 'adjustment_scan_page':
                break
        self.store.call('heartbeat', self.worker_id, True)
        return counts

    def process_addon_recheck(self, job):
        resolved = self.store.call('pending_addon', self.worker_id, job['event_id'], job['lease_token'])
        if resolved is None:
            return self.finish(job, 'processed')
        progress = scan_addon_page(self.api, resolved['permission'], resolved['progress'])
        identity, evidence = None, None
        if progress['complete'] and progress['candidate_id'] is not None and not progress['conflict']:
            try:
                response = verify_addon_candidate(self.api, resolved['permission'], progress['candidate_id'])
            except PaddleFault as error:
                if error.code == 'paddle_reconciliation_conflict':
                    return self.finish(job, 'attention', 'addon_reconciliation_conflict')
                raise
            identity = {key: response.data.get(key) for key in ('id','status','origin','customer_id','subscription_id','custom_data')}
            evidence = response.sha256
            if identity['status']=='canceled':
                try:
                    projection,hashes=read_addon_nonpayment(self.api,resolved['permission'],resolved['old_transaction_id'],identity['id'])
                except PaymentEvidenceFault:
                    # Retain the canceled scan for review when money or the
                    # original full item set cannot be independently verified.
                    pass
                else:
                    result=self.store.call('save_addon_nonpayment',self.worker_id,job['event_id'],job['lease_token'],
                        progress,identity,evidence,projection,hashes)
                    return result['outcome']
        result = self.store.call('save_addon_scan', self.worker_id, job['event_id'], job['lease_token'], progress, identity, evidence)
        return result['outcome']

    def process_upgrade_recheck(self, job):
        resolved = self.store.call('pending_upgrade', self.worker_id, job['event_id'], job['lease_token'])
        if resolved is None:
            return self.finish(job, 'processed')
        progress = scan_upgrade_page(self.api, resolved['permission'], resolved['progress'])
        identity, evidence = None, None
        if progress['complete'] and progress['candidate_id'] is not None and not progress['conflict']:
            try:
                response = verify_upgrade_candidate(self.api, resolved['permission'], progress['candidate_id'])
            except PaddleFault as error:
                if error.code == 'paddle_reconciliation_conflict':
                    return self.finish(job, 'attention', 'upgrade_reconciliation_conflict')
                raise
            identity = {key: response.data.get(key) for key in ('id','status','origin','customer_id','subscription_id','custom_data')}
            evidence = response.sha256
            if identity['status']=='canceled':
                try:
                    projection,hashes=read_upgrade_nonpayment(self.api,resolved['permission'],identity['id'])
                except PaymentEvidenceFault:
                    # Preserve the canceled candidate for review, but attach
                    # no proof and release nothing when old terms/money differ.
                    pass
                else:
                    result=self.store.call('save_upgrade_nonpayment',self.worker_id,job['event_id'],job['lease_token'],
                        progress,identity,evidence,projection,hashes)
                    return result['outcome']
        result = self.store.call('save_upgrade_scan', self.worker_id, job['event_id'], job['lease_token'], progress, identity, evidence)
        return result['outcome']

    def process_checkout(self, job):
        resolved = self.store.call('pending_checkout', self.worker_id, job['event_id'], job['lease_token'])
        if resolved is None:
            return self.finish(job, 'processed')
        intent = resolved['intent']
        tags = payment_tags(self.store.target, intent)
        progress = scan_page(self.api, 'transactions', intent['customer_id'], tags, resolved['progress'])
        verified, evidence, rejected = None, None, False
        if progress['complete'] and progress['candidate_id'] is not None and not progress['conflict']:
            try:
                response = verify_candidate(self.api, 'transactions', intent['customer_id'], tags,
                                            progress['candidate_id'], offer=intent['offer'])
            except PaddleFault as error:
                if error.code == 'paddle_reconciliation_conflict':
                    return self.finish(job, 'attention', 'checkout_reconciliation_conflict')
                raise
            value = response.data
            if value['status'] == 'completed':
                subscription = None
                if intent['offer']['kind'] == 'base':
                    subscription = self.api.get('subscriptions', provider_id(value.get('subscription_id'), 'sub')).data
                # Do not attach a completed transaction before the existing
                # financial/ownership validator has accepted all its facts.
                payment_observation(self.store.target, intent | {'transaction_id': value['id']}, value, subscription)
            verified, evidence, rejected = value['id'], response.sha256, value['status'] == 'canceled'
        result = self.store.call('save_checkout_scan', self.worker_id, job['event_id'], job['lease_token'],
                                 progress, verified, evidence, rejected)
        return result['outcome']

    def reconcile_one(self):
        try:
            job = self.store.call('begin_scan', self.worker_id)
            if job is None:
                return 'scan_idle'
            page = self.api.completed_transactions(job['since'], job['until'], job['after'])
            projection = {'after': page.after, 'evidence_sha256': page.sha256, 'items': [
                {'id': item['id'], 'updated_at': scan_time(item['updated_at']).strftime('%Y-%m-%dT%H:%M:%S.%fZ')}
                for item in page.items
            ]}
            result = self.store.call('finish_scan', self.worker_id, job['token'], projection)
            return 'scan_completed' if result['complete'] else 'scan_page'
        except PaddleFault:
            # Lease expiry permits the exact same window/cursor to retry.
            return 'scan_retry'
        except PaymentStoreFault:
            # Never overwrite a possibly committed page after a lost reply.
            return 'scan_uncertain'

    def reconcile_adjustments_one(self):
        try:
            job = self.store.call('begin_adjustment_scan', self.worker_id)
            if job is None:
                return 'adjustment_scan_idle'
            page = self.api.adjustments(job['after'])
            projection = {'after': page.after, 'evidence_sha256': page.sha256, 'items': [
                {'id': item['id'], 'transaction_id': item['transaction_id'],
                 'updated_at': scan_time(item['updated_at']).strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
                 'sha256': hashlib.sha256(json.dumps(item, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')).hexdigest()}
                for item in page.items]}
            result = self.store.call('finish_adjustment_scan', self.worker_id, job['token'], projection)
            return 'adjustment_scan_completed' if result['complete'] else 'adjustment_scan_page'
        except PaddleFault:
            return 'adjustment_scan_retry'
        except PaymentStoreFault:
            return 'adjustment_scan_uncertain'
