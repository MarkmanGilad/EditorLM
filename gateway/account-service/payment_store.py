"""Narrow payment-worker database connection, independent from the website role."""
import re

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict
from psycopg.types.json import Jsonb


class PaymentStoreFault(Exception):
    def __init__(self):
        super().__init__('payment_store_unavailable')


SIGNATURES = [
    'editorlm_payments.settle_invoice(jsonb,uuid,text,uuid,uuid,jsonb,jsonb)',
    'editorlm_payments.contract(jsonb)', 'editorlm_payments.claim(jsonb,uuid)',
    'editorlm_payments.lookup(jsonb,uuid,text,uuid,text,jsonb)',
    'editorlm_payments.recover_checkout(jsonb,uuid,text,uuid,uuid,jsonb,text)',
    'editorlm_payments.settle(jsonb,uuid,text,uuid,uuid,jsonb,text,boolean)',
    'editorlm_payments.finish(jsonb,uuid,text,uuid,text,text)', 'editorlm_payments.periods(jsonb)',
    'editorlm_payments.begin_lifecycle(jsonb,uuid,text,uuid)',
    'editorlm_payments.apply_lifecycle(jsonb,uuid,uuid,jsonb,text)',
    'editorlm_payments.begin_scan(jsonb,uuid)',
    'editorlm_payments.finish_scan(jsonb,uuid,uuid,jsonb)',
    'editorlm_payments.begin_adjustment_scan(jsonb,uuid)',
    'editorlm_payments.finish_adjustment_scan(jsonb,uuid,uuid,jsonb)',
    'editorlm_payments.schedule_rechecks(jsonb)',
    'editorlm_payments.pending_checkout(jsonb,uuid,text,uuid)',
    'editorlm_payments.save_checkout_scan(jsonb,uuid,text,uuid,jsonb,text,text,boolean)',
    'editorlm_payments.heartbeat(jsonb,uuid,boolean)',
    'editorlm_payments.authorize_closure_cancel(jsonb,uuid,uuid,text)',
    'editorlm_payments.upgrade_context(jsonb,uuid,text,uuid,jsonb)',
    'editorlm_payments.settle_upgrade(jsonb,uuid,text,uuid,uuid,jsonb,jsonb,jsonb)',
    'editorlm_payments.addon_context(jsonb,uuid,text,uuid,jsonb)',
    'editorlm_payments.settle_addon(jsonb,uuid,text,uuid,uuid,jsonb,jsonb,jsonb)',
    'editorlm_payments.pending_addon(jsonb,uuid,text,uuid)',
    'editorlm_payments.save_addon_scan(jsonb,uuid,text,uuid,jsonb,jsonb,text)',
    'editorlm_payments.save_addon_nonpayment(jsonb,uuid,text,uuid,jsonb,jsonb,text,jsonb,jsonb)',
    'editorlm_payments.pending_upgrade(jsonb,uuid,text,uuid)',
    'editorlm_payments.save_upgrade_scan(jsonb,uuid,text,uuid,jsonb,jsonb,text)',
    'editorlm_payments.save_upgrade_nonpayment(jsonb,uuid,text,uuid,jsonb,jsonb,text,jsonb,jsonb)',
    'editorlm_payments.record_adjustment(jsonb,uuid,text,uuid,jsonb,text)',
    'editorlm_payments.pending_renewal_change(jsonb,uuid,text,uuid,text)',
    'editorlm_payments.confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text)',
]


class PaymentStore:
    role = 'editorlm_payment_worker'
    schema = 'editorlm_payments'
    signatures = SIGNATURES
    actions = {'contract', 'claim', 'lookup', 'recover_checkout', 'settle', 'settle_invoice', 'finish', 'periods', 'begin_lifecycle',
               'apply_lifecycle', 'begin_scan', 'finish_scan', 'schedule_rechecks', 'pending_checkout', 'save_checkout_scan', 'heartbeat', 'authorize_closure_cancel',
               'upgrade_context', 'settle_upgrade', 'addon_context', 'settle_addon', 'pending_addon', 'save_addon_scan', 'save_addon_nonpayment', 'pending_upgrade', 'save_upgrade_scan', 'save_upgrade_nonpayment', 'record_adjustment',
               'begin_adjustment_scan', 'finish_adjustment_scan', 'pending_renewal_change', 'confirm_renewal_change'}
    def __init__(self, dsn, configuration, *, local_test=False):
        if local_test:
            values = conninfo_to_dict(dsn)
            if (set(values) - {'host', 'port', 'dbname', 'user', 'password', 'sslmode'}
                    or values.get('host') != '127.0.0.1'
                    or not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', values.get('dbname', ''))):
                raise ValueError('disposable_local_database_required')
        else:
            configuration.deployment.validate_database(dsn)
        self.dsn, self.configuration = dsn, configuration
        self.target = configuration.target

    def connection(self):
        return psycopg.connect(self.dsn, connect_timeout=5, options='-c statement_timeout=15000 -c lock_timeout=5000')

    def verify_authority(self):
        with self.connection() as connection:
            valid = connection.execute("""select current_user=session_user
                and pg_has_role(current_user,%s,'USAGE')
                and not has_database_privilege(current_user,current_database(),'CREATE')
                and not exists(select 1 from pg_roles where rolname=current_user
                  and (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls))
                and not exists(select 1 from pg_roles where rolname not in (current_user,%s)
                  and pg_has_role(current_user,oid,'MEMBER'))
                and not exists(select 1 from pg_namespace where nspname in ('public','auth','editorlm_private','editorlm_web','editorlm_payments','editorlm_monitor','editorlm_retention')
                  and has_schema_privilege(current_user,oid,'CREATE'))
                and not has_schema_privilege(current_user,'editorlm_private','USAGE')
                and not has_schema_privilege(current_user,'editorlm_web','USAGE')
                and not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                  where n.nspname in ('public','auth','editorlm_private','editorlm_web','editorlm_payments','editorlm_monitor','editorlm_retention')
                    and c.relkind in ('r','p','v','m','f')
                    and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')
                    and has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
                and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                  where n.nspname in ('public','auth','editorlm_web','editorlm_private','editorlm_payments','editorlm_monitor','editorlm_retention')
                    and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
                    and has_schema_privilege(current_user,n.oid,'USAGE')
                    and has_function_privilege(current_user,p.oid,'EXECUTE') and p.oid::regprocedure::text<>all(%s::text[]))
                and not exists(select 1 from unnest(%s::text[]) required(signature)
                  where to_regprocedure(signature) is null or not has_function_privilege(current_user,to_regprocedure(signature),'EXECUTE'))
                """, (self.role, self.role, self.signatures, self.signatures)).fetchone()
            if valid != (True,):
                raise ValueError('payment_worker_authority_invalid')
        if self.call('contract') != {'target': self.target, 'balance_unit': 'microcredits', 'units_per_credit': '1000000'}:
            raise ValueError('payment_worker_contract_invalid')

    def call(self, action, *args):
        if action not in self.actions:
            raise ValueError('payment_worker_action_invalid')
        values = [Jsonb(self.target)] + [Jsonb(value) if isinstance(value, dict) else value for value in args]
        try:
            with self.connection() as connection:
                statement = sql.SQL('select {}.{}({})').format(
                    sql.Identifier(self.schema), sql.Identifier(action), sql.SQL(',').join(sql.Placeholder() for _ in values))
                result = connection.execute(statement, values).fetchone()[0]
            return result  # A result is visible to the caller only after commit.
        except Exception:
            raise PaymentStoreFault() from None
