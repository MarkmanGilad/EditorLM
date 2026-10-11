"""Fast checkout integration feedback on a fresh, disposable localhost database.

The full billing suite also runs the same HTTP/SQL probe. This entry point seeds
only its dependencies, avoiding unrelated suites when diagnosing checkout.
"""
import importlib.util
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]


def main(*, after_checkout=None, recover_provider=False):
    if len(sys.argv) != 2 or not sys.argv[1].isdigit() or not 1024 <= int(sys.argv[1]) <= 65535:
        raise ValueError('localhost_port_required')
    port = sys.argv[1]
    name = 'editorlm_billing_test_' + secrets.token_hex(8) + '_credits'
    assert re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', name)
    params = {'host': '127.0.0.1', 'port': port, 'user': 'postgres', 'password': '', 'sslmode': 'disable', 'connect_timeout': 15}
    result = subprocess.run(['node', '-e', "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
                            cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=30, check=True)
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
                db.execute(result.stdout)
                db.execute("select editorlm_private.bind_payment_deployment('sandbox','abcdefghijklmnopqrst','https://test-account.editorlm.com')")
                admin = 'bd000000-0000-4000-8000-000000000001'
                for owner in [admin, 'bce00000-0000-4000-8000-000000000005']:
                    db.execute('insert into auth.users values(%s,%s,clock_timestamp())', (owner, owner + '@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active'")
                db.execute('insert into public.editorlm_admins(account_id) values(%s)', (admin,))
                def manage(statement, args):
                    with db.transaction():
                        db.execute('set local role authenticated')
                        db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': admin, 'role': 'authenticated', 'aal': 'aal2'}),))
                        return db.execute(statement, args).fetchone()[0]
                manage('select public.admin_put_editorlm_purchase_policy(%s,0,600,%s,%s,%s,%s)',
                       ('sandbox', 'purchase-terms-v1', 'purchase-privacy-v1', str(uuid4()), 'Synthetic isolated policy'))
                price_id = 'bce00000-0000-4000-8000-000000000103'
                definition = {'environment': 'sandbox', 'kind': 'service', 'name': 'Synthetic setup', 'billing_cycle': 'once',
                    'amount_minor': '1000', 'credits': '0', 'is_public': True, 'terms_version': 'purchase-terms-v1',
                    'privacy_version': 'purchase-privacy-v1', 'plan_id': None, 'plan_revision': None, 'capability_id': None,
                    'machine_resource': None, 'storage_gib': None}
                manage('select public.admin_put_editorlm_sales_price(%s,0,%s,%s,%s)',
                       (price_id, Jsonb(definition), str(uuid4()), 'Synthetic isolated price'))
                observation = {'environment': 'sandbox', 'product_id': 'synthetic_product', 'price_id': 'synthetic_price',
                    'product_active': True, 'price_active': True, 'currency': 'USD', 'amount_minor': '1000', 'tax_mode': 'included',
                    'billing_cycle': 'once', 'quantity_min': 1, 'quantity_max': 1, 'trial': False}
                db.execute('select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)',
                           (price_id, 'synthetic_product', 'synthetic_price', Jsonb(observation), 'a' * 64))
                manage('select public.admin_publish_editorlm_sales_price(%s,1,null,true,%s,%s)',
                       (price_id, str(uuid4()), 'Synthetic isolated publication'))
            spec = importlib.util.spec_from_file_location('checkout_probe', ROOT / 'scripts' / 'verify-purchase-website.py')
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            previous_args = sys.argv
            try:
                sys.argv = [str(ROOT / 'scripts' / 'verify-purchase-website.py'), name, port]
                module.main(after_checkout=after_checkout, recover_provider=recover_provider)
            finally:
                sys.argv = previous_args
        finally:
            manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(name)))


if __name__ == '__main__':
    recover = len(sys.argv) == 3 and sys.argv[-1] == '--reconcile'
    if recover:
        sys.argv.pop()
    main(recover_provider=recover)
