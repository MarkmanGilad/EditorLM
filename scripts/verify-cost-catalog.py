"""Fresh localhost cost-catalog acceptance; synthetic evidence, no provider calls."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import secrets
import html
import subprocess
import sys
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'gateway/account-service'))
from test_cost_catalog import quote
ADMIN = 'dc000000-0000-4000-8000-000000000001'
OTHER = 'dc000000-0000-4000-8000-000000000002'


def website_checks(call, db, estimate_prices):
    import httpx
    from fastapi.testclient import TestClient
    from account_gateway import AccountGateway
    from auth_provider import AuthSession
    from browser_routes import SESSION_COOKIE
    from browser_sessions import BrowserSessions
    from email_signin import EmailSignIn
    from test_admin_web import hidden_fields
    from test_auth import MemoryStore
    from test_browser import BrowserProvider
    from web_app import create_app

    state = {'aal': 'aal2', 'lose': False}
    estimate_price, addon_price = estimate_prices
    def rpc(request):
        assert request.url.host == '127.0.0.1' and request.headers['authorization'] == 'Bearer browser-access'
        function = request.url.path.rsplit('/', 1)[-1]
        assert function in {'get_editorlm_admin_context', 'admin_get_editorlm_cost_quotes', 'admin_put_editorlm_cost_quote',
                            'admin_get_editorlm_cost_estimate_inputs', 'admin_get_editorlm_addon_estimate_inputs', 'admin_get_editorlm_sales_prices'}
        args = json.loads(request.content)
        assert all(re.fullmatch('p_[a-z0-9_]+', k) for k in args)
        statement = sql.SQL('select public.{}({})').format(sql.Identifier(function),
            sql.SQL(',').join(sql.SQL('{} => %s').format(sql.Identifier(k)) for k in args))
        try: result = call(statement, tuple(Jsonb(v) if isinstance(v, dict) else v for v in args.values()), aal=state['aal'])
        except psycopg.Error as error: return httpx.Response(400, json={'message': error.diag.message_primary})
        if state['lose'] and function == 'admin_put_editorlm_cost_quote':
            state['lose'] = False
            raise httpx.ReadError('Synthetic lost committed quote')
        return httpx.Response(200, json=result)

    class Auth(BrowserProvider):
        def verified_user(self, token): return super().verified_user(token) | {'id': ADMIN}

    store, provider = MemoryStore(lambda: 1000000), Auth()
    sessions = BrowserSessions(store, provider, clock=store.clock)
    with store.transaction() as tx: cookie = sessions.issue(tx, AuthSession('browser-access', 'browser-refresh', 3600, ADMIN), 'en')
    gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True, ledger_unit='microcredits', transport=httpx.MockTransport(rpc))
    try:
        origin = 'https://test-account.editorlm.com'; path = '/admin/cost-prices'
        with TestClient(create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=store.clock), origin, gateway),
                        base_url=origin, follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE, cookie)
            def post(suffix, fields, from_origin=origin): return client.post(path + suffix, data=fields, headers={'origin': from_origin})
            initial = client.get(path + '?kind=disk')
            assert initial.status_code == 200
            fields = hidden_fields(initial) | dict(resource='synthetic-http-disk', region='israelcentral', provider_sku='Synthetic_Disk',
                price_usd='8.5', quantity='730', capacity_gib='64', source_reference='Synthetic <reviewed> price',
                source_date='2026-01-01', enabled='true', reason='Synthetic owner quote approval')
            assert post('/preview', fields, 'https://foreign.invalid').status_code == 403
            assert post('/preview', fields | {'csrf': 'bad'}).status_code == 403
            state['aal'] = 'aal1'
            assert post('/preview', fields).headers['location'] == '/admin/mfa'
            state['aal'] = 'aal2'
            preview = post('/preview', fields)
            assert preview.status_code == 200 and 'Synthetic &lt;reviewed&gt; price' in preview.text
            assert db.execute("select count(*) from editorlm_private.cost_quotes where resource='synthetic-http-disk'").fetchone()[0] == 0
            reviewed = {k: html.unescape(v) for k, v in hidden_fields(preview).items()}
            state['lose'] = True
            lost = post('/commit', reviewed)
            assert lost.status_code == 503
            committed = post('/commit', {k: html.unescape(v) for k, v in hidden_fields(lost).items()})
            assert committed.status_code == 303
            identity = fields['quote_id']
            row = call('select public.admin_get_editorlm_cost_quotes(%s,0,50)', (identity,))['rows'][0]
            assert row['revision'] == 1 and row['definition']['cost_microusd'] == '8500000'
            assert row['definition']['basis_quantity'] == str(730 * 3600000000)
            editing = client.get(committed.headers['location'])
            assert editing.status_code == 200 and 'value="730"' in editing.text and 'value="8.5"' in editing.text
            changed = fields | hidden_fields(editing) | {'price_usd': '9', 'reason': 'Synthetic future supplier price'}
            assert post('/commit', changed).status_code == 303
            assert post('/commit', reviewed).status_code == 303
            history = call('select public.admin_get_editorlm_cost_quotes(%s,0,50)', (identity,))['rows']
            assert [r['definition']['cost_microusd'] for r in history] == ['9000000', '8500000']
            assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
            estimate_path = '/admin/sales-prices/cost'
            estimate_page = client.get(estimate_path + '?price=' + estimate_price + '&revision=1')
            assert estimate_page.status_code == 200, estimate_page.text
            estimate_form = hidden_fields(estimate_page) | dict(start='2027-01-31', tax_percent='20',
                azure_region='israelcentral', ocr_region='', os_disk='test-os', data_disk='test-data', payment_fee='test-fee')
            calculated = client.post(estimate_path, data=estimate_form, headers={'origin': origin})
            assert calculated.status_code == 200 and 'Estimated contribution before other expenses' in calculated.text, calculated.text
            assert '10 USD' in calculated.text and '2026-01-01' in calculated.text and 'Synthetic test quote' in calculated.text
            addon_page = client.get(estimate_path + '?price=' + addon_price + '&revision=1')
            assert addon_page.status_code == 200 and 'Base subscription for this scenario' in addon_page.text, addon_page.text
            addon_form = hidden_fields(addon_page) | dict(base_price=estimate_price + ':1', start='2027-01-31', tax_percent='20',
                azure_region='israelcentral', ocr_region='', os_disk='test-os', data_disk='test-large-data', payment_fee='test-fee')
            audit_before = db.execute('select count(*) from public.editorlm_admin_audit').fetchone()[0]
            combined = client.post(estimate_path, data=addon_form, headers={'origin': origin})
            assert combined.status_code == 200 and 'Base and addon together' in combined.text, combined.text
            assert '48 GiB' in combined.text and '13 USD' in combined.text
            assert db.execute('select count(*) from public.editorlm_admin_audit').fetchone()[0] == audit_before
            assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
        print('PASS real cost administrator HTTP and SQL bind reviewed units provenance MFA CSRF and lost replies without repricing history')
    finally: gateway.close()


def estimate_checks(call, db):
    from test_offer_costs import fixture, assumptions
    from offer_costs import estimate, estimate_addon, snapshot
    from sales_catalog import DEFINITION_FIELDS
    data = fixture()
    for rate in data['credit_rates']:
        call('select public.admin_put_editorlm_credit_rate(%s,%s,%s,true,0,%s,%s)',
             (rate['kind'], rate['resource'], rate['credits'], str(uuid4()), 'Synthetic estimate rate'))
    track, plan_id, price_id = (str(uuid4()) for _ in range(3))
    call('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)', (track, 'Synthetic estimate', str(uuid4()), 'Synthetic estimate'))
    plan_sql = "select public.admin_put_editorlm_credit_plan(%s,%s,'Synthetic estimate','personal','100','month',1,array[]::text[],true,true,%s,%s,%s,'cloud','test-vm',%s)"
    call(plan_sql, (plan_id, track, 0, str(uuid4()), 'Synthetic estimate plan', 16))
    sale = {key: data['sale'][key] for key in DEFINITION_FIELDS} | {'plan_id': plan_id}
    call('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)', (price_id, Jsonb(sale), str(uuid4()), 'Synthetic estimate offer'))
    for quote_ in data['cost_quotes']:
        call('select public.admin_put_editorlm_cost_quote(%s,0,%s,%s,%s)',
             (quote_['quote_id'], Jsonb(quote_['definition']), str(uuid4()), 'Synthetic estimate evidence'))
    sql_ = 'select public.admin_get_editorlm_cost_estimate_inputs(%s,1)'
    for role, actor, aal, code in [('authenticated', OTHER, 'aal2', 'admin_required'),
                                  ('authenticated', ADMIN, 'aal1', 'admin_mfa_required'),
                                  ('editorlm_account_web', ADMIN, 'aal2', 'permission denied'),
                                  ('service_role', ADMIN, 'aal2', 'permission denied')]:
        try: call(sql_, (price_id,), role=role, actor=actor, aal=aal)
        except psycopg.Error as error: assert code in error.diag.message_primary
        else: raise AssertionError('estimate authority not enforced')
    # A newer plan must not silently change the infrastructure of the quoted sale.
    call(plan_sql, (plan_id, track, 1, str(uuid4()), 'Synthetic later infrastructure', 128))
    actual = snapshot(call(sql_, (price_id,)))
    assert actual['plan']['revision'] == 1 and actual['plan']['disk_gib'] == 16
    assert actual['complete'] and actual['sale']['revision'] == 1
    calculated = estimate(actual, **assumptions())
    assert calculated['usage_microusd'] == 2000000
    addon_id = str(uuid4())
    addon = sale | dict(kind='storage', plan_id=None, plan_revision=None, credits='0', amount_minor='300', storage_gib=32, name='Synthetic storage addon')
    call('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)', (addon_id, Jsonb(addon), str(uuid4()), 'Synthetic addon estimate'))
    large_disk = quote('disk', resource='test-large-data', capacity_gib=64, cost_microusd='12000000', basis_quantity=str(730 * 3600_000000))
    call('select public.admin_put_editorlm_cost_quote(%s,0,%s,%s,%s)', (str(uuid4()), Jsonb(large_disk), str(uuid4()), 'Synthetic larger disk estimate'))
    combined_sql = 'select public.admin_get_editorlm_addon_estimate_inputs(%s,1,%s,1)'
    for role, actor, aal, code in [('authenticated', OTHER, 'aal2', 'admin_required'),
                                  ('authenticated', ADMIN, 'aal1', 'admin_mfa_required'),
                                  ('editorlm_account_web', ADMIN, 'aal2', 'permission denied')]:
        try: call(combined_sql, (addon_id, price_id), role=role, actor=actor, aal=aal)
        except psycopg.Error as error: assert code in error.diag.message_primary
        else: raise AssertionError('combined estimate authority not enforced')
    combined = call(combined_sql, (addon_id, price_id))
    result = estimate_addon(combined, **assumptions(data_disk='test-large-data'))
    assert result['disk_gib'] == 48 and result['gross_microusd'] == 13000000
    assert result['usage_microusd'] == 2000000 and combined['base']['plan']['revision'] == 1
    assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
    print('PASS estimate snapshot pins the offered plan and coherent cost versions behind MFA with exact shared allocation and no financial writes')
    print('PASS addon estimate keeps pinned base infrastructure adds storage once and shares credits and one combined renewal fee')
    return price_id, addon_id


def main():
    if len(sys.argv) != 2 or not sys.argv[1].isdigit() or not 1024 <= int(sys.argv[1]) <= 65535:
        raise ValueError('localhost_port_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=sys.argv[1], user='postgres', password='', sslmode='disable', connect_timeout=15)
    name = 'editorlm_billing_test_' + secrets.token_hex(8) + '_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits', name)
    baseline = subprocess.run(['node', '-e', "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
        cwd=ROOT, capture_output=True, text=True, encoding='utf8', timeout=30, check=True).stdout
    with psycopg.connect(**params, dbname='postgres', autocommit=True) as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**params, dbname=name, autocommit=True) as db:
                db.execute("""create schema auth;
                    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                    grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                for who in (ADMIN, OTHER): db.execute('insert into auth.users values(%s,%s,now())', (who, who + '@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active'")
                db.execute('insert into public.editorlm_admins(account_id) values(%s)', (ADMIN,))

                def call(statement, args=(), actor=ADMIN, role='authenticated', aal='aal2', connection=None):
                    connection = connection or db
                    with connection.transaction():
                        connection.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
                        connection.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': actor, 'role': role, 'aal': aal}),))
                        return connection.execute(statement, args).fetchone()[0]

                def deny(callback, code):
                    try: callback()
                    except psycopg.Error as error: assert code in error.diag.message_primary, error.diag.message_primary
                    else: raise AssertionError('expected ' + code)

                get_sql = 'select public.admin_get_editorlm_cost_quotes(%s,%s,%s)'
                put_sql = 'select public.admin_put_editorlm_cost_quote(%s,%s,%s,%s,%s)'
                def get(identity=None, **kwargs): return call(get_sql, (identity, 0, 50), **kwargs)
                identity, operation = str(uuid4()), str(uuid4())
                args = (identity, 0, Jsonb(quote()), operation, 'Synthetic provider quote review')
                assert get()['rows'] == []
                deny(lambda: call(put_sql, args, actor=OTHER), 'admin_required')
                deny(lambda: call(put_sql, args, aal='aal1'), 'admin_mfa_required')
                for role in ('anon', 'service_role', 'editorlm_account_web'):
                    deny(lambda role=role: call(put_sql, args, role=role), 'permission denied')
                original = call(put_sql, args)
                assert original['revision'] == 1 and original['definition'] == quote()
                assert call(put_sql, args) == original
                assert get(identity)['rows'] == [original]
                deny(lambda: call(put_sql, args[:2] + (Jsonb(quote(cost_microusd='1')), ) + args[3:]), 'conflict')
                deny(lambda: call('select count(*) from editorlm_private.cost_quote_versions'), 'permission denied')
                print('PASS cost catalog is empty by default, private, MFA controlled and stable after lost replies')

                for bad in [quote(cost_microusd=None), quote(cost_microusd=1), quote(resource=123), quote(basis_quantity='1'),
                            quote(source_reference=''), quote(source_date='2026-02-31'), quote(source_date='9999-01-01'),
                            quote(measure='tokens'), quote(capacity_gib=1), quote(fee_base='gross'), quote(region='global')]:
                    deny(lambda: call(put_sql, (str(uuid4()), 0, Jsonb(bad), str(uuid4()), 'Synthetic invalid quote')), 'cost_quote_invalid')
                for kind in ('disk', 'embedding', 'ocr', 'paddle'):
                    result = call(put_sql, (str(uuid4()), 0, Jsonb(quote(kind)), str(uuid4()), 'Synthetic ' + kind))
                    assert result['definition'] == quote(kind)
                regional_ocr = quote('ocr', region='israelcentral')
                result = call(put_sql, (str(uuid4()), 0, Jsonb(regional_ocr), str(uuid4()), 'Synthetic regional OCR'))
                assert result['definition'] == regional_ocr
                assert db.execute("select editorlm_private.cost_quote_at('ocr','synthetic-ocr','israelcentral',statement_timestamp())").fetchone()[0] == result
                assert db.execute("select editorlm_private.cost_quote_at('ocr','synthetic-ocr','northeurope',statement_timestamp())").fetchone()[0] is None
                deny(lambda: call(put_sql, (str(uuid4()), 0, Jsonb(quote()), str(uuid4()), 'Synthetic duplicate identity')), 'cost_quote_identity_conflict')
                deny(lambda: call(put_sql, (identity, 1, Jsonb(quote(resource='other')), str(uuid4()), 'Synthetic identity change')), 'cost_quote_identity_conflict')
                print('PASS cost evidence requires closed typed units, source date and identity without inventing provider prices')

                second = call(put_sql, (identity, 1, Jsonb(quote(cost_microusd='200000')), str(uuid4()), 'Synthetic revised supplier cost'))
                historical = db.execute("select editorlm_private.cost_quote_at('machine','synthetic-machine','israelcentral',%s)", (original['effective_at'],)).fetchone()[0]
                assert historical == original and get(identity)['rows'] == [second, original]
                disabled = call(put_sql, (identity, 2, Jsonb(quote(enabled=False)), str(uuid4()), 'Synthetic stop future estimates'))
                assert db.execute("select editorlm_private.cost_quote_at('machine','synthetic-machine','israelcentral',statement_timestamp())").fetchone()[0] is None
                assert call(put_sql, args) == original
                assert db.execute("select editorlm_private.cost_quote_at('machine','synthetic-machine','israelcentral',%s)", (original['effective_at'],)).fetchone()[0] == original
                for statement in ['update editorlm_private.cost_quote_versions set reason=reason', 'delete from editorlm_private.cost_quote_versions',
                                  'truncate editorlm_private.cost_quotes,editorlm_private.cost_quote_versions']:
                    deny(lambda: db.execute(statement), 'cost_quote_immutable')
                print('PASS later price changes and disablement never rewrite historical cost evidence or replay an older price as current')

                def competing(amount):
                    with psycopg.connect(**params, dbname=name, autocommit=True) as connection:
                        try:
                            return call(put_sql, (identity, 3, Jsonb(quote(cost_microusd=amount)), str(uuid4()), 'Synthetic concurrent quote'), connection=connection)['revision']
                        except psycopg.Error as error: return error.diag.message_primary
                with ThreadPoolExecutor(max_workers=2) as executor: outcomes = list(executor.map(competing, ['300000', '400000']))
                assert sorted(map(str, outcomes)) == ['4', 'cost_quote_conflict'], outcomes
                before = get(identity)
                db.execute("""create function public.synthetic_cost_failure() returns trigger language plpgsql as $$ begin raise exception 'synthetic_cost_failure'; end $$;
                    create trigger synthetic_cost_failure before insert on public.editorlm_admin_audit for each row execute function public.synthetic_cost_failure();""")
                deny(lambda: call(put_sql, (identity, 4, Jsonb(quote()), str(uuid4()), 'Synthetic rollback')), 'synthetic_cost_failure')
                assert get(identity) == before
                db.execute('drop trigger synthetic_cost_failure on public.editorlm_admin_audit; drop function public.synthetic_cost_failure()')
                assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
                assert db.execute('select count(*) from editorlm_private.payment_deployment').fetchone()[0] == 0
                print('PASS competing cost edits commit once and late audit failure rolls back version pointers without customer charges')
                website_checks(call, db, estimate_checks(call, db))
                from resource_cost_acceptance import verify
                verify(call, db, ADMIN, OTHER, deny)
        finally:
            manager.execute(sql.SQL('drop database {}').format(sql.Identifier(name)))


if __name__ == '__main__': main()
