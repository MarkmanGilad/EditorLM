"""Storage policy acceptance on a fresh disposable localhost database only."""
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
from uuid import uuid4

import psycopg
from psycopg import sql

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'gateway'/'account-service'))
from verify_addon_cloud_resources import verify_addon_cloud_resources


def main():
    if len(sys.argv)!=2 or not sys.argv[1].isdigit() or not 1024<=int(sys.argv[1])<=65535:
        raise ValueError('localhost_port_required')
    params=dict(host='127.0.0.1',hostaddr='127.0.0.1',port=sys.argv[1],user='postgres',
        password='',sslmode='disable',connect_timeout=15)
    name='editorlm_billing_test_'+secrets.token_hex(8)+'_credits'
    assert re.fullmatch('editorlm_billing_test_[a-f0-9]{16}_credits',name)
    baseline=subprocess.run(['node','-e',
        "require('./scripts/prepare-accounts-baseline.cjs').prepareBaseline(process.cwd(),{ledgerUnit:'microcredits'}).then(x=>process.stdout.write(x.sql)).catch(()=>process.exit(1))"],
        cwd=ROOT,capture_output=True,text=True,encoding='utf8',timeout=30,check=True).stdout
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
                actor=str(uuid4())
                db.execute('insert into auth.users values(%s,%s,clock_timestamp())',(actor,'storage@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active' where id=%s",(actor,))
                db.execute('insert into public.editorlm_admins(account_id) values(%s)',(actor,))
                def manage(statement,args=()):
                    try:
                        with db.transaction():
                            db.execute('set local role authenticated')
                            db.execute("select set_config('request.jwt.claims',%s,true)",
                                (json.dumps(dict(sub=actor,role='authenticated',aal='aal2')),))
                            return db.execute(statement,args).fetchone()[0]
                    finally:db.execute('reset role')
                verify_addon_cloud_resources(db,manage)
            subprocess.run([sys.executable,str(ROOT/'scripts'/'verify-credit-startup.py'),name,sys.argv[1]],cwd=ROOT,check=True,timeout=60)
        finally:
            manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(name)))


if __name__=='__main__':main()
