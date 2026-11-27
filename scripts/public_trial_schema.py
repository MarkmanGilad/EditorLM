"""Prepare and apply one fingerprinted additive credit-schema update.

Packages are built from disposable old/new reference databases, never by running
the fresh-installation bundle against a deployed database. No account rows,
balances, assignments, consent, secrets or provider choices are rewritten.
"""
import hashlib
import json
from pathlib import Path
import re
import subprocess

from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
UPDATE_ID = 'public-trial-unified-2026-11-27-v2'
PREVIOUS_ID = 'public-trial-unified-2026-11-27-v1'
PREVIOUS_SHA = '7da3208a3b12e16090d09f3dbd0809b170febc1e919f017e18d2149463d9b9ea'
READ_SIGNATURE = 'public.get_editorlm_cloud_availability()'
PREVIOUS_READ_SHA = '7768da667b62cb8f627381473a1da4c89dbf4c792ae8a1e163f3dfaf663f148f'
BASE_COMMIT = '143aff43b2abadb0416b4d1b67aebd487640c57a'
RUNTIME_ROLES = ('anon','authenticated','service_role','editorlm_account_web',
                 'editorlm_payment_worker','editorlm_payment_monitor')
NEW_TABLES = ('desktop_free_access','desktop_trial_policy','desktop_trial_accounts',
              'desktop_trial_campaigns','desktop_trial_campaign_items','cloud_service_policy')
MODULES = ('credit-desktop-trials.sql','credit-cloud-availability.sql')
CORE = {
    'editorlm_private.desktop_unmetered','editorlm_private.cloud_unmetered',
    'editorlm_private.trial_offer','editorlm_private.preview_trial','editorlm_private.activate_trial',
    'editorlm_web.preview_trial','editorlm_web.activate_trial','public.reserve_embedding_request',
    'editorlm_private.reserve_machine_credit_hour','editorlm_private.finish_machine_credit_hour',
    'editorlm_private.machine_credit_receipt','editorlm_web.admit_machine_start',
    'editorlm_private.free_allocation_dispatch_allowed','editorlm_private.ocr_credit_receipt',
    'editorlm_private.reserve_ocr_credit','editorlm_private.dispatch_ocr_credit','editorlm_private.finish_ocr_credit',
    'editorlm_private.plan_access_allowed','public.get_current_editorlm_credit_billing',
}


def digest(value):
    data = value if isinstance(value, bytes) else json.dumps(value,sort_keys=True,separators=(',',':')).encode()
    return hashlib.sha256(data).hexdigest()


def old_baseline():
    """Frozen committed baseline, built in a child; no checkout or working-file edit."""
    program = r"""
const fs=require('node:fs/promises'),cp=require('node:child_process'),path=require('node:path'),Module=require('node:module');
const root=process.cwd(),read=fs.readFile,revision=process.argv[1];
fs.readFile=async function(file,...args){
 const relative=path.relative(root,String(file)).replaceAll('\\','/');
 if(relative.startsWith('gateway/supabase/')&&relative.endsWith('.sql')){
  const bytes=cp.execFileSync('git',['show',revision+':'+relative],{cwd:root,windowsHide:true});
  return args[0]=== 'utf8'||args[0]?.encoding==='utf8'?bytes.toString('utf8'):bytes;
 }
 return read.call(this,file,...args);
};
const filename=path.join(root,'scripts/prepare-accounts-baseline.cjs');
const source=cp.execFileSync('git',['show',revision+':scripts/prepare-accounts-baseline.cjs'],{cwd:root,encoding:'utf8',windowsHide:true});
const compiled=new Module(filename,module);compiled.filename=filename;compiled.paths=Module._nodeModulePaths(path.dirname(filename));
compiled._compile(source,filename);
compiled.exports.prepareBaseline(root,{ledgerUnit:'microcredits'}).then(result=>process.stdout.write(result.sql));
"""
    return subprocess.run(['node','-e',program,BASE_COMMIT],cwd=ROOT,capture_output=True,text=True,
                          encoding='utf-8',check=True,timeout=60).stdout


def function_inventory(connection, names):
    with connection.transaction():
        connection.execute("set local search_path=''")
        rows=connection.execute("""select n.nspname||'.'||p.proname,
            n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||')',pg_get_functiondef(p.oid),
            coalesce((select jsonb_agg(rolname order by rolname) from pg_roles r
              where r.rolname=any(%s) and has_function_privilege(r.rolname,p.oid,'EXECUTE')),'[]'::jsonb)
            from pg_proc p join pg_namespace n on n.oid=p.pronamespace
            where n.nspname||'.'||p.proname=any(%s) order by 2""",(list(RUNTIME_ROLES),sorted(names))).fetchall()
    return {signature:dict(name=name,definition=definition,definition_sha256=digest(definition.encode()),roles=roles)
            for name,signature,definition,roles in rows}


