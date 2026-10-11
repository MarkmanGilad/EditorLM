"""Run controller closure HTTP acceptance on one fresh disposable local database."""
import importlib.util
from pathlib import Path
import re
import secrets
import subprocess
import sys

import psycopg
from psycopg import sql

ROOT=Path(__file__).resolve().parents[1]


def main():
    if len(sys.argv)!=2 or not sys.argv[1].isdigit() or not 1024<=int(sys.argv[1])<=65535:
        raise ValueError('localhost_port_required')
    port=sys.argv[1]
    name='editorlm_billing_test_'+secrets.token_hex(8)+'_credits'
    assert re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits',name)
    params=dict(host='127.0.0.1',hostaddr='127.0.0.1',port=port,user='postgres',password='',sslmode='disable',connect_timeout=15)
    baseline=subprocess.run(['node','-e',"require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
        cwd=ROOT,capture_output=True,text=True,encoding='utf-8',timeout=30,check=True).stdout
    with psycopg.connect(**params,dbname='postgres',autocommit=True) as manager:
        manager.execute(sql.SQL('create database {}').format(sql.Identifier(name)))
        try:
            with psycopg.connect(**params,dbname=name,autocommit=True) as db:
                db.execute("""create schema auth;
                    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
                    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
                    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
                    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
                    grant usage on schema auth to anon,authenticated,service_role;""")
                db.execute(baseline)
                db.execute("select editorlm_private.bind_payment_deployment('sandbox','abcdefghijklmnopqrst','https://test-account.editorlm.com')")
            spec=importlib.util.spec_from_file_location('closure_http_probe',ROOT/'scripts'/'verify-closure-inventory.py')
            module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
            sys.argv=[sys.argv[0],name,port]
            from local_postgres_test import disposable_connection_budget
            with disposable_connection_budget(port):
                module.main()
                spec=importlib.util.spec_from_file_location('closure_website_probe',ROOT/'scripts'/'verify-credit-closure-website.py')
                website=importlib.util.module_from_spec(spec);spec.loader.exec_module(website)
                website.main()
        finally:
            manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(name)))


if __name__=='__main__':main()
