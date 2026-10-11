"""MFA review, immutable audit, replay and stale-queue tests on local PostgreSQL."""
import json
from uuid import uuid4

from subscription_upgrade_admin import SubscriptionUpgradeAdmin, review

ADMIN = 'bd000000-0000-4000-8000-000000000001'


def verify_upgrade_admin(db, preparation, owner, event, financial_snapshot):
    def manage(statement, args=(), actor=ADMIN, aal='aal2'):
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",
                       (json.dumps(dict(sub=actor, role='authenticated', aal=aal)),))
            result = db.execute(statement, args).fetchone()[0]
            db.execute('reset role')
            return result

    def rejected(statement, args, expected, **claims):
        try:
            manage(statement, args, **claims)
        except Exception as error:
            assert str(error).splitlines()[0] == expected, str(error)
        else:
            raise AssertionError('operator request unexpectedly accepted')

    list_sql = 'select public.admin_get_editorlm_upgrade_queue(%s,%s,%s)'
    apply_sql = 'select public.admin_recheck_editorlm_upgrade(%s,%s,%s,%s)'
    receipt_sql = 'select public.admin_get_editorlm_upgrade_review_operation(%s,%s,%s,%s)'
    signatures = ['admin_get_editorlm_upgrade_queue(text,integer,integer)',
                  'admin_recheck_editorlm_upgrade(uuid,text,uuid,text)',
                  'admin_get_editorlm_upgrade_review_operation(uuid,text,uuid,text)']
    for role in ('anon', 'authenticated', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
        for signature in signatures:
            allowed = db.execute("select has_function_privilege(%s,%s,'EXECUTE')", (role, 'public.' + signature)).fetchone()[0]
            assert allowed is (role == 'authenticated'), (role, signature)
        assert not db.execute("select has_table_privilege(%s,'editorlm_private.subscription_upgrade_reviews','INSERT,UPDATE,DELETE,SELECT')", (role,)).fetchone()[0]

    args = (preparation, event, str(uuid4()), 'Provider support investigated; request fresh evidence')
    for actor, aal, expected in ((owner, 'aal2', 'admin_required'), (ADMIN, 'aal1', 'admin_mfa_required')):
        for statement, values in ((list_sql, ('sandbox', 0, 50)), (apply_sql, args), (receipt_sql, args)):
            rejected(statement, values, expected, actor=actor, aal=aal)

    class Gateway:
        ledger_unit = 'microcredits'

        def _rpc(self, name, token, values):
            assert token == 'synthetic-admin' and name == 'admin_get_editorlm_upgrade_queue'
            return manage(list_sql, (values['p_environment'], values['p_offset'], values['p_limit']))

    admin = SubscriptionUpgradeAdmin(Gateway())
    listing = admin.list('synthetic-admin', 'sandbox')
    row = next(row for row in listing['rows'] if row['id'] == preparation)
    assert row['event_id'] == event and row['event_state'] == 'attention' and row['review'] is None
    assert admin.list('synthetic-admin', 'live')['total'] == 0
    assert admin.list('synthetic-admin', 'sandbox', 50)['rows'] == []
    assert manage(receipt_sql, args) == {'state': 'not_confirmed'}
    before = financial_snapshot()
    count = db.execute('select count(*) from editorlm_private.payment_events').fetchone()[0]
    db.execute("create function public.fail_upgrade_review_probe() returns trigger language plpgsql as $$ begin raise exception 'synthetic_review_audit_failure'; end $$")
    db.execute('create trigger upgrade_review_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_upgrade_review_probe()')
    try:
        rejected(apply_sql, args, 'synthetic_review_audit_failure')
        assert db.execute('select count(*) from editorlm_private.payment_events').fetchone()[0] == count
        assert db.execute('select count(*) from editorlm_private.subscription_upgrade_reviews where preparation_id=%s', (preparation,)).fetchone()[0] == 0
        assert manage(receipt_sql, args) == {'state': 'not_confirmed'}
        assert next(row for row in admin.list('synthetic-admin', 'sandbox')['rows'] if row['id'] == preparation)['event_id'] == event
    finally:
        db.execute('drop trigger upgrade_review_probe on public.editorlm_admin_audit')
        db.execute('drop function public.fail_upgrade_review_probe()')
    saved = review(manage(apply_sql, args))
    assert saved['outcome'] == 'queued' and saved['previous_event_id'] == event
    assert saved['event_id'] == 'upgrade_admin_' + args[2]
    assert manage(apply_sql, args) == saved
    assert manage(receipt_sql, args) == {'state': 'committed', 'result': saved}
    rejected(apply_sql, (*args[:3], 'Different reason'), 'action_conflict')
    rejected(receipt_sql, (*args[:3], 'Different reason'), 'action_conflict')
    rejected(apply_sql, (preparation, event, str(uuid4()), args[3]), 'upgrade_review_stale')
    row = next(row for row in admin.list('synthetic-admin', 'sandbox')['rows'] if row['id'] == preparation)
    assert row['review'] == saved and row['candidate_id'] is None and row['event_state'] == 'queued'
    duplicate = review(manage(apply_sql, (preparation, saved['event_id'], str(uuid4()), args[3])))
    assert duplicate['outcome'] == 'already_scheduled' and duplicate['event_id'] == saved['event_id']
    assert db.execute('select count(*) from editorlm_private.payment_events').fetchone()[0] == count + 1
    assert financial_snapshot() == before, 'operator changed funding, proof or upgrade state'
    return saved['event_id']