def build(base, candidate):
    sources={name:(ROOT/'gateway/supabase'/name).read_text(encoding='utf-8') for name in MODULES}
    module_names=set().union(*(set(re.findall(r'(?im)^create(?: or replace)? function\s+([a-z_]+\.[a-z_]+)',body)) for body in sources.values()))
    names=CORE|module_names|{'editorlm_private.metered_plan_capability_allowed'}
    before=function_inventory(base,names); after=function_inventory(candidate,names)
    assert CORE <= {value['name'] for value in after.values()}, 'candidate_function_missing'
    baseline=(ROOT/'gateway/supabase/credit-baseline.sql').read_text(encoding='utf-8')
    begin=baseline.index('create table editorlm_private.desktop_free_access (')
    end=baseline.index('\nrevoke all on editorlm_private.desktop_free_access',begin)
    statements=[baseline[begin:end],
        'alter table public.embedding_requests add column unmetered boolean not null default false;',
        'alter table editorlm_private.ocr_credit_jobs add column unmetered boolean not null default false;',
        'alter table editorlm_private.machine_credit_hours add column unmetered boolean not null default false;']
    constraints={}
    for table,prefix in [('ocr_credit_jobs','ocr'),('machine_credit_hours','machine')]:
        name=table+'_reserved_units_check'
        row=base.execute("select pg_get_constraintdef(oid) from pg_constraint where conrelid=%s::regclass and conname=%s",
                         ('editorlm_private.'+table,name)).fetchone()
        assert row and re.sub(r'[\s()]','',row[0]).lower()=='checkreserved_units>0', 'unexpected_credit_constraint'
        constraints[table]=dict(name=name,definition=row[0])
        statements += [f'alter table editorlm_private.{table} drop constraint {name};',
            f'alter table editorlm_private.{table} add constraint {name} check(reserved_units>=0);',
            f'alter table editorlm_private.{table} add constraint {prefix}_unmetered_reservation check(unmetered or reserved_units>0);']
    # SQL-language helpers must exist before definitions which reference them.
    ordered=sorted(((key,value) for key,value in after.items() if value['name'] in CORE),
        key=lambda pair:(0 if pair[1]['name']=='editorlm_private.desktop_unmetered' else
                         1 if pair[1]['name']=='editorlm_private.cloud_unmetered' else
                         2 if pair[1]['name']=='editorlm_private.trial_offer' and pair[0].count(',')==3 else 3,pair[0]))
    statements += [value['definition'].rstrip().rstrip(';')+';' for key,value in ordered]
    desktop=sources['credit-desktop-trials.sql']
    # Use only the extension's declarations. The fresh-installation file keeps
    # its original guard; this separate update supplies strict populated guards.
    desktop=desktop[desktop.index('create table editorlm_private.desktop_trial_policy ('):]
    rename='alter function editorlm_private.plan_capability_allowed(uuid,text) rename to metered_plan_capability_allowed;'
    original=next(value['definition'] for value in after.values() if value['name']=='editorlm_private.metered_plan_capability_allowed')
    assert desktop.count(rename)==1
    desktop=desktop.replace(rename,original.rstrip().rstrip(';')+';')
    for body in (desktop,sources['credit-cloud-availability.sql']):
        statements.append(re.sub(r'(?im)^create function\b','create or replace function',body))
    for signature,value in after.items():
        statements.append('revoke all on function '+signature+' from public,'+','.join(RUNTIME_ROLES)+';')
        for role in value['roles']:
            statements.append('grant execute on function '+signature+' to '+role+';')
    statements.append('revoke all on editorlm_private.desktop_free_access from public,'+','.join(RUNTIME_ROLES)+';')
    payload='\n'.join(statements)
    result=dict(schemaVersion=1,id=UPDATE_ID,base_commit=BASE_COMMIT,
                before={key:{k:v for k,v in value.items() if k!='definition'} for key,value in before.items()},
                after={key:{k:v for k,v in value.items() if k!='definition'} for key,value in after.items()},
                constraints=constraints,sql=payload,source_hashes={name:digest(body.encode()) for name,body in sources.items()},
                previous_id=PREVIOUS_ID,previous_sha256=PREVIOUS_SHA,
                previous_read_sha256=PREVIOUS_READ_SHA,
                previous_update_sql=after[READ_SIGNATURE]['definition'].rstrip().rstrip(';')+';')
    result['sha256']=digest(result)
    return result


