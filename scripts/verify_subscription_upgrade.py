"""Upgrade preparation on the disposable paid-worker fixture; no provider I/O."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from fractions import Fraction
import json
from threading import Barrier
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb
from verify_subscription_upgrade_website import verify_upgrade_website
from verify_subscription_upgrade_admin import verify_upgrade_admin


def owner_call(db, owner, statement, args=()):
    with db.transaction():
        db.execute('set local role authenticated')
        db.execute("select set_config('request.jwt.claims',%s,true)",
                   (json.dumps({'sub': owner, 'role': 'authenticated'}),))
        result = db.execute(statement, args).fetchone()[0]
        db.execute('reset role')
        return result


def verify_upgrade_owner_boundary(db, owner, price):
    from subscription_upgrade_gateway import snapshot
    signatures = ['get_editorlm_subscription_upgrade(uuid)', 'get_editorlm_current_subscription_upgrade()', 'prepare_editorlm_subscription_upgrade(uuid,integer,uuid)',
                  'cancel_editorlm_subscription_upgrade(uuid)', 'accept_editorlm_subscription_upgrade(uuid,uuid,text,text,text)']
    for role in ('anon', 'authenticated', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
        for signature in signatures:
            permitted = db.execute("select has_function_privilege(%s,%s,'EXECUTE')", (role, 'public.' + signature)).fetchone()[0]
            assert permitted is (role == 'authenticated'), (role, signature)
        permitted = db.execute("select has_function_privilege(%s,'editorlm_web.subscription_upgrade(jsonb,uuid,uuid,text,jsonb)','EXECUTE')", (role,)).fetchone()[0]
        assert permitted is (role == 'editorlm_account_web'), role
    with db.transaction(force_rollback=True):
        action = str(uuid4())
        statement = 'select public.prepare_editorlm_subscription_upgrade(%s,1,%s)'
        before = db.execute('select count(*) from public.credit_ledger').fetchone()[0]
        value = owner_call(db, owner, statement, (price, action))
        snapshot(value, 'sandbox')
        assert value['id'] == action and value['state'] == 'waiting'
        assert value['money_quote'] is None and value['quote_sha256'] is None
        assert owner_call(db, owner, statement, (price, action)) == value
        other = db.execute('select id from public.editorlm_accounts where id<>%s and status<>%s limit 1', (owner, 'deleted')).fetchone()
        assert other is not None, 'verified alternate account fixture required'
        assert owner_call(db, str(other[0]), 'select public.get_editorlm_subscription_upgrade(%s)', (action,)) is None
        for sql, args, expected in [
                ('select public.cancel_editorlm_subscription_upgrade(%s)', (action,), 'upgrade_not_found'),
                (statement, (price, action), 'upgrade_not_found')]:
            try:
                owner_call(db, str(other[0]), sql, args)
            except psycopg.errors.RaiseException as error:
                assert expected in str(error), str(error)
            else:
                raise AssertionError('foreign owner crossed upgrade boundary')
        try:
            owner_call(db, owner, 'select public.accept_editorlm_subscription_upgrade(%s,%s,%s,%s,%s)',
                       (action, str(uuid4()), 'f'*64, 'purchase-terms-v1', 'purchase-privacy-v1'))
        except psycopg.errors.RaiseException as error:
            assert 'upgrade_consent_invalid' in str(error), str(error)
        else:
            raise AssertionError('owner invented a provider quote')
        db.execute('update public.embedding_service_config set checkout_enabled=false')
        assert owner_call(db, owner, statement, (price, action)) == value
        try:
            owner_call(db, owner, statement, (price, str(uuid4())))
        except psycopg.errors.RaiseException as error:
            assert 'checkout_closed' in str(error), str(error)
        else:
            raise AssertionError('closed checkout admitted upgrade')
        cancelled = owner_call(db, owner, 'select public.cancel_editorlm_subscription_upgrade(%s)', (action,))
        assert cancelled['state'] == 'cancelled'
        assert owner_call(db, owner, 'select public.get_editorlm_subscription_upgrade(%s)', (action,)) == cancelled
        assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == before
    print('PASS authenticated upgrade preparation preserves ownership, exact replay and closed-checkout recovery without provider or financial authority')


def verify_upgrade_preparation(db, context, manage, subscription, definition, track, web_store, purchases):
    owner = context.user_id
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]
    def rejected(statement, args, message):
        try:
            with db.transaction():
                scalar(statement, args)
        except psycopg.errors.RaiseException as error:
            assert message in str(error), str(error)
        else:
            raise AssertionError('expected rejection: ' + message)
    # Independent exact-rational oracle: month lengths, microsecond boundaries,
    # prior deductions and consumption exclude every unrelated credit source.
    start = datetime(2026, 1, 31, 8, 5, 2, 123456, tzinfo=timezone.utc)
    finish = start + timedelta(days=28)
    for nominal, new, used, prior, elapsed in [
            (2000000000, 4000000000, 1000000000, 0, timedelta(days=14)),
            (2000000000, 4000000000, 2000000000, 0, timedelta(days=1)),
            (4000000000, 6000000000, 0, 1933333334, timedelta(0)),
            (0, 1, 0, 0, timedelta(microseconds=1)),
            (999999999999, 1000000000000, 999999999999, 0, timedelta(days=27, seconds=86399, microseconds=999999)),
            (999999999999, 1000000000000, 0, 999999999999, timedelta(days=14, microseconds=1))]:
        result = scalar('select editorlm_private.upgrade_credit_calculation(%s,%s,%s,%s,%s,%s,%s)',
                        (nominal, new, used, prior, start, finish, start + elapsed))
        entitlement = int(Fraction(nominal) * (elapsed // timedelta(microseconds=1)) /
                          ((finish-start) // timedelta(microseconds=1)))
        deducted = max(0, prior + used - entitlement)
        assert result['elapsed_allowance_units'] == str(entitlement), result
        assert result['deduction_units'] == str(deducted) and result['grant_credit_units'] == str(new-deducted), result
    for values in [(10, 9, 0, 0, start), (10, 20, 8, 3, start), (10, 20, 0, 0, finish)]:
        rejected('select editorlm_private.upgrade_credit_calculation(%s,%s,%s,%s,%s,%s,%s)',
                 (*values[:4], start, finish, values[4]), 'upgrade_credit_calculation_invalid')

    plan, price = str(uuid4()), str(uuid4())
    manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'personal','2400','month',1,array[]::text[],true,true,0,%s,%s,'customer','',0)",
           (plan, track, 'Synthetic upgraded plan', str(uuid4()), 'Synthetic upgrade plan'))
    proposal = definition | {'plan_id': plan, 'credits': '2400', 'amount_minor': '2000', 'name': 'Synthetic upgrade'}
    manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
           (price, Jsonb(proposal), str(uuid4()), 'Synthetic upgrade price'))
    observed = {'environment': 'sandbox', 'product_id': 'pro_' + uuid4().hex[:26], 'price_id': 'pri_' + uuid4().hex[:26],
        'product_active': True, 'price_active': True, 'currency': 'USD', 'amount_minor': '2000', 'tax_mode': 'included',
        'billing_cycle': 'month', 'quantity_min': 1, 'quantity_max': 1, 'trial': False}
    scalar('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
           (price, observed['product_id'], observed['price_id'], Jsonb(observed), 'c'*64))
    manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
           (price, str(uuid4()), 'Synthetic upgrade publication'))
    db.execute('update public.embedding_service_config set checkout_enabled=true,provider_paused=false')
    from verify_renewal_change import verify_renewal_change
    verify_renewal_change(db, context, manage, definition, track, price)
    verify_renewal_change(db, context, manage, definition, track, price, cycle='year')
    verify_upgrade_owner_boundary(db, owner, price)
    verify_upgrade_website(db, web_store, purchases, context, subscription, price)
    from verify_renewal_website import verify_renewal_website
    verify_renewal_website(db, web_store, purchases, context, subscription, manage, definition)
    manage("select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,0,%s,%s)",
           (str(uuid4()), 'Synthetic upgrade usage rate'))
    def service(statement, args):
        with db.transaction():
            db.execute('set local role service_role')
            db.execute("select set_config('request.jwt.claims',%s,true)",
                       (json.dumps({'sub': owner, 'role': 'service_role'}),))
            return scalar(statement, args)
    reserve_sql = 'select public.reserve_embedding_request(%s,%s,100000,1,%s)'
    request = str(uuid4())
    reserved = service(reserve_sql, (owner, request, 'a'*64))
    assert reserved['should_execute'], reserved
    action = str(uuid4())
    begin_sql = 'select editorlm_private.begin_subscription_upgrade(%s,%s,%s,%s,1,%s)'
    begin_args = (owner, 'sandbox', subscription['id'], price, action)
    before = scalar('select count(*) from public.credit_ledger')
    first = scalar(begin_sql, begin_args)
    assert first['state'] == 'waiting' and scalar(begin_sql, begin_args) == first
    quote_sql = 'select editorlm_private.prepare_subscription_upgrade_quote(%s,%s)'
    assert scalar(quote_sql, (owner, action)) == {'state': 'waiting'}
    rejected(begin_sql, begin_args[:-1] + (str(uuid4()),), 'upgrade_already_pending')
    rejected(begin_sql, (str(uuid4()), *begin_args[1:]), 'upgrade_action_conflict')
    try:
        service(reserve_sql, (owner, str(uuid4()), 'a'*64))
    except psycopg.errors.RaiseException as error:
        assert 'subscription_change_pending' in str(error)
    else:
        raise AssertionError('new work consumed the allocation being closed')
    assert scalar('select count(*) from public.credit_ledger') == before
    assert service('select public.begin_embedding_dispatch(%s,%s,%s)', (owner, request, reserved['attempt_id']))
    service("select public.complete_embedding_request(%s,%s,%s,70000,'measured')", (owner, request, reserved['attempt_id']))
    before = scalar('select count(*) from public.credit_ledger')
    db.execute("create function public.reject_upgrade_quote_probe() returns trigger language plpgsql as $$ "
               "begin if new.state='quoted' then raise exception 'synthetic upgrade quote rollback'; end if; return new; end $$")
    db.execute('create trigger reject_upgrade_quote_probe before update on editorlm_private.subscription_upgrade_preparations '
               'for each row execute function public.reject_upgrade_quote_probe()')
    try:
        rejected(quote_sql, (owner, action), 'synthetic upgrade quote rollback')
        assert scalar('select state from editorlm_private.subscription_upgrade_preparations where id=%s', (action,)) == 'waiting'
        assert scalar('select count(*) from public.credit_ledger') == before
    finally:
        db.execute('drop trigger reject_upgrade_quote_probe on editorlm_private.subscription_upgrade_preparations')
        db.execute('drop function public.reject_upgrade_quote_probe()')
    quote = scalar(quote_sql, (owner, action))
    assert quote['state'] == 'quoted' and quote['used_credit_units'] == '700000', quote
    assert quote['old_credit_units'] == '1200000000' and quote['new_credit_units'] == '2400000000', quote
    assert scalar(quote_sql, (owner, action)) == quote, 'replay changed the pinned calculation time'
    assert scalar('select count(*) from public.credit_ledger') == before, 'preparation posted financial entries'
    rejected(quote_sql, (str(uuid4()), action), 'upgrade_not_found')
    db.execute('update editorlm_private.payment_subscriptions set state=state where subscription_id=%s', (subscription['id'],))
    rejected(quote_sql, (owner, action), 'upgrade_subscription_changed')
    cancel_sql = 'select editorlm_private.cancel_subscription_upgrade(%s,%s)'
    assert scalar(cancel_sql, (owner, action))['state'] == 'cancelled'
    assert scalar(cancel_sql, (owner, action))['state'] == 'cancelled'
    new_request = str(uuid4())
    again = service(reserve_sql, (owner, new_request, 'b'*64))
    assert again['should_execute'], again
    service('select public.release_embedding_request(%s,%s,%s)', (owner, new_request, again['attempt_id']))
    # Independent connections race for the same account: one preparation wins.
    barrier = Barrier(2)
    def race(_):
        candidate = str(uuid4())
        with psycopg.connect(db.info.dsn, autocommit=True, connect_timeout=15) as other:
            barrier.wait(timeout=15)
            try:
                return other.execute(begin_sql, begin_args[:-1] + (candidate,)).fetchone()[0]
            except psycopg.errors.RaiseException as error:
                assert 'upgrade_already_pending' in str(error)
                return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(race, range(2)))
    winners = [result for result in outcomes if result is not None]
    assert len(winners) == 1, outcomes
    scalar(cancel_sql, (owner, winners[0]['id']))
    verify_preview_and_consent(db, owner, subscription, begin_sql, begin_args, scalar, rejected, cancel_sql, service, reserve_sql, manage)
    verify_upgrade_dispatch_transport(db, owner, subscription, begin_sql, begin_args, scalar)
    # Expiration unblocks spending without relying on a worker, a successful
    # polling request, or a user remembering to cancel an abandoned quote.
    manage('select public.admin_put_editorlm_purchase_policy(%s,1,1,%s,%s,%s,%s)',
           ('sandbox', 'purchase-terms-v1', 'purchase-privacy-v1', str(uuid4()), 'Synthetic short quote lifetime'))
    expiring = str(uuid4())
    scalar(begin_sql, begin_args[:-1] + (expiring,))
    scalar('select pg_sleep(1.1)')
    after_expiry = str(uuid4())
    available = service(reserve_sql, (owner, after_expiry, 'c'*64))
    assert available['should_execute'], available
    service('select public.release_embedding_request(%s,%s,%s)', (owner, after_expiry, available['attempt_id']))
    assert scalar(quote_sql, (owner, expiring)) == {'state': 'expired'}
    manage('select public.admin_put_editorlm_purchase_policy(%s,2,600,%s,%s,%s,%s)',
           ('sandbox', 'purchase-terms-v1', 'purchase-privacy-v1', str(uuid4()), 'Restore synthetic quote lifetime'))
    stop_action = str(uuid4())
    scalar(begin_sql, begin_args[:-1] + (stop_action,))
    db.execute('update public.embedding_service_config set checkout_enabled=false')
    rejected(quote_sql, (owner, stop_action), 'checkout_closed')
    assert scalar(cancel_sql, (owner, stop_action))['state'] == 'cancelled'
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        for signature in ('begin_subscription_upgrade(uuid,text,text,uuid,integer,uuid)',
                          'subscription_upgrade_preview_context(uuid,uuid)',
                          'record_subscription_upgrade_offer(uuid,uuid,jsonb,text)',
                          'accept_subscription_upgrade(uuid,uuid,uuid,text,text,text)',
                          'authorize_subscription_upgrade_send(uuid,uuid,uuid,uuid,jsonb,text)',
                          'record_subscription_upgrade_send(uuid,uuid,uuid,uuid,text,text)',
                          'subscription_upgrade_send_context(uuid,uuid)',
                          'record_subscription_upgrade_payment(uuid,uuid,jsonb,jsonb)',
                          'settle_subscription_upgrade(uuid,uuid)'):
            assert scalar("select has_function_privilege(%s,%s,'EXECUTE')",
                          (role, 'editorlm_private.' + signature)) is False
        assert not scalar("select has_table_privilege(%s,'editorlm_private.subscription_upgrade_payments','SELECT')", (role,))
    scalar('select editorlm_private.assert_credit_funding(%s)', (owner,))
    print('PASS upgrade preparation drains actual holds, pins exact deduction, rejects races, rolls back failed quotes and releases abandoned work without charging')


def synthetic_upgrade_preview(context, subscription):
    from copy import deepcopy
    from paddle_payment import timestamp, iso
    from paddle_upgrade import month_boundary
    from test_paddle_upgrade import fixture
    _, _, preview = fixture()
    preview.update(deepcopy(subscription))
    preview.pop('id')
    preview.update(status='active', paused_at=None, canceled_at=None, scheduled_change=None, next_billed_at=context['next_billed_at'])
    preview['current_billing_period']['ends_at'] = context['next_billed_at']
    preview['items'][0]['price'].update(id=context['offer']['provider_price_id'], product_id=context['offer']['product_id'],
                                      unit_price={'amount': '2000', 'currency_code': 'USD'})
    now = timestamp(context['quote']['calculated_at'])
    old_start, old_end = (timestamp(context['old_billing_period'][key]) for key in ('starts_at', 'ends_at'))
    duration = (old_end-old_start) // timedelta(microseconds=1)
    remaining = (old_end-now) // timedelta(microseconds=1)
    credit = 1000 * remaining // duration
    immediate = preview['immediate_transaction']
    immediate['billing_period'] = {'starts_at': iso(now), 'ends_at': context['next_billed_at']}
    immediate['details']['totals'].update(credit=str(credit), grand_total=str(2000-credit), balance=str(2000-credit))
    for details in (immediate['details'], preview['recurring_transaction_details'], preview['next_transaction']['details']):
        details['line_items'][0].update(price_id=context['offer']['provider_price_id'],
                                       product={'id': context['offer']['product_id']})
    immediate['details']['line_items'][0]['proration']['billing_period'] = deepcopy(immediate['billing_period'])
    adjustment = immediate['adjustments'][0]
    adjustment['transaction_id'] = context['old_transaction_id']
    adjustment['items'][0]['item_id'] = context['old_line_id']
    adjustment['items'][0]['proration']['billing_period'] = {'starts_at': iso(now), 'ends_at': iso(old_end)}
    adjustment['items'][0]['totals'].update(subtotal=str(credit), tax='0', total=str(credit))
    adjustment['totals'].update(subtotal=str(credit), tax='0', total=str(credit))
    preview['update_summary']['credit']['amount'] = str(-credit)
    preview['update_summary']['result']['amount'] = str(2000-credit)
    preview['next_transaction']['billing_period'] = {'starts_at': context['next_billed_at'], 'ends_at': iso(month_boundary(now, 2))}
    return preview


def verify_preview_and_consent(db, owner, subscription, begin_sql, begin_args, scalar, rejected, cancel_sql, service, reserve_sql, manage):
    from copy import deepcopy
    import httpx
    from account_deployment import AccountDeployment
    from paddle_api import PaddleAPI, PaddleConfiguration
    from paddle_upgrade import preview_upgrade
    from test_paddle_api import KEY
    action = str(uuid4())
    scalar(begin_sql, begin_args[:-1] + (action,))
    context = scalar('select editorlm_private.subscription_upgrade_preview_context(%s,%s)', (owner, action))
    preview = synthetic_upgrade_preview(context, subscription)
    calls = []
    def provider(request):
        calls.append((request.method, request.url.path))
        if request.method == 'GET':
            return httpx.Response(200, json={'data': deepcopy(subscription) | {'status': 'active'}})
        assert request.method == 'PATCH' and request.url.path.endswith('/preview')
        return httpx.Response(200, json={'data': preview})
    target = context['target']
    deployment = AccountDeployment('credits-new-azure', target['project_ref'], target['account_origin'], 'microcredits')
    api = PaddleAPI(PaddleConfiguration(deployment, 'sandbox', KEY), transport=httpx.MockTransport(provider))
    try:
        projection, evidence = preview_upgrade(api, context)
    finally:
        api.close()
    assert len(calls) == 2 and all(method != 'POST' for method, _ in calls)
    before = scalar('select count(*) from public.credit_ledger')
    offer_sql = 'select editorlm_private.record_subscription_upgrade_offer(%s,%s,%s,%s)'
    receipt = scalar(offer_sql, (owner, action, Jsonb(projection), evidence))
    assert scalar(offer_sql, (owner, action, Jsonb(projection), 'd'*64)) == receipt, 'lost offer commit did not recover'
    rejected(offer_sql, (owner, action, Jsonb(projection | {'due_minor': '0'}), evidence), 'upgrade_preview_mismatch')
    consent = str(uuid4())
    accept_sql = 'select editorlm_private.accept_subscription_upgrade(%s,%s,%s,%s,%s,%s)'
    args = (owner, action, consent, receipt['quote_sha256'], 'purchase-terms-v1', 'purchase-privacy-v1')
    # Owner consent cannot manufacture preview evidence, send or allocate.
    from subscription_upgrade_gateway import snapshot as owner_snapshot
    with db.transaction(force_rollback=True):
        visible = owner_call(db, owner, 'select public.get_editorlm_subscription_upgrade(%s)', (action,))
        owner_snapshot(visible, 'sandbox')
        assert visible['state'] == 'quoted' and visible['quote_sha256'] == receipt['quote_sha256']
        accepted = owner_call(db, owner, 'select public.accept_editorlm_subscription_upgrade(%s,%s,%s,%s,%s)', args[1:])
        assert accepted['state'] == 'accepted' and accepted['consent_action_id'] == consent
        owner_snapshot(accepted, 'sandbox')
        assert owner_call(db, owner, 'select public.accept_editorlm_subscription_upgrade(%s,%s,%s,%s,%s)', args[1:]) == accepted
        assert scalar('select count(*) from public.credit_ledger') == before
        assert scalar('select count(*) from editorlm_private.subscription_upgrade_sends where preparation_id=%s', (action,)) == 0
    rejected(accept_sql, (*args[:3], 'f'*64, *args[4:]), 'upgrade_consent_invalid')
    rejected(accept_sql, (*args[:4], 'wrong-terms', args[5]), 'upgrade_consent_invalid')
    db.execute("create function public.reject_upgrade_consent_probe() returns trigger language plpgsql as $$ "
               "begin if new.state='accepted' then raise exception 'synthetic upgrade consent rollback'; end if; return new; end $$")
    db.execute('create trigger reject_upgrade_consent_probe before update on editorlm_private.subscription_upgrade_preparations '
               'for each row execute function public.reject_upgrade_consent_probe()')
    try:
        rejected(accept_sql, args, 'synthetic upgrade consent rollback')
        assert scalar('select count(*) from editorlm_private.subscription_upgrade_consents where preparation_id=%s', (action,)) == 0
    finally:
        db.execute('drop trigger reject_upgrade_consent_probe on editorlm_private.subscription_upgrade_preparations')
        db.execute('drop function public.reject_upgrade_consent_probe()')
    accepted = scalar(accept_sql, args)
    assert scalar(accept_sql, args) == accepted, 'lost consent commit did not recover'
    rejected(accept_sql, (owner, action, str(uuid4()), *args[3:]), 'upgrade_consent_conflict')
    assert scalar('select state from editorlm_private.subscription_upgrade_preparations where id=%s', (action,)) == 'accepted'
    # Accepting the displayed offer keeps the allocation frozen; it neither
    # consumes credits nor authorizes the provider mutation.
    try:
        service(reserve_sql, (owner, str(uuid4()), 'a'*64))
    except psycopg.errors.RaiseException as error:
        assert 'subscription_change_pending' in str(error)
    else:
        raise AssertionError('accepted preparation released the pinned allocation')
    for table in ('subscription_upgrade_offers', 'subscription_upgrade_consents'):
        for mutation in ('update editorlm_private.' + table + ' set preparation_id=preparation_id where preparation_id=%s',
                         'delete from editorlm_private.' + table + ' where preparation_id=%s'):
            rejected(mutation, (action,), 'payment_evidence_immutable')
    assert scalar('select count(*) from public.credit_ledger') == before
    verify_upgrade_send_barrier(db, owner, action, context, projection, evidence, scalar, rejected,
                                service, reserve_sql, begin_sql, begin_args, cancel_sql, manage)
    scalar(cancel_sql, (owner, action))
    assert scalar(accept_sql, args) == accepted, 'closed send deleted historical consent'
    assert scalar('select state from editorlm_private.subscription_upgrade_preparations where id=%s', (action,)) == 'rejected'
    print('PASS real SQL quote context and synthetic Paddle preview bind immutable money and credit terms to recoverable consent without sending payment')


def verify_upgrade_send_barrier(db, owner, action, context, projection, evidence, scalar, rejected,
                                service, reserve_sql, begin_sql, begin_args, cancel_sql, manage):
    """Real private SQL only: no provider update or financial grant is performed."""
    from paddle_payment import iso
    authorize = 'select editorlm_private.authorize_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)'
    finish = 'select editorlm_private.record_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)'
    recover = 'select editorlm_private.subscription_upgrade_send_context(%s,%s)'
    worker, dispatch = str(uuid4()), str(uuid4())
    parameters = (owner, action, worker, dispatch, Jsonb(projection), evidence)
    rejected(authorize, (str(uuid4()), *parameters[1:]), 'upgrade_not_found')
    rejected(authorize, (*parameters[:4], Jsonb(projection | {'due_minor': '999'}), evidence), 'upgrade_preview_changed')
    rejected(authorize, (*parameters[:4], Jsonb(projection | {'effective_at': '2000-01-01T00:00:00Z'}), evidence), 'upgrade_preview_stale')
    before = scalar('select count(*) from public.credit_ledger')
    db.execute("create function public.reject_upgrade_send_probe() returns trigger language plpgsql as $$ "
               "begin if new.state='dispatching' then raise exception 'synthetic upgrade send rollback'; end if; return new; end $$")
    db.execute('create trigger reject_upgrade_send_probe before update on editorlm_private.subscription_upgrade_preparations '
               'for each row execute function public.reject_upgrade_send_probe()')
    try:
        rejected(authorize, parameters, 'synthetic upgrade send rollback')
        assert scalar('select count(*) from editorlm_private.subscription_upgrade_sends where preparation_id=%s', (action,)) == 0
    finally:
        db.execute('drop trigger reject_upgrade_send_probe on editorlm_private.subscription_upgrade_preparations')
        db.execute('drop function public.reject_upgrade_send_probe()')

    class ProbeRollback(Exception):
        pass

    for outcome, expected in [('unknown','uncertain'), ('observed','observed'), ('rejected','rejected'), ('not_sent','rejected')]:
        try:
            with db.transaction():
                permit = scalar(authorize, parameters)
                assert permit['should_send'] is True and 0 <= permit['valid_for_seconds'] <= 30
                assert permit['request']['items'] == [{'price_id': context['offer']['provider_price_id'], 'quantity': 1}]
                assert permit['request']['next_billed_at'] == context['next_billed_at']
                assert permit['request']['proration_billing_mode'] == 'prorated_immediately'
                assert permit['request']['on_payment_failure'] == 'prevent_change'
                assert permit['request']['custom_data']['editorlm_upgrade_id'] == action
                assert permit['request']['custom_data']['editorlm_upgrade_dispatch_id'] == dispatch
                assert scalar(authorize, parameters)['should_send'] is False, 'lost authorization reply granted another send'
                assert scalar(authorize, (*parameters[:2], str(uuid4()), str(uuid4()), *parameters[4:]))['should_send'] is False
                rejected(finish, (owner, action, str(uuid4()), dispatch, outcome, 'e'*64), 'upgrade_send_not_authorized')
                receipt = scalar(finish, (owner, action, worker, dispatch, outcome, 'e'*64))
                assert scalar(finish, (owner, action, worker, dispatch, outcome, 'e'*64)) == receipt
                rejected(finish, (owner, action, worker, dispatch, outcome, 'f'*64), 'upgrade_send_result_conflict')
                state = scalar(recover, (owner, action))
                assert state['state'] == expected and state['should_send'] is False
                assert state['request'] == permit['request'] and state['result'] == receipt
                for table in ('subscription_upgrade_sends','subscription_upgrade_send_results'):
                    rejected('delete from editorlm_private.' + table, (), 'payment_evidence_immutable')
                if outcome in ('unknown','observed'):
                    verify_upgrade_payment_receipt(db, owner, state, scalar, rejected)
                    assert scalar(cancel_sql, (owner, action))['state'] == expected
                    rejected(begin_sql, begin_args[:-1] + (str(uuid4()),), 'upgrade_already_pending')
                    db.execute('update public.embedding_service_config set checkout_enabled=false')
                    assert scalar(recover, (owner, action))['state'] == expected
                    # A normal preparation poll cannot expire an unresolved send.
                    assert scalar('select editorlm_private.prepare_subscription_upgrade_quote(%s,%s)', (owner, action)) == {'state': expected}
                    scalar('select editorlm_monitor.refresh(%s)', (Jsonb(context['target']),))
                    assert scalar("select exists(select 1 from editorlm_private.payment_alert_conditions where account_id=%s "
                                  "and code='upgrade_reconciliation_pending' and active)", (owner,))
                    verify_upgrade_closure_barrier(db, owner, context['target'], scalar)
                assert scalar('select count(*) from public.credit_ledger') == before
                raise ProbeRollback()
        except ProbeRollback:
            pass
    # Let a real, short-lived quote expire AFTER authorization. Immutable
    # timestamps and production clock functions remain enabled throughout.
    try:
        with db.transaction():
            scalar(cancel_sql, (owner, action))
            revision = scalar("select revision from editorlm_private.purchase_policies where environment='sandbox'")
            manage('select public.admin_put_editorlm_purchase_policy(%s,%s,2,%s,%s,%s,%s)',
                   ('sandbox', revision, 'purchase-terms-v1', 'purchase-privacy-v1', str(uuid4()), 'Synthetic pending send expiry'))
            db.execute('reset role')  # Nested savepoint does not end SET LOCAL.
            expiring = str(uuid4())
            scalar(begin_sql, begin_args[:-1] + (expiring,))
            short = scalar('select editorlm_private.subscription_upgrade_preview_context(%s,%s)', (owner, expiring))
            fresh = projection | {'effective_at': iso(scalar('select clock_timestamp()')), 'next_billed_at': short['next_billed_at']}
            offer = scalar('select editorlm_private.record_subscription_upgrade_offer(%s,%s,%s,%s)', (owner, expiring, Jsonb(fresh), evidence))
            scalar('select editorlm_private.accept_subscription_upgrade(%s,%s,%s,%s,%s,%s)',
                   (owner, expiring, str(uuid4()), offer['quote_sha256'], 'purchase-terms-v1', 'purchase-privacy-v1'))
            scalar(authorize, (owner, expiring, worker, dispatch, Jsonb(fresh), evidence))
            scalar('select pg_sleep(2.1)')
            assert scalar('select editorlm_private.prepare_subscription_upgrade_quote(%s,%s)', (owner, expiring)) == {'state': 'dispatching'}
            assert scalar(cancel_sql, (owner, expiring))['state'] == 'dispatching'
            rejected(begin_sql, begin_args[:-1] + (str(uuid4()),), 'upgrade_already_pending')
            try:
                service(reserve_sql, (owner, str(uuid4()), 'a'*64))
            except psycopg.errors.RaiseException as error:
                assert 'subscription_change_pending' in str(error)
            else:
                raise AssertionError('expired quote released an authorized send')
            scalar('select editorlm_monitor.refresh(%s)', (Jsonb(context['target']),))
            assert scalar("select exists(select 1 from editorlm_private.payment_alert_conditions where account_id=%s "
                          "and code='upgrade_reconciliation_pending' and active)", (owner,))
            scalar(finish, (owner, expiring, worker, dispatch, 'unknown', 'e'*64))
            assert scalar(recover, (owner, expiring))['state'] == 'uncertain'
            assert scalar(cancel_sql, (owner, expiring))['state'] == 'uncertain'
            raise ProbeRollback()
    except ProbeRollback:
        pass
    # Two independent committed callers compete for the same accepted action.
    barrier = Barrier(2)
    def race(_):
        with psycopg.connect(db.info.dsn, autocommit=True, connect_timeout=15) as other:
            worker_, dispatch_ = str(uuid4()), str(uuid4())
            barrier.wait(timeout=15)
            return other.execute(authorize, (owner, action, worker_, dispatch_, Jsonb(projection), evidence)).fetchone()[0]
    with ThreadPoolExecutor(max_workers=2) as pool:
        permissions = list(pool.map(race, range(2)))
    winners = [value for value in permissions if value['should_send']]
    assert len(winners) == 1 and all(value['dispatch_id'] == winners[0]['dispatch_id'] for value in permissions), permissions
    winner = winners[0]
    # This fixture deliberately did not issue HTTP. Only the actual authorized
    # caller can report that fact; unknown outcomes above cannot be reclassified.
    scalar(finish, (owner, action, winner['worker_id'], winner['dispatch_id'], 'not_sent', 'a'*64))
    assert scalar('select count(*) from public.credit_ledger') == before
    print('PASS upgrade send permission and outcome receipts survive lost replies, serialize concurrent callers, block closure and retain funding barriers after real quote expiry')


def verify_upgrade_payment_receipt(db, owner, permit, scalar, rejected):
    from copy import deepcopy
    from urllib.parse import parse_qs
    import httpx
    from account_deployment import AccountDeployment
    from paddle_api import PaddleAPI, PaddleConfiguration
    from paddle_payment import iso
    from paddle_upgrade_payment import upgrade_payment_observation, read_upgrade_payment
    from test_paddle_api import KEY
    from test_paddle_upgrade_payment import paid_fixture
    context, approved = permit['context'], permit['preview_projection']
    _, transaction, sub, old, new = paid_fixture()
    now = iso(scalar('select clock_timestamp()'))
    price = sub['items'][0]['price']
    price.update(id=context['offer']['provider_price_id'], product_id=context['offer']['product_id'],
                 unit_price={'amount': context['offer']['amount_minor'], 'currency_code': 'USD'})
    sub.update(id=context['intent']['subscription_id'], customer_id=context['intent']['customer_id'],
               custom_data=deepcopy(permit['request']['custom_data']), first_billed_at=context['intent']['anchor'],
               next_billed_at=context['next_billed_at'],
               current_billing_period={'starts_at': context['old_billing_period']['starts_at'], 'ends_at': context['next_billed_at']})
    transaction.update(id='txn_'+uuid4().hex[:26], customer_id=sub['customer_id'], subscription_id=sub['id'], custom_data=deepcopy(sub['custom_data']),
        created_at=now, updated_at=now, billed_at=now, billing_period={'starts_at': now, 'ends_at': context['next_billed_at']})
    line = transaction['details']['line_items'][0]
    line.update(price_id=price['id'], product={'id': price['product_id']})
    line['proration']['billing_period'] = deepcopy(transaction['billing_period'])
    transaction['items'][0].update(price=deepcopy(price), proration=deepcopy(line['proration']))
    transaction['details']['totals'].update(credit=approved['old_credit_minor'], grand_total=approved['due_minor'])
    transaction['payments'][0].update(amount=approved['due_minor'], captured_at=now)
    old[0].update(transaction_id=context['old_transaction_id'], customer_id=sub['customer_id'], subscription_id=sub['id'], created_at=now)
    old[0]['items'][0].update(item_id=context['old_line_id'],
        totals={'subtotal': approved['old_credit_minor'], 'tax': '0', 'total': approved['old_credit_minor']})
    old[0]['items'][0]['proration']['billing_period'] = {'starts_at': now, 'ends_at': context['old_billing_period']['ends_at']}
    old[0]['totals'].update(old[0]['items'][0]['totals'])
    expected = upgrade_payment_observation(permit, transaction, sub, old, new)
    calls = []
    def provider(request):
        calls.append(request)
        assert request.method == 'GET'
        if request.url.path == '/transactions/'+transaction['id']:
            return httpx.Response(200, json={'data': transaction})
        if request.url.path == '/subscriptions/'+sub['id']:
            return httpx.Response(200, json={'data': sub})
        assert request.url.path == '/adjustments'
        identifiers = parse_qs(request.url.query.decode())['transaction_id']
        assert identifiers in ([context['old_transaction_id']], [transaction['id']])
        return httpx.Response(200, json={'data': old if identifiers == [context['old_transaction_id']] else new,
            'meta': {'pagination': {'has_more': False, 'per_page': 30, 'next': ''}}})
    target = context['target']
    api = PaddleAPI(PaddleConfiguration(AccountDeployment('credits-new-azure', target['project_ref'], target['account_origin'], 'microcredits'),
                                       'sandbox', KEY), transport=httpx.MockTransport(provider))
    try:
        projection, evidence = read_upgrade_payment(api, permit, transaction['id'])
    finally:
        api.close()
    assert projection == expected and len(calls) == len(evidence) == 4
    statement = 'select editorlm_private.record_subscription_upgrade_payment(%s,%s,%s,%s)'
    arguments = (owner, context['id'], Jsonb(projection), Jsonb(evidence))
    before = scalar('select count(*) from public.credit_ledger')
    rejected(statement, (str(uuid4()), *arguments[1:]), 'upgrade_not_found')
    for field, value in [('due_minor', '0'), ('quote_sha256', 'f'*64), ('dispatch_id', str(uuid4()))]:
        rejected(statement, (*arguments[:2], Jsonb(projection | {field: value}), arguments[3]), 'upgrade_payment_terms_changed')
    rejected(statement, (*arguments[:3], Jsonb(['not-provider-evidence']*4)), 'upgrade_payment_invalid')
    rejected(statement, (*arguments[:2], Jsonb(projection | {'paid_start': context['old_billing_period']['starts_at']}), arguments[3]),
             'upgrade_payment_period_invalid')
    db.execute("create function public.reject_upgrade_payment_probe() returns trigger language plpgsql as $$ "
               "begin raise exception 'synthetic payment receipt rollback'; end $$")
    db.execute('create trigger reject_upgrade_payment_probe after insert on editorlm_private.subscription_upgrade_payments '
               'for each row execute function public.reject_upgrade_payment_probe()')
    try:
        rejected(statement, arguments, 'synthetic payment receipt rollback')
        assert scalar('select count(*) from editorlm_private.subscription_upgrade_payments where preparation_id=%s', (context['id'],)) == 0
    finally:
        db.execute('drop trigger reject_upgrade_payment_probe on editorlm_private.subscription_upgrade_payments')
        db.execute('drop function public.reject_upgrade_payment_probe()')
    verify_upgrade_event_worker(db, permit, transaction, sub, old, new, scalar, rejected)
    receipt = scalar(statement, arguments)
    assert scalar(statement, (*arguments[:3], Jsonb(['e'*64]*4))) == receipt, 'lost payment receipt did not recover'
    rejected(statement, (*arguments[:2], Jsonb(projection | {'invoice_id': 'different'}), arguments[3]), 'upgrade_payment_conflict')
    for mutation in ('update editorlm_private.subscription_upgrade_payments set projection=projection',
                     'delete from editorlm_private.subscription_upgrade_payments',
                     'truncate editorlm_private.subscription_upgrade_payments cascade'):
        rejected(mutation, (), 'payment_evidence_immutable')
    assert scalar('select count(*) from public.credit_ledger') == before
    assert scalar('select state from editorlm_private.subscription_upgrade_preparations where id=%s', (context['id'],)) == permit['state']
    verify_upgrade_settlement(db, owner, context['id'], scalar, rejected, sub)
    print('PASS authoritative synthetic upgrade GETs persist one immutable SQL financial receipt, recover lost replies and retain the allocation barrier without granting credits')


def verify_upgrade_event_worker(db, permission, transaction, subscription, old_adjustments, new_adjustments, scalar, rejected):
    from copy import deepcopy
    from urllib.parse import parse_qs
    import httpx
    from psycopg import sql
    from account_deployment import AccountDeployment
    from paddle_api import PaddleAPI, PaddleConfiguration
    from payment_store import PaymentStoreFault
    from payment_worker import PaymentWorker
    from test_paddle_api import KEY
    target=permission['context']['target']
    action=permission['preparation_id']
    owner=permission['context']['intent']['account_id']
    class RollbackProbe(Exception):
        pass
    class Store:
        def __init__(self):
            self.target=target; self.job=None; self.calls=[]; self.last_error=None
        def call(self, method, *arguments):
            self.calls.append((method,deepcopy(arguments)))
            if method=='claim':
                job,self.job=self.job,None
                return job
            assert method in ('upgrade_context','settle_upgrade','finish','schedule_rechecks','pending_upgrade','save_upgrade_scan','save_upgrade_nonpayment'),method
            try:
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    values=[Jsonb(target)]+[Jsonb(arg) if isinstance(arg,(dict,list)) else arg for arg in arguments]
                    statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),
                        sql.SQL(',').join(sql.Placeholder() for _ in values))
                    return db.execute(statement,values).fetchone()[0]
            except Exception as error:
                self.last_error=str(error)
                raise PaymentStoreFault() from None
            finally:
                db.execute('reset role')
    store=Store()
    identity_only=False
    scan_mode=None
    requests=[]
    def provider(request):
        requests.append(request)
        assert request.method=='GET'
        if request.url.path=='/transactions':
            assert scan_mode is not None
            assert request.url.params['customer_id']==transaction['customer_id']
            assert request.url.params['subscription_id']==transaction['subscription_id']
            assert request.url.params['origin']=='subscription_update' and 'status' not in request.url.params
            items=[] if scan_mode=='empty' else [transaction]
            if scan_mode=='conflict': items=items+[transaction|{'id':'txn_'+'z'*26}]
            return httpx.Response(200,json={'data':items,'meta':{'pagination':{'has_more':False,'per_page':30,'next':''}}})
        if request.url.path=='/transactions/'+transaction['id']:
            value=deepcopy(transaction)|{'status':{'pending':'paid','canceled':'canceled','unpaid':'canceled'}.get(scan_mode,'completed')}
            if scan_mode=='unpaid':
                from paddle_payment import timestamp,iso
                value['payments']=[]
                value['details']['totals'].update(credit='0',credit_to_balance='0')
                value['created_at']=iso(timestamp(value['created_at'])-timedelta(minutes=2))
            return httpx.Response(200,json={'data':value})
        assert not identity_only, 'duplicate acknowledgment fetched or reconstructed new financial proof'
        if request.url.path=='/subscriptions/'+subscription['id']:
            if scan_mode=='unpaid':
                from paddle_payment import provider_tags,iso
                context=permission['context'];intent=context['intent'];offer=intent['offer']
                value=deepcopy(subscription)
                value.update(custom_data=provider_tags(target,intent),current_billing_period=context['old_billing_period'],
                    next_billed_at=context['old_billing_period']['ends_at'],updated_at=iso(scalar('select clock_timestamp()')),
                    billing_cycle=dict(interval=offer['billing_cycle'],frequency=1))
                value['items'][0]['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
                    unit_price=dict(amount=offer['amount_minor'],currency_code='USD'),billing_cycle=value['billing_cycle'])
                return httpx.Response(200,json={'data':value})
            return httpx.Response(200,json={'data':subscription})
        assert request.url.path=='/adjustments'
        identifiers=parse_qs(request.url.query.decode())['transaction_id']
        original_transactions=(old_adjustments if isinstance(old_adjustments,dict)
                               else {permission['context']['old_transaction_id']:old_adjustments})
        assert len(identifiers)==1 and identifiers[0] in set(original_transactions)|{transaction['id']}
        return httpx.Response(200,json={'data':[] if scan_mode=='unpaid' else original_transactions.get(identifiers[0],new_adjustments),
            'meta':{'pagination':{'has_more':False,'per_page':30,'next':''}}})
    api=PaddleAPI(PaddleConfiguration(AccountDeployment('credits-new-azure',target['project_ref'],target['account_origin'],'microcredits'),
        'sandbox',KEY),transport=httpx.MockTransport(provider))
    def counts():
        return scalar("select jsonb_build_object('ledger',(select count(*) from public.credit_ledger),"
            "'proof',(select count(*) from editorlm_private.subscription_upgrade_payments),"
            "'settlement',(select count(*) from editorlm_private.subscription_upgrade_settlements),"
            "'balance',(select to_jsonb(e) from public.embedding_entitlements e where account_id=%s),"
            "'state',(select state from editorlm_private.subscription_upgrade_preparations where id=%s))",(owner,action))
    try:
        # The same pending operation is discovered without a webhook. Each
        # isolated branch keeps the real clock, immutable evidence and leases.
        for scan_mode in ('empty','pending','canceled','conflict','complete','unpaid'):
            with db.transaction(force_rollback=True):
                if scan_mode=='unpaid':
                    # Simulate the elapsed send window in a rollback-only
                    # fixture; production permission rows remain immutable.
                    db.execute('alter table editorlm_private.subscription_upgrade_sends disable trigger upgrade_send_immutable')
                    db.execute("update editorlm_private.subscription_upgrade_sends set authorized_at=authorized_at-interval '2 minutes',"
                        "send_before=send_before-interval '2 minutes' where preparation_id=%s",(action,))
                    db.execute('alter table editorlm_private.subscription_upgrade_sends enable trigger upgrade_send_immutable')
                worker=PaymentWorker(store,api)
                scheduled=store.call('schedule_rechecks')
                assert scheduled['scheduled']>=1
                scan_event=scalar("select event_id from editorlm_private.payment_rechecks where environment='sandbox' and kind='upgrade' and resource_id=%s",(action,))
                assert scan_event
                assert store.call('schedule_rechecks')['scheduled']==0, 'same pending scan was scheduled twice'
                jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                job=next(value for value in jobs if value['event_id']==scan_event)
                before=counts()
                if scan_mode=='complete':
                    db.execute("insert into public.editorlm_incidents(operation_key,account_id,code,metrics) values(%s,%s,'upgrade_outcome_unknown','{}')",
                        ('payment-upgrade:sandbox:'+action,owner))
                    db.execute("create function public.reject_upgrade_scan_probe() returns trigger language plpgsql as $$ "
                        "begin raise exception 'synthetic upgrade scan receipt rollback'; end $$")
                    db.execute('create trigger reject_upgrade_scan_probe after insert on editorlm_private.upgrade_scan_receipts '
                        'for each row execute function public.reject_upgrade_scan_probe()')
                    try:
                        store.job=deepcopy(job)
                        assert worker.process_one()=='uncertain'
                        assert 'synthetic upgrade scan receipt rollback' in store.last_error,store.last_error
                        assert scalar("select progress from editorlm_private.payment_rechecks where environment='sandbox' and event_id=%s",(scan_event,)) is None
                        assert scalar("select count(*) from editorlm_private.payment_events where event_id=%s",('upgrade_found_'+scan_event,))==0
                        assert counts()==before
                    finally:
                        db.execute('drop trigger reject_upgrade_scan_probe on editorlm_private.upgrade_scan_receipts')
                        db.execute('drop function public.reject_upgrade_scan_probe()')
                store.job=deepcopy(job)
                if scan_mode=='unpaid':
                    db.execute("create function public.reject_unpaid_read_probe() returns trigger language plpgsql as $$ "
                        "begin raise exception 'synthetic unpaid read rollback'; end $$")
                    db.execute('create trigger reject_unpaid_read_probe after insert on editorlm_private.upgrade_nonpayment_reads '
                        'for each row execute function public.reject_unpaid_read_probe()')
                    try:
                        assert worker.process_one()=='uncertain',store.last_error
                        assert 'synthetic unpaid read rollback' in store.last_error,store.last_error
                        assert scalar('select count(*) from editorlm_private.upgrade_scan_receipts where event_id=%s',(scan_event,))==0
                        assert scalar("select state from editorlm_private.payment_events where environment='sandbox' and event_id=%s",(scan_event,))=='processing'
                        assert counts()==before
                    finally:
                        db.execute('drop trigger reject_unpaid_read_probe on editorlm_private.upgrade_nonpayment_reads')
                        db.execute('drop function public.reject_unpaid_read_probe()')
                    store.job=deepcopy(job)
                expected='processed' if scan_mode=='complete' else 'attention' if scan_mode in ('canceled','conflict','unpaid') else 'retry'
                assert worker.process_one()==expected,store.last_error
                assert counts()==before, 'scan directly changed funding or preparation'
                method_='save_upgrade_nonpayment' if scan_mode=='unpaid' else 'save_upgrade_scan'
                arguments=next(arguments for method,arguments in reversed(store.calls) if method==method_)
                receipt=store.call(method_,*arguments)
                assert receipt['outcome']==expected and counts()==before
                changed=list(arguments); changed[0]=str(uuid4())
                rejected('select editorlm_payments.'+method_+'('+','.join(['%s']*(len(changed)+1))+')',
                    (Jsonb(target),*[Jsonb(v) if isinstance(v,(dict,list)) else v for v in changed]),
                    'upgrade_nonpayment_conflict' if scan_mode=='unpaid' else 'upgrade_scan_receipt_conflict')
                assert scalar("select count(*) from editorlm_private.upgrade_scan_receipts where event_id=%s",(scan_event,))==1
                if scan_mode=='unpaid':
                    assert scalar('select count(*) from editorlm_private.upgrade_nonpayment_reads where event_id=%s',(scan_event,))==1
                    for operation in ('delete from','truncate'):
                        rejected(operation+' editorlm_private.upgrade_nonpayment_reads'+(' cascade' if operation=='truncate' else ''),(),'payment_evidence_immutable')
                    from verify_upgrade_nonpayment import verify_upgrade_nonpayment
                    verify_upgrade_nonpayment(db,action,owner,counts)
                if scan_mode=='complete':
                    assert scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',('payment-upgrade:sandbox:'+action,))
                    jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                    store.job=next(value for value in jobs if value['event_id']=='upgrade_found_'+scan_event)
                    assert worker.process_one()=='settled',store.last_error
                    assert counts()['state']=='settled'
                    assert scalar('select resolved_at is not null from public.editorlm_incidents where operation_key=%s',('payment-upgrade:sandbox:'+action,))
                elif scan_mode=='empty':
                    assert scalar("select exists(select 1 from public.editorlm_incidents where operation_key=%s and resolved_at is null)",
                        ('payment-upgrade:sandbox:'+action,))
                elif scan_mode in ('canceled','conflict'):
                    previous_mode=scan_mode
                    recheck=verify_upgrade_admin(db,action,owner,scan_event,counts)
                    scan_mode='complete'
                    jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                    store.job=next(value for value in jobs if value['event_id']==recheck)
                    assert worker.process_one()=='processed',store.last_error
                    assert counts()==before
                    incident='payment-event:sandbox:'+scan_event
                    assert scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',(incident,))
                    jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                    store.job=next(value for value in jobs if value['event_id']=='upgrade_found_'+recheck)
                    assert worker.process_one()=='settled',store.last_error
                    assert counts()['state']=='settled'
                    # Settlement proves only its own transaction. A former
                    # multiple-candidate conflict still requires investigation.
                    unresolved=scalar('select resolved_at is null from public.editorlm_incidents where operation_key=%s',(incident,))
                    assert unresolved is (previous_mode=='conflict')
                    print('PASS MFA upgrade recheck survives audit failure, rejects stale actions and settles only after fresh financial evidence; conflicts remain visible')
        scan_mode=None
        try:
            with db.transaction():
                worker=PaymentWorker(store,api)
                def enqueue():
                    event='evt_'+uuid4().hex[:26]
                    scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                        (event,'a'*64,transaction['id']))
                    jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                    store.job=next(job for job in jobs if job['event_id']==event)
                    return deepcopy(store.job)
                job=enqueue()
                identity={key:transaction[key] for key in ('status','origin','customer_id','subscription_id','custom_data')}
                rejected('select editorlm_payments.upgrade_context(%s,%s,%s,%s,%s)',
                    (Jsonb(target),str(uuid4()),job['event_id'],job['lease_token'],Jsonb(identity)),'payment_lease_lost')
                before=counts()
                db.execute("create function public.reject_upgrade_event_probe() returns trigger language plpgsql as $$ "
                    "begin raise exception 'synthetic upgrade event receipt rollback'; end $$")
                db.execute('create trigger reject_upgrade_event_probe after insert on editorlm_private.payment_settlement_receipts '
                    'for each row execute function public.reject_upgrade_event_probe()')
                try:
                    assert worker.process_one()=='uncertain'
                    assert 'synthetic upgrade event receipt rollback' in store.last_error,store.last_error
                    assert counts()==before, 'event receipt failure left financial proof, replacement or grants'
                    assert scalar("select state from editorlm_private.payment_events where environment='sandbox' and event_id=%s",(job['event_id'],))=='processing'
                finally:
                    db.execute('drop trigger reject_upgrade_event_probe on editorlm_private.payment_settlement_receipts')
                    db.execute('drop function public.reject_upgrade_event_probe()')
                store.job=deepcopy(job)
                assert worker.process_one()=='settled',store.last_error
                after=counts()
                assert after['proof']==before['proof']+1 and after['settlement']==before['settlement']+1 and after['state']=='settled'
                arguments=next(arguments for method,arguments in reversed(store.calls) if method=='settle_upgrade')
                recovered=store.call('settle_upgrade',*arguments)
                assert recovered['preparation_id']==action and counts()==after
                # A second event may have fetched the full proof before the
                # first worker committed. Its exact projection still replays.
                second=enqueue()
                concurrent=(worker.worker_id,second['event_id'],second['lease_token'],*arguments[3:])
                changed=list(concurrent)
                changed[4]=changed[4]|{'invoice_id':'contradictory-invoice'}
                rejected('select editorlm_payments.settle_upgrade(%s,%s,%s,%s,%s,%s,%s,%s)',
                    (Jsonb(target),*[Jsonb(value) if isinstance(value,dict) else value for value in changed]),'upgrade_payment_conflict')
                assert store.call('settle_upgrade',*concurrent)==recovered and counts()==after
                identity_only=True
                prior_requests=len(requests)
                enqueue()
                assert worker.process_one()=='settled'
                assert len(requests)==prior_requests+1 and counts()==after
                assert store.calls[-1][0]=='settle_upgrade' and store.calls[-1][1][4] is None
                raise RollbackProbe()
        except RollbackProbe:
            pass
    finally:
        api.close()
    print('PASS actual worker upgrade event routing commits proof, replacement and event receipt atomically; late failure rolls back all and duplicate identity acknowledgment grants nothing')


def verify_upgrade_settlement(db, owner, action, scalar, rejected, provider_subscription):
    statement = 'select editorlm_private.settle_subscription_upgrade(%s,%s)'
    prep = scalar('select to_jsonb(p) from editorlm_private.subscription_upgrade_preparations p where id=%s', (action,))
    original = scalar('select to_jsonb(p) from editorlm_private.settled_purchases p join editorlm_private.paid_period_receipts r '
                      'on r.purchase_id=p.id where r.id=%s', (prep['old_period_id'],))
    from verify_upgrade_refunds import verify_upgrade_refunds
    verify_upgrade_refunds(db,owner,action,original,scalar)
    def snapshot():
        return scalar("select jsonb_build_object('entitlement',(select to_jsonb(e) from public.embedding_entitlements e where account_id=%s),"
            "'lots',(select jsonb_agg(to_jsonb(a) order by id) from editorlm_private.paid_credit_allocations a where account_id=%s),"
            "'plans',(select jsonb_agg(to_jsonb(a) order by id) from public.editorlm_plan_assignments a where account_id=%s),"
            "'subscriptions',(select jsonb_agg(to_jsonb(s) order by subscription_id) from editorlm_private.payment_subscriptions s where account_id=%s),"
            "'ledger',(select count(*) from public.credit_ledger), 'purchases',(select count(*) from editorlm_private.settled_purchases),"
            "'replacements',(select count(*) from editorlm_private.paid_purchase_replacements))", (owner,)*4)
    before = snapshot()
    rejected(statement, (str(uuid4()), action), 'upgrade_not_found')
    db.execute("create function public.reject_upgrade_settlement_probe() returns trigger language plpgsql as $$ "
               "begin raise exception 'synthetic upgrade settlement rollback'; end $$")
    db.execute('create trigger reject_upgrade_settlement_probe after insert on editorlm_private.subscription_upgrade_settlements '
               'for each row execute function public.reject_upgrade_settlement_probe()')
    try:
        rejected(statement, (owner, action), 'synthetic upgrade settlement rollback')
        assert snapshot() == before, 'late settlement failure left partial funds, plan, purchase or subscription'
    finally:
        db.execute('drop trigger reject_upgrade_settlement_probe on editorlm_private.subscription_upgrade_settlements')
        db.execute('drop function public.reject_upgrade_settlement_probe()')
    class RollbackProbe(Exception):
        pass
    try:
        with db.transaction():
            unrelated = scalar("select jsonb_build_object('gifts',(select jsonb_agg(to_jsonb(a) order by id) from public.editorlm_free_allocations a where account_id=%s),"
                "'topups',(select jsonb_agg(to_jsonb(a) order by id) from editorlm_private.paid_credit_allocations a where account_id=%s and kind='topup'))", (owner,owner))
            result = scalar(statement, (owner, action))
            assert result['period']['allocated'] is True
            assert result['period']['credit_units'] == int(prep['quote']['grant_credit_units'])
            after = snapshot()
            assert scalar(statement, (owner, action)) == result, 'lost settlement reply granted a second allocation'
            assert snapshot() == after
            replacement = scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s', (result['purchase_id'],))
            assert replacement['offer'] == prep['offer'] and replacement['charge_kind'] == 'upgrade'
            assert replacement['first_period_deduction_units'] == int(prep['quote']['deduction_units'])
            assert scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s', (original['id'],)) == original
            assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)', (original['id'],)) == {
                'allocated': False, 'reason': 'purchase_replaced'}
            assert scalar('select editorlm_private.allocate_due_paid_periods(100)') == {'allocated': 0, 'failed_accounts': 0}
            assert scalar("select jsonb_build_object('gifts',(select jsonb_agg(to_jsonb(a) order by id) from public.editorlm_free_allocations a where account_id=%s),"
                "'topups',(select jsonb_agg(to_jsonb(a) order by id) from editorlm_private.paid_credit_allocations a where account_id=%s and kind='topup'))", (owner,owner)) == unrelated
            assert scalar('select count(*) from editorlm_private.upgrade_period_deductions where period_id=%s and nominal_units=%s and deducted_units=%s',
                (result['period']['id'], int(prep['quote']['new_credit_units']), int(prep['quote']['deduction_units']))) == 1
            assert scalar('select state from editorlm_private.subscription_upgrade_preparations where id=%s', (action,)) == 'settled'
            assert scalar('select editorlm_private.cancel_subscription_upgrade(%s,%s)', (owner,action))['state'] == 'settled'
            for table in ('paid_purchase_replacements','subscription_upgrade_settlements','upgrade_period_deductions'):
                rejected('delete from editorlm_private.'+table, (), 'payment_evidence_immutable')
            scalar('select editorlm_private.assert_credit_funding(%s)', (owner,))
            verify_upgrade_period_edges(db, owner, result['purchase_id'], scalar)
            verify_upgrade_renewal(db, owner, action, result['purchase_id'], provider_subscription, scalar, rejected)
            raise RollbackProbe()
    except RollbackProbe:
        pass
    assert snapshot() == before
    print('PASS upgrade settlement atomically replaces plan and allocation, preserves gifts/topups and original money facts, prevents old grants and recovers a lost reply')


def verify_upgrade_renewal(db, owner, action, purchase, provider_subscription, scalar, rejected):
    from copy import deepcopy
    import httpx
    from psycopg import sql
    from account_deployment import AccountDeployment
    from paddle_api import PaddleAPI, PaddleConfiguration
    from paddle_payment import iso
    from payment_worker import PaymentWorker
    from test_paddle_payment import evidence
    from test_paddle_api import KEY
    permission = scalar('select to_jsonb(s) from editorlm_private.subscription_upgrade_sends s where preparation_id=%s', (action,))
    context = permission['context']
    target = context['target']
    new_payment = scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where id=%s', (purchase,))
    terms = scalar('select editorlm_private.subscription_terms(%s,clock_timestamp())', (new_payment['intent_id'],))
    assert terms['purchase_id'] == purchase and terms['offer'] == new_payment['offer']
    old_terms = scalar('select editorlm_private.subscription_terms(%s,%s::timestamptz-interval \'1 microsecond\')',
                       (new_payment['intent_id'], new_payment['anchor']))
    assert old_terms['purchase_id'] != purchase and old_terms['offer']['provider_price_id'] != terms['offer']['provider_price_id']
    class RollbackProbe(Exception):
        pass
    for credit in (0, 516, 2000):
        try:
            with db.transaction():
                _, tx, _ = evidence('base')
                tx['id'] = 'txn_'+uuid4().hex[:26]
                now = iso(scalar('select clock_timestamp()'))
                tx.update(customer_id=context['intent']['customer_id'], subscription_id=context['intent']['subscription_id'],
                    custom_data=deepcopy(permission['request']['custom_data']), origin='subscription_recurring', billed_at=now,
                    billing_period={'starts_at': new_payment['paid_end'],
                        'ends_at': iso(scalar('select editorlm_private.credit_month_boundary(%s,2)', (new_payment['anchor'],)))})
                tx['items'][0]['price'] = deepcopy(provider_subscription['items'][0]['price'])
                tx['details']['line_items'][0].update(price_id=terms['offer']['provider_price_id'],
                    product={'id': terms['offer']['product_id']}, totals={'subtotal':'1800','tax':'200','discount':'0','total':'2000'})
                tx['details']['totals'].update(subtotal='1800',tax='200',total='2000',credit=str(credit),grand_total=str(2000-credit))
                tx['payments'][0].update(amount=str(2000-credit),captured_at=now)
                if credit==2000:
                    tx['payments']=[]
                class Store:
                    def __init__(self):
                        self.target=target; self.job=None
                    def call(self, method, *arguments):
                        if method=='claim':
                            job,self.job=self.job,None
                            return job
                        assert method in ('lookup','settle','finish','begin_lifecycle','apply_lifecycle','pending_renewal_change','confirm_renewal_change'), method
                        try:
                            with db.transaction():
                                db.execute('set local role editorlm_payment_worker')
                                values=[Jsonb(target)]+[Jsonb(arg) if isinstance(arg,dict) else arg for arg in arguments]
                                statement=sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),
                                    sql.SQL(',').join(sql.Placeholder() for _ in values))
                                return db.execute(statement,values).fetchone()[0]
                        finally:
                            db.execute('reset role')
                store=Store()
                def provider(request):
                    assert request.method=='GET'
                    if request.url.path=='/transactions/'+tx['id']:
                        return httpx.Response(200,json={'data':tx})
                    assert request.url.path=='/subscriptions/'+provider_subscription['id']
                    return httpx.Response(200,json={'data':provider_subscription})
                api=PaddleAPI(PaddleConfiguration(AccountDeployment('credits-new-azure',target['project_ref'],target['account_origin'],'microcredits'),
                    'sandbox',KEY),transport=httpx.MockTransport(provider))
                try:
                    worker=PaymentWorker(store,api)
                    event='evt_'+uuid4().hex[:26]
                    scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
                           (event,'a'*64,tx['id']))
                    jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                    store.job=next(job for job in jobs if job['event_id']==event)
                    claimed=deepcopy(store.job)
                    before=scalar('select count(*) from public.credit_ledger')
                    assert worker.process_one()=='settled'
                    settled=scalar('select to_jsonb(p) from editorlm_private.settled_purchases p where transaction_id=%s',(tx['id'],))
                    assert settled['offer']==terms['offer'] and settled['anchor']==new_payment['anchor']
                    assert settled['first_period_deduction_units']==0 and settled['charge_kind']=='renewal'
                    if credit:
                        assert settled['facts']['payment_funding']=={'cash_minor':str(2000-credit),'credit_minor':str(credit)}
                    assert scalar('select count(*) from public.credit_ledger')==before, 'future renewal granted early'
                    assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s',(settled['id'],))==0
                    assert scalar('select offer from editorlm_private.purchase_intents where id=%s',(new_payment['intent_id'],))!=terms['offer']
                    for invalid in ({'cash_minor':'2000','credit_minor':'1'}, {'cash_minor':0,'credit_minor':'2000'},
                                    {'cash_minor':'0','credit_minor':'2000','extra':'unapproved'}, None):
                        rejected("select editorlm_private.settle_purchase_payment('sandbox',%s,%s,%s,%s,%s,%s,true)",
                            (event,worker.worker_id,claimed['lease_token'],new_payment['intent_id'],
                             Jsonb(settled['facts']|{'payment_funding':invalid}),'a'*64),'payment_observation_invalid')
                    lifecycle='evt_'+uuid4().hex[:26]
                    scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'subscription.updated','subscription',%s,clock_timestamp())",
                           (lifecycle,'b'*64,provider_subscription['id']))
                    jobs=scalar("select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,))
                    store.job=next(job for job in jobs if job['event_id']==lifecycle)
                    assert worker.process_one()=='subscription_updated', 'new plan/custom data failed lifecycle verification'
                    assert scalar('select base_price_id::text from editorlm_private.payment_subscriptions where subscription_id=%s',
                                  (provider_subscription['id'],))==terms['price_id']
                finally:
                    api.close()
                raise RollbackProbe()
        except RollbackProbe:
            pass
    print('PASS real restricted worker and SQL settle upgraded renewals with full, partial or zero cash without rewriting checkout terms or granting a future month early')


def verify_upgrade_period_edges(db, owner, template_id, scalar):
    """Fresh synthetic paid rows exercise allocation boundaries, not provider acceptance.

    Existing immutable rows and the production clock are never modified. Each
    insertion is rolled back before continuing the real settlement scenario.
    """
    class RollbackProbe(Exception):
        pass
    for annual_later_month in (False, True):
        try:
            with db.transaction():
                purchase, transaction = str(uuid4()), 'txn_'+uuid4().hex[:26]
                anchor = scalar("select clock_timestamp()-case when %s then interval '40 days' else interval '1 minute' end", (annual_later_month,))
                end = scalar('select editorlm_private.credit_month_boundary(%s,%s)', (anchor, 12 if annual_later_month else 1))
                # The initial deduction equals the entire nominal amount. In
                # the first month this must create a zero receipt with no lot;
                # the second annual month must grant the full nominal amount.
                db.execute("insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,offer,first_period_deduction_units,account_id,"
                    "environment,transaction_id,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,"
                    "paid_at,anchor,paid_start,paid_end,disposition) select %s,intent_id,'upgrade',"
                    "offer||jsonb_build_object('billing_cycle',%s::text),(offer->>'credit_units')::bigint,account_id,environment,%s,line_id,invoice_id,"
                    "kind,subscription_id,facts,facts_sha256,evidence_sha256,%s,%s,%s,%s,'settled' "
                    "from editorlm_private.settled_purchases where id=%s",
                    (purchase, 'year' if annual_later_month else 'month', transaction, anchor, anchor, anchor, end, template_id))
                count = scalar('select count(*) from public.credit_ledger')
                result = scalar('select editorlm_private.allocate_paid_purchase_period(%s)', (purchase,))
                assert result['allocated'] is True
                if annual_later_month:
                    assert result['credit_units'] == scalar("select (offer->>'credit_units')::bigint from editorlm_private.settled_purchases where id=%s", (purchase,))
                    assert result['allocation_id'] is not None
                    assert scalar('select count(*) from public.credit_ledger') == count+1
                    assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s', (purchase,)) == 1
                    assert scalar('select count(*) from editorlm_private.upgrade_period_deductions where period_id=%s', (result['id'],)) == 0
                else:
                    assert result['credit_units'] == 0 and result['allocation_id'] is None and result['grant_entry_id'] is None
                    assert scalar('select count(*) from public.credit_ledger') == count
                    assert scalar('select nominal_units=deducted_units from editorlm_private.upgrade_period_deductions where period_id=%s', (result['id'],))
                assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)', (purchase,)) == result
                scalar('select editorlm_private.assert_credit_funding(%s)', (owner,))
                raise RollbackProbe()
        except RollbackProbe:
            pass


def verify_upgrade_closure_barrier(db, owner, target, scalar):
    manifest = {'controller_id': str(uuid4()), 'workspace_id': None, 'resources': []}
    inventory = scalar('select editorlm_private.record_credit_closure_inventory(%s,%s,%s,%s)',
                       (str(uuid4()), owner, Jsonb(manifest), 'a'*64))
    balance = scalar('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s', (owner,))
    db.execute('set local role authenticated')
    try:
        db.execute("select set_config('request.jwt.claims',%s,true)",
                   (json.dumps({'sub': owner, 'role': 'authenticated', 'aal': 'aal1'}),))
        closure = scalar('select public.request_editorlm_credit_account_closure(%s,%s,%s,%s,%s,%s,%s,true,false)',
                         (str(uuid4()), inventory['id'], inventory['manifest_sha256'], 'retain_documents',
                          'Synthetic pending upgrade closure', str(balance), 'credit-cloud-closure-v1'))
    finally:
        db.execute('reset role')
    assert 'payment_reconciliation_pending' in closure['blockers'], closure
    scalar('select editorlm_payments.schedule_rechecks(%s)', (Jsonb(target),))
    event = scalar("select event_id from editorlm_private.payment_events where event_type='subscription.closure'")
    db.execute("update editorlm_private.payment_events set available_at=clock_timestamp()+interval '1 hour' "
               "where state in ('queued','retry') and event_id<>%s", (event,))
    worker = str(uuid4())
    job = scalar('select editorlm_payments.claim(%s,%s)', (Jsonb(target), worker))
    assert job['event_id'] == event, job
    read = scalar('select editorlm_payments.begin_lifecycle(%s,%s,%s,%s)', (Jsonb(target), worker, event, job['lease_token']))
    assert scalar('select editorlm_payments.authorize_closure_cancel(%s,%s,%s,%s)',
                  (Jsonb(target), worker, read['read_id'], 'a'*64)) == {'permitted': False}


def verify_upgrade_dispatch_transport(db, owner, subscription, begin_sql, begin_args, scalar):
    from copy import deepcopy
    import httpx
    from account_deployment import AccountDeployment
    from paddle_api import PaddleAPI, PaddleConfiguration
    from paddle_upgrade import preview_upgrade
    from paddle_upgrade_dispatch import dispatch_upgrade
    from payment_store import PaymentStoreFault
    from test_paddle_api import KEY
    action, worker, dispatch = str(uuid4()), str(uuid4()), str(uuid4())
    scalar(begin_sql, begin_args[:-1] + (action,))
    context = scalar('select editorlm_private.subscription_upgrade_preview_context(%s,%s)', (owner, action))
    preview = synthetic_upgrade_preview(context, subscription)
    calls = []
    def provider(request):
        calls.append((request.method, request.url.path))
        if request.method == 'GET':
            return httpx.Response(200, json={'data': deepcopy(subscription) | {'status': 'active'}})
        if request.url.path.endswith('/preview'):
            return httpx.Response(200, json={'data': preview})
        assert request.method == 'PATCH' and request.url.path == '/subscriptions/' + subscription['id']
        # A second connection proves authorization COMMITTED before the wire
        # boundary, not merely that the caller inserted an uncommitted row.
        with psycopg.connect(db.info.dsn, autocommit=True, connect_timeout=15) as independent:
            persisted = independent.execute('select request from editorlm_private.subscription_upgrade_sends where preparation_id=%s',
                                            (action,)).fetchone()
            assert persisted and persisted[0] == json.loads(request.content)
            assert independent.execute('select state from editorlm_private.subscription_upgrade_preparations where id=%s',
                                       (action,)).fetchone() == ('dispatching',)
        return httpx.Response(400, json={'error': {'code': 'synthetic_upgrade_rejection'}})
    target = context['target']
    api = PaddleAPI(PaddleConfiguration(AccountDeployment('credits-new-azure', target['project_ref'], target['account_origin'], 'microcredits'),
                                       'sandbox', KEY), transport=httpx.MockTransport(provider))
    try:
        projection, evidence = preview_upgrade(api, context)
        offer = scalar('select editorlm_private.record_subscription_upgrade_offer(%s,%s,%s,%s)', (owner, action, Jsonb(projection), evidence))
        scalar('select editorlm_private.accept_subscription_upgrade(%s,%s,%s,%s,%s,%s)',
               (owner, action, str(uuid4()), offer['quote_sha256'], 'purchase-terms-v1', 'purchase-privacy-v1'))
        context = scalar('select editorlm_private.subscription_upgrade_preview_context(%s,%s)', (owner, action))
        def authorize(value, proof):
            return scalar('select editorlm_private.authorize_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)',
                          (owner, action, worker, dispatch, Jsonb(value), proof))
        def lose_receipt(outcome, proof):
            scalar('select editorlm_private.record_subscription_upgrade_send(%s,%s,%s,%s,%s,%s)',
                   (owner, action, worker, dispatch, outcome, proof))
            raise PaymentStoreFault()
        before = scalar('select count(*) from public.credit_ledger')
        assert dispatch_upgrade(api, context, authorize, lose_receipt) == 'uncertain'
        recovered = scalar('select editorlm_private.subscription_upgrade_send_context(%s,%s)', (owner, action))
        assert recovered['state'] == 'rejected' and recovered['result']['outcome'] == 'rejected'
        assert dispatch_upgrade(api, context, authorize, lose_receipt) == 'reconciliation_pending'
        assert calls.count(('PATCH', '/subscriptions/' + subscription['id'])) == 1
        assert scalar('select count(*) from public.credit_ledger') == before
    finally:
        api.close()
    print('PASS real SQL authorization commits before the synthetic upgrade PATCH and a lost rejection receipt recovers without a repeated mutation or financial posting')
