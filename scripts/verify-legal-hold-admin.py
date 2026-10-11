"""Run only inside the existing disposable localhost credit-retention fixture."""
from datetime import timedelta
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb


def verify(db, account, plan):
    admin, owner, other = account(), account(), account()
    db.execute('insert into public.editorlm_admins(account_id) values(%s)', (admin[0],))
    def one(query, args=()): return db.execute(query, args).fetchone()[0]
    def claims(user, aal='aal2'):
        db.execute("select set_config('request.jwt.claims',%s::jsonb::text,false)",
                   (Jsonb({'sub': user, 'aal': aal, 'role': 'authenticated'}),))
    def rejected(fn, message):
        try:
            with db.transaction(): fn()
        except psycopg.Error as error: assert message in error.diag.message_primary, error.diag.message_primary
        else: raise AssertionError('expected ' + message)
    get = 'select public.admin_get_editorlm_legal_hold(%s)'
    put = 'select public.admin_put_editorlm_legal_hold(%s,%s,%s,%s,%s,%s)'
    review = one('select clock_timestamp()') + timedelta(days=7)
    attempt = (owner[0], Jsonb({'account_id': owner[0], 'hold': None}), str(uuid4()), 'CASE-TEST', review, False)
    claims(admin[0], 'aal1'); db.execute('set role authenticated')
    rejected(lambda: one(get, (owner[0],)), 'admin_mfa_required')
    rejected(lambda: one(put, attempt), 'admin_mfa_required')
    claims(other[0]); rejected(lambda: one(get, (owner[0],)), 'admin_required')
    rejected(lambda: one(put, attempt), 'admin_required')
    db.execute('reset role')
    db.execute('update public.editorlm_admins set enabled=false where account_id=%s', (admin[0],))
    claims(admin[0]); db.execute('set role authenticated')
    rejected(lambda: one(put, attempt), 'admin_required')
    db.execute('reset role')
    db.execute('update public.editorlm_admins set enabled=true where account_id=%s', (admin[0],))
    db.execute('set role authenticated')
    claims(admin[0]); initial = one(get, (owner[0],))
    args = (owner[0], Jsonb(initial), str(uuid4()), 'CASE-LEGAL-123', review, False)
    result = one(put, args)
    assert result['hold']['released_at'] is None and one(put, args) == result
    # The same operation cannot be repurposed to another target or release.
    rejected(lambda: one(put, args[:-1] + (True,)), 'conflict')
    rejected(lambda: one(put, (other[0], *args[1:])), 'conflict')
    rejected(lambda: one(put, (owner[0], Jsonb(initial), str(uuid4()), 'stale', review, False)), 'legal_hold_conflict')
    db.execute('reset role')
    assert 'legal_hold' in plan(owner)['blockers']
    assert one('select count(*) from public.editorlm_legal_holds where account_id=%s', (other[0],)) == 0
    # Balance and grants have not changed and an expired review is not release.
    assert one('select count(*) from public.credit_ledger where account_id=%s', (owner[0],)) == 0
    db.execute("update public.editorlm_legal_holds set created_at=now()-interval '2 days', review_at=now()-interval '1 day' where account_id=%s", (owner[0],))
    assert 'legal_hold' in plan(owner)['blockers']
    for role in ('anon', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
        for signature in ('admin_get_editorlm_legal_hold(uuid)', 'admin_put_editorlm_legal_hold(uuid,jsonb,uuid,text,timestamptz,boolean)'):
            assert one("select has_function_privilege(%s,%s,'execute')", (role, 'public.' + signature)) is False
    db.execute('set role authenticated'); claims(admin[0])
    result = one(get, (owner[0],))
    release = (owner[0], Jsonb(result), str(uuid4()), 'CASE-LEGAL-123 closed; no other holds', None, True)
    receipt = one(put, release)
    assert receipt['hold']['released_at'] is not None and one(put, release) == receipt
    db.execute('reset role')
    assert plan(owner).get('case', {}).get('account_id') == owner[0]
    assert one("select count(*) from public.editorlm_admin_audit where target_id=%s and action in ('set_legal_hold','release_legal_hold')", (owner[0],)) == 2
    print('PASS legal hold MFA/role boundaries, zero-balance preservation, stale confirmation, exact replay, audit and retention coordination')