def checked_package(package):
    if (not isinstance(package,dict) or package.get('schemaVersion')!=1 or package.get('id')!=UPDATE_ID
            or package.get('sha256')!=digest({k:v for k,v in package.items() if k!='sha256'})):
        raise ValueError('public_trial_update_package_invalid')


def preflight(connection, package):
    checked_package(package)
    contract=connection.execute('select unit,units_per_credit from editorlm_private.accounting_contract where singleton').fetchone()
    if contract!=('microcredits',1000000): raise ValueError('public_trial_update_wrong_accounting_unit')
    receipt=connection.execute('select content_sha256 from editorlm_private.schema_updates where id=%s',(UPDATE_ID,)).fetchone()
    if receipt:
        if receipt[0]!=package['sha256']: raise ValueError('public_trial_update_receipt_conflict')
        return 'installed'
    previous=connection.execute('select content_sha256 from editorlm_private.schema_updates where id=%s',(PREVIOUS_ID,)).fetchone()
    if previous:
        if previous!=(PREVIOUS_SHA,):raise ValueError('public_trial_update_previous_receipt_conflict')
        expected={key:dict(value) for key,value in package['after'].items()}
        expected[READ_SIGNATURE]['definition_sha256']=PREVIOUS_READ_SHA
        actual=function_inventory(connection,{value['name'] for value in expected.values()})
        actual={key:{k:v for k,v in value.items() if k!='definition'} for key,value in actual.items()}
        if actual!=expected:raise ValueError('public_trial_update_previous_functions_changed')
        return 'ready-previous'
    for table in NEW_TABLES:
        if connection.execute('select to_regclass(%s)',('editorlm_private.'+table,)).fetchone()[0] is not None:
            raise ValueError('public_trial_update_partial_schema')
    for table in ('public.embedding_requests','editorlm_private.ocr_credit_jobs','editorlm_private.machine_credit_hours'):
        if connection.execute("select exists(select 1 from pg_attribute where attrelid=%s::regclass and attname='unmetered' and not attisdropped)",(table,)).fetchone()[0]:
            raise ValueError('public_trial_update_partial_schema')
    actual=function_inventory(connection,{v['name'] for v in package['after'].values()})
    actual={key:{k:v for k,v in value.items() if k!='definition'} for key,value in actual.items()}
    if actual!=package['before']:
        changed=sorted(key for key in actual.keys()|package['before'].keys() if actual.get(key)!=package['before'].get(key))
        raise ValueError('public_trial_update_unknown_function_version:'+','.join(changed))
    for table,value in package['constraints'].items():
        row=connection.execute('select pg_get_constraintdef(oid) from pg_constraint where conrelid=%s::regclass and conname=%s',
            ('editorlm_private.'+table,value['name'])).fetchone()
        if row!=(value['definition'],): raise ValueError('public_trial_update_unknown_constraint')
    return 'ready'


def apply(connection, package, *, local_test=False, sandbox_target=None, inject_failure=False):
    checked_package(package)
    if local_test:
        if connection.info.host!='127.0.0.1' or not re.fullmatch('editorlm_billing_test_[a-f0-9]{16}(?:_credits|_candidate)?',connection.info.dbname):
            raise ValueError('public_trial_update_local_target_invalid')
    elif sandbox_target!='yjpsfrrhmjhaxqwjakgr' or not connection.info.user.endswith('.'+sandbox_target) or not connection.info.host.endswith('.pooler.supabase.com'):
        raise ValueError('public_trial_update_sandbox_target_invalid')
    with connection.transaction():
        connection.execute("set local lock_timeout='5s'")
        connection.execute("set local statement_timeout='60s'")
        connection.execute("select pg_advisory_xact_lock(hashtext('editorlm:public-trial-update'))")
        status=preflight(connection,package)
        if status=='installed': return dict(id=UPDATE_ID,sha256=package['sha256'],replayed=True)
        connection.execute(package['previous_update_sql'] if status=='ready-previous' else package['sql'])
        if inject_failure: raise RuntimeError('synthetic_update_failure')
        actual=function_inventory(connection,{value['name'] for value in package['after'].values()})
        actual={key:{k:v for k,v in value.items() if k!='definition'} for key,value in actual.items()}
        if actual!=package['after']: raise ValueError('public_trial_update_result_mismatch')
        connection.execute('insert into editorlm_private.schema_updates(id,content_sha256,installed_by) values(%s,%s,current_user)',
                           (UPDATE_ID,package['sha256']))
    return dict(id=UPDATE_ID,sha256=package['sha256'],replayed=False)
