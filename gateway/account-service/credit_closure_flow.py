"""Durable owner consent. Network uncertainty never replaces an accepted command."""
import copy
from datetime import datetime
from uuid import uuid4

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from cloud_workspace_client import prepare_closure_inventory, execute_closure_step
from credit_closure_gateway import CreditClosureGateway, SCOPES
from secret_records import record_id

PURPOSE = 'credit_closure'
DEFINITE_REJECTIONS = {'closure_inventory_changed', 'closure_balance_changed', 'closure_consent_invalid',
                       'closure_legal_hold', 'administrator_closure_coordination_required',
                       'company_closure_coordination_required'}


class CreditClosureFlow:
    def __init__(self, sessions, gateway):
        self.sessions, self.store, self.clock = sessions, sessions.store, sessions.clock
        self.gateway = CreditClosureGateway(gateway)
        self.deployment = gateway.deployment

    def key(self, context):
        return record_id('credit-closure:' + context.user_id)

    def locked(self, tx, context):
        key = self.key(context)
        # Advisory transaction locking covers first use, when no record exists.
        tx.rate_status(key)
        current = tx.get(PURPOSE, key)
        if current is not None and current.get('account_id') != context.user_id:
            raise BrowserFault('request_not_allowed')
        return current

    def save(self, tx, context, value):
        tx.put(PURPOSE, self.key(context), value, None, account_id=context.user_id)

    def fresh(self, context):
        return {'account_id': context.user_id, 'phase': 'prepare', 'inventory_id': str(uuid4())}

    def limited(self, context):
        with self.store.transaction() as tx:
            allowed = tx.allow(record_id('credit-closure-rate:' + context.user_id), 24, 60)
        if not allowed:
            raise AccountFault('account_rate_limited')

    def view(self, context):
        with self.store.transaction() as tx:
            current = self.locked(tx, context)
        try:
            snapshot = self.gateway.preview(context.access_token)
        except AccountFault as error:
            if current and current['phase'] == 'sending':
                return current
            if error.code != 'closure_inventory_required':
                raise
            snapshot = None
        if snapshot and snapshot['state'] != 'confirmation_required':
            return {'phase': 'result', 'result': snapshot,
                    'automatic': snapshot['state']=='closing' and self.coder_only(context,snapshot['action_id'])}
        with self.store.transaction() as tx:
            current = self.locked(tx, context)
            if current and current['phase'] in ('sending', 'prepare'):
                return current
            if snapshot is None:
                current = self.fresh(context)
            elif not current or current.get('snapshot') != snapshot:
                current = {'account_id': context.user_id, 'phase': 'review',
                           'review_id': str(uuid4()), 'snapshot': snapshot}
            self.save(tx, context, current)
            return current

    def prepare(self, context, inventory_id):
        self.limited(context)
        with self.store.transaction() as tx:
            current = self.locked(tx, context)
            if not current or current['phase'] != 'prepare' or current['inventory_id'] != inventory_id:
                raise BrowserFault('request_not_allowed')
        try:
            receipt = prepare_closure_inventory(context.access_token, context.user_id, inventory_id, deployment=self.deployment)
            snapshot = self.gateway.preview(context.access_token)
            if snapshot['state'] != 'confirmation_required':
                return {'phase': 'result', 'result': snapshot}
            if (snapshot['inventory_id'] != receipt['id'] or snapshot['manifest_sha256'] != receipt['manifest_sha256']
                    or snapshot['manifest']['controller_id'] != receipt['controller_id']
                    or snapshot['manifest']['workspace_id'] != receipt['workspace_id']
                    or snapshot['expires_at'] != receipt['expires_at']
                    or datetime.fromisoformat(snapshot['expires_at'].replace('Z', '+00:00')).timestamp() <= self.clock()):
                raise AccountFault('closure_inventory_changed')
        except AccountFault as error:
            if error.code in ('closure_inventory_changed', 'closure_inventory_required'):
                with self.store.transaction() as tx:
                    if self.locked(tx, context) == current:
                        self.save(tx, context, self.fresh(context))
            raise
        with self.store.transaction() as tx:
            latest = self.locked(tx, context)
            if latest != current:
                # Another request completed the same preparation or accepted
                # consent. Never replace its review or accepted operation.
                return latest
            reviewed = {'account_id': context.user_id, 'phase': 'review',
                        'review_id': str(uuid4()), 'snapshot': snapshot}
            self.save(tx, context, reviewed)
            return reviewed

    def accept(self, context, review_id, scope, reason, confirm, delete_documents):
        self.limited(context)
        if (scope not in SCOPES or confirm != 'yes' or delete_documents != ('yes' if scope == 'delete_documents' else '')
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300
                or any(ord(c) < 32 or ord(c) == 127 for c in reason)):
            raise BrowserFault('request_not_allowed')
        with self.store.transaction() as tx:
            current = self.locked(tx, context)
            if not current or current['phase'] not in ('review', 'sending') or current['review_id'] != review_id:
                raise BrowserFault('request_not_allowed')
            snapshot = current['snapshot']
            command = {'p_action_id': review_id, 'p_inventory_id': snapshot['inventory_id'],
                       'p_manifest_sha256': snapshot['manifest_sha256'], 'p_scope': scope, 'p_reason': reason.strip(),
                       'p_confirmed_credit_units': snapshot['remaining_credit_units'],
                       'p_notice_version': snapshot['notice_version'], 'p_confirm_close': True,
                       'p_confirm_delete_documents': scope == 'delete_documents'}
            if current['phase'] == 'sending':
                if current['command'] != command:
                    raise BrowserFault('request_not_allowed')
            else:
                if datetime.fromisoformat(snapshot['expires_at'].replace('Z', '+00:00')).timestamp() <= self.clock():
                    raise AccountFault('closure_inventory_changed')
                current = current | {'phase': 'sending', 'command': command}
                self.save(tx, context, current)
        return self.execute(context, command)

    def retry(self, context, action_id):
        self.limited(context)
        with self.store.transaction() as tx:
            current = self.locked(tx, context)
            if not current or current['phase'] != 'sending' or current['command']['p_action_id'] != action_id:
                raise BrowserFault('request_not_allowed')
            command = copy.deepcopy(current['command'])
        return self.execute(context, command)

    def execute(self, context, command):
        try:
            result = self.gateway.request(context.access_token, command)
        except AccountFault as error:
            if error.code in DEFINITE_REJECTIONS:
                with self.store.transaction() as tx:
                    current = self.locked(tx, context)
                    if current and current.get('command') == command:
                        tx.delete(PURPOSE, self.key(context))
            raise
        view = {'phase': 'result', 'result': result}
        if result['state'] == 'closing' and self.coder_only(context, command['p_action_id']):
            return self.advance(context, command['p_action_id'])
        return view

    def coder_only(self, context, action_id):
        # The server's saved consent, never a browser flag, enables automatic
        # continuation. Ordinary resource removal keeps its existing UI.
        with self.store.transaction() as tx:
            saved = self.locked(tx, context)
        if not saved or saved.get('phase') != 'sending' or saved.get('command',{}).get('p_action_id') != action_id:
            return False
        manifest = saved['snapshot']['manifest']
        workspace = manifest.get('workspace_id')
        return workspace is not None and manifest.get('resources') == [{'id':workspace,'kind':'workspace'}]

    def advance(self, context, action_id):
        self.limited(context)
        current=self.gateway.preview(context.access_token)
        if current['state']=='confirmation_required' or current['action_id']!=action_id:
            raise BrowserFault('request_not_allowed')
        view={'phase':'result','result':current}
        if current['state']!='closing':return view
        if set(current['blockers'])-{'resource_confirmation_pending'}:return view
        view['automatic'] = self.coder_only(context, action_id)
        # A SQL receipt may have committed before the controller saved its
        # acknowledgement/released its local capacity. Reconcile that exact
        # journal even when SQL already reports no remaining resource blocker.
        outcome=execute_closure_step(context.access_token,context.user_id,current['inventory_id'],
                                    action_id,deployment=self.deployment)
        if outcome.get('recorded') is not True:
            return view|{'execution':outcome['state']}
        # SQL rechecks every blocker under lock; the browser cannot clear one.
        return {'phase':'result','result':self.gateway.finish(context.access_token,current)}
