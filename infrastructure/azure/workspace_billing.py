"""Durable controller-side credit coordination; no Azure command or shutdown here.

The owning controller supplies its locked record store, a target/owner-verifying
Azure observer and the narrow billing adapter. Persist every RPC intent before
sending it. This module is not enabled by the legacy controller entry point.
"""
from copy import deepcopy
import re
import time
from uuid import UUID, uuid4

HOUR_US = 3_600_000_000


class BillingUnavailable(Exception):
    pass


class BillingDenied(Exception):
    """A confirmed reservation/admission refusal, never an ambiguous response."""


class BillingStateError(Exception):
    pass


class BillingConflict(BillingStateError):
    """A confirmed registry conflict; do not replace an uncertain local intent."""


def grace_deadline(billing):
    from workspace_billing_grace_policy import checked, duration_us
    value = billing['coverage_policy']
    identity = {k:billing['binding'][k] for k in ('account_id','workspace_id','instance_id')}
    identity['controller_id'] = identifier(value.get('controller_id'))
    selected = checked(value,identity)
    return integer(integer(billing['coverage_end']) + duration_us(selected))


def admission_lease(record, verified_at_us):
    """Short proxy permission derived only from a checked activation and meter."""
    integer(verified_at_us)
    billing = record.get('billing') or {}; receipt = record.get('billingActivation') or {}
    coverage = billing.get('coverage_end') or 0
    gaps = billing.get('outages') or []
    if gaps and gaps[-1].get('end') is None: coverage = max(coverage, gaps[-1]['deadline'])
    if (billing.get('phase') != 'running' or billing.get('drain') is not False
            or record.get('bootstrapped') is not True or record.get('lifecycle') != 'active'
            or record.get('operation') is not None
            or coverage <= verified_at_us or receipt.get('cycleId') != billing.get('cycle_id')):
        raise BillingStateError('billing_admission_stale')
    return {'activationId': identifier(receipt.get('activationId')), 'cycleId': identifier(billing['cycle_id']),
            'instanceId': identifier(record['billingCompute']['instanceId']), 'generation': record['generation'],
            'verifiedAtUs': verified_at_us, 'untilUs': min(verified_at_us + 60_000_000, coverage)}


def admission_current(record, now_us):
    """Read-only proxy decision. It never waits on Azure or the account service."""
    try:
        from workspace_filesystem_growth_control import growth_complete
        if not growth_complete(record):return False
        lease = record.get('billingAdmission')
        if not isinstance(lease, dict) or record.get('status') != 'ready': return False
        from workspace_billing_recovery import installed_trust
        software = record.get('billingSoftware') or {}; receipt = record.get('billingActivation') or {}
        binding = receipt.get('binding') or {}; compute = record['billingCompute']
        if (binding != software.get('binding') or installed_trust(record) is None
                or receipt.get('trust') != installed_trust(record)
                or binding.get('instanceId') != compute['instanceId'] or binding.get('generation') != record['generation']
                or record.get('billingDiskInstance') != compute['instanceId']): return False
        checked = admission_lease(record, lease['verifiedAtUs'])
        # Meter renewal may extend coverage; it cannot extend the existing
        # health/admission lease without the coordinator's fresh check.
        return (all(lease.get(key) == checked[key] for key in checked if key != 'untilUs')
                and type(lease['untilUs']) is int and integer(now_us) >= lease['verifiedAtUs']
                and now_us >= record['billing']['last_observed_us']
                and now_us < lease['untilUs'] <= checked['untilUs'])
    except (KeyError, TypeError, ValueError, BillingStateError):
        return False


def identifier(value):
    try:
        if not isinstance(value, str) or str(UUID(value)) != value:
            raise ValueError()
    except (ValueError, AttributeError):
        raise BillingStateError('billing_identity_invalid') from None
    return value


def integer(value):
    if type(value) is not int or not 0 <= value <= 9223372036854775807:
        raise BillingStateError('billing_time_invalid')
    return value


class MachineBilling:
    def __init__(self, control, client, observer, *, clock=None):
        if control.configuration.get('deploymentTarget') != 'dedicated-test':
            raise BillingStateError('billing_target_invalid')
        self.control, self.client, self.observer = control, client, observer
        self.clock = clock or (lambda: time.time_ns() // 1000)

    def _load(self, user):
        record = self.control.read(identifier(user))
        if not isinstance(record, dict) or record.get('userId') != user:
            raise BillingStateError('billing_owner_invalid')
        identifier(record.get('workspaceId'))
        proof = self.observer(record)
        if (not isinstance(proof, dict) or proof.get('target') != 'dedicated-test'
                or proof.get('account_id') != user or proof.get('workspace_id') != record['workspaceId']
                or proof.get('power') not in {'running', 'deallocated', 'absent', 'unknown'}
                or type(proof.get('operation_terminal')) is not bool
                or not isinstance(proof.get('resource'), str)
                or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}', proof['resource'])):
            raise BillingStateError('billing_observation_invalid')
        identifier(proof.get('instance_id'))
        binding = {key: proof[key] for key in ('target', 'account_id', 'workspace_id', 'instance_id', 'resource')}
        state = deepcopy(record.get('billing'))
        if state is not None:
            if (not isinstance(state, dict) or type(state.get('schemaVersion')) is not int or state['schemaVersion'] != 1
                    or state.get('phase') not in {'starting', 'running', 'stopped', 'closed'}
                    or type(state.get('drain')) is not bool
                    or state.get('drain_reason') not in ('funding_denied','account_service_unavailable',None)
                    or state['drain'] != (state.get('drain_reason') is not None) or not isinstance(state.get('queue'), list)
                    or len(state['queue']) > 2 or not isinstance(state.get('outages'), list)):
                raise BillingStateError('billing_record_invalid')
            previous_binding = state.get('binding')
            if (not isinstance(previous_binding, dict) or set(previous_binding) != set(binding)
                    or any(previous_binding[key] != binding[key] for key in ('target','account_id','workspace_id'))
                    or state['phase'] != 'closed' and previous_binding != binding):
                raise BillingStateError('billing_record_invalid')
            identifier(state.get('cycle_id'))
            integer(state.get('next_hour'))
            integer(state.get('last_observed_us'))
            integer(state.get('operator_microseconds'))
            total = 0
            previous_end = None
            policy_identity = {k:state['binding'][k] for k in ('account_id','workspace_id','instance_id')}
            policy_identity['controller_id'] = self.control.configuration['billingControllerId']
            from workspace_billing_grace_policy import checked as grace_policy, duration_us
            for index, gap in enumerate(state['outages']):
                if not isinstance(gap,dict) or set(gap) != {'id','start','deadline','end','policy'}:
                    raise BillingStateError('billing_record_invalid')
                identifier(gap['id'])
                integer(gap['start'])
                saved_policy = grace_policy(gap['policy'],policy_identity)
                if gap['deadline'] != integer(gap['start'] + duration_us(saved_policy)) or previous_end is not None and gap['start'] < previous_end:
                    raise BillingStateError('billing_record_invalid')
                if gap['end'] is None:
                    if (index != len(state['outages'])-1 or gap['start'] != state['coverage_end']
                            or gap['policy'] != state.get('coverage_policy')):
                        raise BillingStateError('billing_record_invalid')
                else:
                    integer(gap['end'])
                    if gap['end'] < gap['start']:
                        raise BillingStateError('billing_record_invalid')
                    total += gap['end']-gap['start']
                    previous_end = gap['end']
            if total != state['operator_microseconds'] or state.get('current') is not None and state.get('pending') is not None:
                raise BillingStateError('billing_record_invalid')
            if state['phase'] == 'closed' and (state['current'] or state['pending'] or state['queue']):
                raise BillingStateError('billing_record_invalid')
            if state.get('coverage_end') is not None:
                integer(state['coverage_end'])
                grace_policy(state.get('coverage_policy'),policy_identity)
            elif state.get('coverage_policy') is not None:
                raise BillingStateError('billing_record_invalid')
            if state.get('pending') is not None:
                self._check_intent(state['pending'], state)
            if state.get('current') is not None:
                self._check_intent(state['current']['intent'], state)
                self._receipt(state['current']['intent'], state['current']['receipt'], 'reserved')
                grace_policy(state['current'].get('grace_policy'),policy_identity)
                if state['current']['start'] is not None:
                    integer(state['current']['start'])
                    if (state['coverage_end'] != state['current']['start'] + HOUR_US
                            or state['coverage_policy'] != state['current']['grace_policy']):
                        raise BillingStateError('billing_record_invalid')
            for entry in state['queue']:
                self._check_intent(entry['intent'], state)
                self._receipt(entry['intent'], entry['receipt'], 'reserved')
                if (type(entry.get('release')) is not bool or type(entry.get('microseconds')) is not int
                        or not 0 <= entry['microseconds'] <= HOUR_US or entry['release'] and entry['microseconds'] != 0):
                    raise BillingStateError('billing_record_invalid')
        return record, proof, binding, state

    def _check_intent(self, intent, state):
        if (not isinstance(intent, dict) or set(intent) != {'id', 'account_id', 'workspace_id', 'instance_id', 'cycle_id', 'hour_number', 'resource'}
                or any(intent[key] != state['binding'][key] for key in ('account_id', 'workspace_id', 'instance_id', 'resource'))
                or intent['cycle_id'] != state['cycle_id'] or type(intent['hour_number']) is not int
                or not 0 <= intent['hour_number'] < state['next_hour']):
            raise BillingStateError('billing_record_invalid')
        identifier(intent['id'])

    def _now(self, state):
        value = integer(self.clock())
        if value < state['last_observed_us']:
            raise BillingStateError('billing_clock_reversed')
        state['last_observed_us'] = value
        return value

    def _save(self, record, state):
        record['billing'] = deepcopy(state)
        self.control.save_billing_fields(record, {'billing','billingHistory'})

    def _intent(self, record, state):
        if state['pending'] is None:
            state['pending'] = {key: state['binding'][key] for key in ('account_id', 'workspace_id', 'instance_id', 'resource')}
            state['pending'].update(id=str(uuid4()), cycle_id=state['cycle_id'], hour_number=state['next_hour'])
            state['next_hour'] += 1
            self._save(record, state)
        return deepcopy(state['pending'])

    @staticmethod
    def _receipt(intent, receipt, expected, microseconds=None):
        fields = {'balance_unit','units_per_credit','state','reservation_id','account_id','workspace_id','instance_id',
                  'cycle_id','hour_number','resource','rate_revision','reserved_credit_units','charged_credit_units','measured_microseconds'}
        if (not isinstance(receipt, dict) or set(receipt) not in (fields, fields | {'unmetered'}) or receipt.get('balance_unit') != 'microcredits'
                or receipt.get('units_per_credit') != '1000000' or receipt.get('state') != expected
                or receipt.get('reservation_id') != intent['id']
                or any(receipt.get(key) != intent[key] for key in ('account_id', 'workspace_id', 'instance_id', 'cycle_id', 'hour_number', 'resource'))
                or type(receipt.get('hour_number')) is not int
                or type(receipt.get('rate_revision')) is not int or receipt['rate_revision'] < 1):
            raise BillingUnavailable('billing_response_invalid')
        for key in ('reserved_credit_units', 'charged_credit_units'):
            value = receipt.get(key)
            if key == 'charged_credit_units' and expected == 'reserved' and value is None:
                continue
            if (not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]{0,18}', value)
                    or int(value) > 9223372036854775807):
                raise BillingUnavailable('billing_response_invalid')
        if ('unmetered' in receipt and receipt['unmetered'] is not True
                or receipt.get('unmetered') is True and receipt['reserved_credit_units'] != '0'
                or receipt.get('unmetered') is not True and int(receipt['reserved_credit_units']) <= 0):
            raise BillingUnavailable('billing_response_invalid')
        if expected == 'reserved':
            if receipt.get('charged_credit_units') is not None or receipt.get('measured_microseconds') is not None:
                raise BillingUnavailable('billing_response_invalid')
        elif (receipt.get('measured_microseconds') != str(microseconds)
                or int(receipt['charged_credit_units']) > int(receipt['reserved_credit_units'])
                or expected == 'released' and receipt['charged_credit_units'] != '0'):
            raise BillingUnavailable('billing_response_invalid')

    def _reserve(self, record, state, proof):
        # Reconciliation of an already saved reservation must remain possible
        # without a fresh disk assertion. New reservations pin physical proof
        # before creating their durable intent; a failed reply can safely retry.
        if state['pending'] is None and 'physical_disk' in proof:
            from workspace_disk_observation import publish_disk_observation
            publish_disk_observation(self.client,self.control.configuration['billingControllerId'],record,proof)
        intent = self._intent(record, state)
        self._save(record, state)
        result = self.client.reserve(deepcopy(intent))
        self._receipt(intent, result, 'reserved')
        from workspace_billing_grace_policy import GracePolicies
        selected = GracePolicies(self.control,self.client).read(record['userId'],require_fresh=state['coverage_end'] is None)
        state['pending'] = None
        state['current'] = {'intent': intent, 'receipt': result, 'start': None, 'grace_policy':selected}
        self._save(record, state)

    def _enqueue(self, record, state, now, *, release=False):
        current = state['current']
        if current is None:
            return
        duration = 0 if release else min(HOUR_US, max(0, now-current['start']))
        state['queue'].append({'intent': current['intent'], 'receipt': current['receipt'],
                               'microseconds': duration, 'release': release})
        state['current'] = None
        self._save(record, state)

    def _flush(self, record, state):
        while state['queue']:
            entry = deepcopy(state['queue'][0])
            try:
                result = self.client.finish(entry['intent']['account_id'], entry['intent']['id'], entry['microseconds'], entry['release'])
            except BillingDenied:
                raise BillingUnavailable('billing_settlement_unconfirmed') from None
            self._receipt(entry['intent'], result, 'released' if entry['release'] else 'settled', entry['microseconds'])
            if (any(result[key] != entry['receipt'][key] for key in ('rate_revision', 'reserved_credit_units'))
                    or result.get('unmetered', False) != entry['receipt'].get('unmetered', False)):
                raise BillingUnavailable('billing_response_invalid')
            state['queue'].pop(0)
            self._save(record, state)

    def _uncovered(self, record, state, now):
        end = state['coverage_end']
        if end is None or now < end:
            return
        if not state['outages'] or state['outages'][-1]['end'] is not None:
            state['outages'].append({'id': str(uuid4()), 'start': end, 'deadline': grace_deadline(state),
                'end': None, 'policy':deepcopy(state['coverage_policy'])})
        if now >= state['outages'][-1]['deadline']:
            if not state['drain']: state['drain_reason'] = 'account_service_unavailable'
            state['drain'] = True
        self._save(record, state)

    def _close_gap(self, state, now):
        if state['outages'] and state['outages'][-1]['end'] is None:
            gap = state['outages'][-1]
            gap['end'] = now
            state['operator_microseconds'] += max(0, now-gap['start'])

    def _confirm_running(self, record, state, now):
        if state['coverage_end'] is not None:
            self._uncovered(record, state, now)
            if state['drain']:
                self._enqueue(record, state, now, release=True)
                return
            self._close_gap(state, now)
        state['current']['start'] = now
        state['coverage_end'] = now+HOUR_US
        state['coverage_policy'] = deepcopy(state['current']['grace_policy'])
        state['phase'] = 'running'
        self._save(record, state)

    def authorize_start(self, user):
        from workspace_registration import registered_binding
        with self.control.lock:
            record, proof, binding, state = self._load(user)
            if proof['power'] not in {'deallocated', 'absent'} or not proof['operation_terminal']:
                return {'action': 'wait'}
            if registered_binding(record, proof, self.control.configuration.get('billingControllerId')) is None:
                return {'action': 'wait'}
            if state is None or state['phase'] == 'closed':
                if state is not None:
                    record.setdefault('billingHistory', []).append(deepcopy(state))
                state = {'schemaVersion': 1, 'binding': binding, 'cycle_id': str(uuid4()), 'phase': 'starting',
                         'next_hour': 0, 'pending': None, 'current': None, 'queue': [], 'coverage_end': None,
                         'last_observed_us': integer(self.clock()), 'drain': False, 'drain_reason': None, 'outages': [], 'operator_microseconds': 0,
                         'coverage_policy':None}
                self._save(record, state)
            if state['phase'] != 'starting' or state['queue'] or state['drain']:
                return {'action': 'wait'}
            self._now(state)
            try:
                if state['current'] is None:
                    self._reserve(record, state, proof)
            except BillingDenied:
                state['pending'] = None
                state['phase'] = 'closed'
                self._save(record, state)
                return {'action': 'denied'}
            except BillingUnavailable:
                return {'action': 'wait'}
            intent = state['current']['intent']
            try:
                admission = self.client.admit(user, intent['id'])
                if (not isinstance(admission, dict) or admission.get('admitted') is not True
                        or type(admission.get('hour_number')) is not int or admission != dict(intent, admitted=True)):
                    raise BillingUnavailable('billing_admission_invalid')
            except BillingDenied:
                # The initial observation proved this machine is stopped and
                # no operation is outstanding. Persist release before its RPC.
                state['phase'] = 'stopped'
                state['drain'] = True; state['drain_reason'] = 'funding_denied'
                state['stopped_at'] = state['last_observed_us']
                self._enqueue(record, state, state['last_observed_us'], release=True)
                try:
                    self._flush(record, state)
                except BillingUnavailable:
                    return {'action': 'wait'}
                state['phase'] = 'closed'
                self._save(record, state)
                return {'action': 'denied'}
            except BillingUnavailable:
                self._save(record, state)
                return {'action': 'wait'}
            self._save(record, state)
            return {'action': 'start', 'cycle_id': state['cycle_id']}

    def block_new_work(self, user):
        """Persist confirmed admission refusal without losing an active hold.

        Existing work must drain safely; billing still ends only after verified
        deallocation. This never releases money for a running machine.
        """
        with self.control.lock:
            record, _, _, state = self._load(user)
            if state is not None and state['phase'] != 'closed':
                state['drain'] = True; state['drain_reason'] = 'funding_denied'
                self._save(record, state)

    def tick(self, user, *, failed_start=False):
        if type(failed_start) is not bool:
            raise BillingStateError('billing_observation_invalid')
        with self.control.lock:
            record, proof, _, state = self._load(user)
            if state is None or state['phase'] == 'closed':
                return {'action': 'wait'}
            now = self._now(state)
            if (proof['power'] == 'unknown' or proof['power'] in {'deallocated','absent'} and not proof['operation_terminal']
                    or proof['power'] == 'absent' and state['phase'] == 'running'):
                self._uncovered(record, state, now)
                self._save(record, state)
                return {'action': 'verify', 'allow_new_work': False}
            stopped = proof['power'] in {'deallocated','absent'} and proof['operation_terminal']
            if state['phase'] == 'starting' and stopped and not failed_start:
                self._save(record, state)
                return {'action': 'wait'}
            if stopped:
                if state['phase'] != 'stopped':
                    stop_time = now
                    last = record.get('billingIdleLast') or {}
                    operation = last.get('operation') or {}
                    if (last.get('outcome') == 'deallocated'
                            and (operation.get('binding') or {}).get('cycleId') == state['cycle_id']):
                        from workspace_billing_lifecycle import idle_operation
                        idle_operation(record, operation)
                        stop_time = integer(last.get('observedAtUs'))
                        if stop_time > now or state['current'] and state['current']['start'] is not None and stop_time < state['current']['start']:
                            raise BillingStateError('billing_observation_invalid')
                    state['phase'] = 'stopped'
                    state['stopped_at'] = stop_time
                    self._uncovered(record, state, stop_time)
                    self._close_gap(state, stop_time)
                    self._save(record, state)
                if state['current']:
                    self._enqueue(record, state, state['stopped_at'], release=state['current']['start'] is None)
            elif state['phase'] == 'stopped':
                return {'action': 'verify', 'allow_new_work': False}
            elif state['current'] and state['current']['start'] is None:
                self._confirm_running(record, state, now)
            elif state['current'] and now >= state['coverage_end']:
                self._enqueue(record, state, now)
            try:
                self._flush(record, state)
                now = self._now(state)
                if stopped:
                    if state['pending']:
                        try:
                            self._reserve(record, state, proof)
                        except BillingDenied:
                            state['pending'] = None
                        if state['current']:
                            self._enqueue(record, state, now, release=True)
                            self._flush(record, state)
                    state['phase'] = 'closed'
                    self._save(record, state)
                    return {'action': 'closed'}
                if state['current'] is None:
                    self._uncovered(record, state, now)
                    if not state['drain']:
                        self._reserve(record, state, proof)
                        confirmed = self._now(state)
                        self._confirm_running(record, state, confirmed)
                        self._flush(record, state)
            except BillingDenied:
                state['pending'] = None
                state['drain'] = True; state['drain_reason'] = 'funding_denied'
                self._uncovered(record, state, self._now(state))
            except BillingUnavailable:
                if not stopped:
                    self._uncovered(record, state, self._now(state))
            self._save(record, state)
            if stopped:
                return {'action': 'reconcile', 'allow_new_work': False}
            allowed = not state['drain'] and state['coverage_end'] is not None
            return {'action': 'drain' if state['drain'] else ('continue' if allowed else 'verify'), 'allow_new_work': allowed,
                    'grace_until_us': state['outages'][-1]['deadline'] if state['outages'] and state['outages'][-1]['end'] is None else None}
