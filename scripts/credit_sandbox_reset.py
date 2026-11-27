"""Current credit-sandbox profile for the existing test-user reset launcher.

Only two owner-approved test emails are accepted. A reviewed archived workspace
and its exact unattached documents disk may be removed. Login is deleted and
test eligibility reset; immutable billing/administrator evidence is retained on
the deleted old account. This is not a production purge or a schema migration.
"""
import argparse
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
from uuid import UUID,uuid4

import psycopg
import requests

ROOT=Path(__file__).resolve().parents[1]
PROJECT='yjpsfrrhmjhaxqwjakgr'
SUBSCRIPTION='c05ec920-9a4d-4735-a244-dea788a58964'
GROUP='rg-editorlm-test-ilc'
EMAILS=frozenset({'markman.gilad@gmail.com','markman@mt-law.co.il'})
PRIVATE=Path(os.environ['LOCALAPPDATA'])/'EditorLM/cloud-operator/azure-dedicated'
spec=importlib.util.spec_from_file_location('shared_reset',ROOT/'scripts/reset-cloud-test-user.py')
shared=importlib.util.module_from_spec(spec);spec.loader.exec_module(shared)

def check(value,code):shared.require(value,code)

def binding():
 value=json.loads((PRIVATE/'billing-sandbox-binding-receipt.json').read_text())
 check(value==dict(environment='sandbox',project_ref=PROJECT,account_origin='https://test-account.editorlm.com'),'sandbox_binding_changed')
 config=json.loads((PRIVATE/'billing-supabase-operator.json').read_text())
 check(config['projectRef']==PROJECT,'sandbox_operator_binding_changed')
 return config

def connect():
 config=binding()
 return psycopg.connect(host='aws-1-eu-west-3.pooler.supabase.com',port=5432,dbname='postgres',user='postgres.'+PROJECT,
  password=config['databasePassword'],sslmode='verify-full',sslrootcert=str(PRIVATE/'supabase-root.crt'),connect_timeout=20)

def az(*args):
 launcher="import site,runpy;site.addsitedir("+repr(str(ROOT/'.test-runtime/azure-cli/Lib/site-packages'))+");runpy.run_module('azure.cli',run_name='__main__')"
 env={**os.environ,'AZURE_CONFIG_DIR':str(PRIVATE),'AZURE_CORE_COLLECT_TELEMETRY':'no'}
 result=subprocess.run([sys.executable,'-c',launcher,*args,'--only-show-errors'],env=env,capture_output=True,text=True,timeout=240,
  creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
 check(result.returncode==0,'sandbox_operator_command_failed_diagnostics_withheld')
 return result.stdout.strip()

def remote(operation,uid,email,expected=None):
 source=base64.b64encode((ROOT/'scripts/credit_sandbox_reset_control.py').read_bytes()).decode()
 payload=base64.b64encode(json.dumps([operation,uid,email,expected]).encode()).decode()
 script="""set -eu
python3 - <<'PY'
import base64,contextlib,io,json
ns={'__name__':'sandbox_reset_control'}
try:
 with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):
  exec(compile(base64.b64decode(SOURCE),'sandbox-reset-control','exec'),ns)
  result=ns['run'](*json.loads(base64.b64decode(PAYLOAD)))
 value={'ok':True,'result':result}
except BaseException as e:
 message=str(e);value={'ok':False,'error':message if message.replace('_','').isalnum() and len(message)<120 else 'sandbox_control_operation_failed'}
print('EDITORLM_SANDBOX_RESET:'+base64.b64encode(json.dumps(value).encode()).decode())
PY
""".replace('SOURCE',repr(source)).replace('PAYLOAD',repr(payload))
 raw=json.loads(az('vm','run-command','invoke','--subscription',SUBSCRIPTION,'--resource-group',GROUP,'--name','editorlm-control',
  '--command-id','RunShellScript','--scripts',script,'--output','json'))
 import re
 matches=re.findall('EDITORLM_SANDBOX_RESET:([A-Za-z0-9+/=]+)','\n'.join(v.get('message','') for v in raw['value']))
 check(len(matches)==1,'sandbox_reset_remote_outcome_unknown_inspect_journal')
 result=json.loads(base64.b64decode(matches[0]));check(result['ok'],result.get('error','sandbox_reset_remote_failed'));return result['result']

def account(c,uid,email,*,locked=False,auth_cleanup_started=False):
 check(email in EMAILS,'sandbox_test_email_not_approved');shared.uuid(uid)
 suffix=' for update of a,e' if locked else ''
 row=c.execute("select a.status::text,a.auth_user_id,a.ever_paid,a.billing_customer_id,e.reserved_tokens,e.allowance_tokens-e.used_tokens from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id where a.id=%s"+suffix,(uid,)).fetchone()
 check(row is not None and row[0] in ('active','suspended','deleted') and (row[1] is None or str(row[1])==uid) and not row[2] and row[3] is None and row[4]==0,'sandbox_reset_account_unsafe')
 auth=c.execute('select lower(email) from auth.users where id=%s',(uid,)).fetchone()
 check(auth==(email,) or auth is None and (row[0]=='deleted' or auth_cleanup_started and row[0]=='suspended'),'sandbox_reset_identity_changed')
 for statement in [
  "select 1 from public.editorlm_legal_holds where account_id=%s and released_at is null",
  "select 1 from public.editorlm_incidents where (account_id=%s or trigger_account_id=%s) and resolved_at is null",
  "select 1 from public.embedding_requests where account_id=%s and state in ('reserved','dispatched','reconciliation_pending')",
  "select 1 from editorlm_private.ocr_credit_jobs where account_id=%s and state in ('reserved','dispatched','uncertain')",
  "select 1 from editorlm_private.machine_credit_hours where account_id=%s and state='reserved'",
  "select 1 from editorlm_private.payment_customers where account_id=%s",
  "select 1 from editorlm_private.paid_credit_allocations where account_id=%s"]:
  check(not c.execute(statement,(uid,)*statement.count('%s')).fetchone(),'sandbox_reset_unsettled_or_protected_account')
 check(c.execute("select 1 from public.editorlm_admins d join public.editorlm_accounts a on a.id=d.account_id where d.enabled and a.status='active' and a.id<>%s",(uid,)).fetchone(),'sandbox_reset_other_administrator_required')
 return row

def disk_resource(value):
 prefix=f'/subscriptions/{SUBSCRIPTION}/resourceGroups/{GROUP}/providers/Microsoft.Compute/disks/'
 check(isinstance(value,str) and value.startswith(prefix) and '/' not in value[len(prefix):] and value[len(prefix):].startswith('editorlm-ws-') and value.endswith('-data'),'sandbox_reset_disk_scope_invalid')
 return value

def digest_other_accounts(c,uid):
 return c.execute("select encode(sha256(convert_to(coalesce(string_agg(row::text,E'\\n' order by row::text),''),'UTF8')),'hex') from (select jsonb_build_array(a.id,a.auth_user_id,a.status,a.ever_paid,e.allowance_tokens,e.used_tokens,e.reserved_tokens) row from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id where a.id<>%s) s",(uid,)).fetchone()[0]

def main(argv=None):
 parser=argparse.ArgumentParser(description=__doc__)
 parser.add_argument('--email',choices=sorted(EMAILS),required=True);parser.add_argument('--account');parser.add_argument('--review')
 parser.add_argument('--apply',action='store_true');parser.add_argument('--confirm-email');parser.add_argument('--confirm-data-deletion',action='store_true')
 parser.add_argument('--confirm-controller-maintenance',action='store_true')
 args=parser.parse_args(argv);binding();folder=PRIVATE/'credit-sandbox-reset-receipts';folder.mkdir(exist_ok=True)
 if not args.apply:
  with connect() as c:
   c.execute('set transaction read only')
   matches=c.execute('select id from auth.users where lower(email)=%s',(args.email,)).fetchall();check(len(matches)==1,'sandbox_identity_absent_or_ambiguous')
   uid=str(matches[0][0]);account(c,uid,args.email)
  control=remote('preview',uid,args.email)
  disk_resource(control['disk_id'])
  plan=dict(project=PROJECT,account=uid,email=args.email,control=control,contract='credit-sandbox-reset-v1',retains_billing_evidence=True)
  receipt=dict(plan=plan,review=shared.fingerprint(plan),state='reviewed',action=str(uuid4()))
  path=folder/(uid+'.json');check(not path.exists(),'sandbox_reset_existing_journal_resume_first');path.write_text(json.dumps(receipt,indent=2));path.chmod(0o600)
  print(json.dumps(receipt,indent=2));return
 check(args.confirm_email==args.email and args.confirm_data_deletion and args.confirm_controller_maintenance,'explicit_reset_confirmations_required')
 uid=shared.uuid(args.account);path=folder/(uid+'.json');receipt=json.loads(path.read_text());plan=receipt['plan']
 check(plan['project']==PROJECT and plan['account']==uid and plan['email']==args.email and args.review==receipt['review']==shared.fingerprint(plan),'sandbox_reset_review_mismatch')
 if receipt['state']=='complete':print(json.dumps(dict(state='complete',account=uid,replayed=True)));return
 def save(state):
  stages=['reviewed','access-blocked','disk-deleted','cloud-cleaned','auth-delete-started','complete']
  if stages.index(state)>=stages.index(receipt['state']):receipt['state']=state
  path.write_text(json.dumps(receipt,indent=2))
 with connect() as c:
  previous=account(c,uid,args.email,auth_cleanup_started=receipt['state'] in ('cloud-cleaned','auth-delete-started'))
  finalized=previous[0]=='deleted' and previous[1] is None and previous[5]==0 and c.execute(
   'select 1 from public.editorlm_admin_audit where target_id=%s and operation_key=%s',(uid,'sandbox-reset:'+receipt['action'])).fetchone()
 if finalized:
  # A lost controller-finalization reply never replays Auth, disk or billing
  # deletion, and cannot touch a newly registered account with the same email.
  remote('stop',uid,args.email,plan['control'])
  try:remote('finish',uid,args.email,plan['control']);save('complete')
  finally:remote('start',uid,args.email,plan['control'])
  print(json.dumps(dict(state='complete',account=uid,email=args.email,billing_evidence_retained=True)));return
 stopped=False
 try:
  remote('stop',uid,args.email,plan['control']);stopped=True
  with connect() as c:
   c.execute("set local lock_timeout='5s'");account(c,uid,args.email,locked=True,auth_cleanup_started=receipt['state'] in ('cloud-cleaned','auth-delete-started'))
   before=digest_other_accounts(c,uid)
   c.execute("update public.editorlm_accounts set status='suspended',updated_at=clock_timestamp() where id=%s and status='active'",(uid,))
   c.execute('update public.editorlm_admins set enabled=false where account_id=%s',(uid,))
   c.execute('update editorlm_private.machine_billing_bindings set enabled=false where account_id=%s',(uid,))
   check(before==digest_other_accounts(c,uid),'sandbox_reset_other_account_changed')
  save('access-blocked')
  resource=disk_resource(plan['control']['disk_id'])
  token=json.loads(az('account','get-access-token','--resource','https://management.azure.com/','--output','json'))['accessToken']
  session=requests.Session();session.trust_env=False;headers={'Authorization':'Bearer '+token}
  url='https://management.azure.com'+resource+'?api-version=2023-10-02'
  response=session.get(url,headers=headers,timeout=(10,40),allow_redirects=False)
  check(response.status_code in (200,404),'sandbox_reset_disk_inventory_unknown')
  if response.status_code==200:
   v=response.json();check(v['properties']['uniqueId']==plan['control']['disk_unique_id'] and not v.get('managedBy') and not v.get('managedByExtended'),'sandbox_reset_disk_changed_or_attached')
   result=session.delete(url,headers=headers,timeout=(10,40),allow_redirects=False);check(result.status_code in (200,202,204),'sandbox_reset_disk_delete_not_accepted')
   import time
   for _ in range(30):
    result=session.get(url,headers=headers,timeout=(10,40),allow_redirects=False)
    if result.status_code==404:break
    check(result.status_code==200,'sandbox_reset_disk_outcome_unknown');time.sleep(2)
   check(result.status_code==404,'sandbox_reset_disk_deletion_pending_resume')
  save('disk-deleted')
  remote('delete-coder',uid,args.email,plan['control']);save('cloud-cleaned')
  key=next(v['api_key'] for v in json.loads((PRIVATE/'billing-supabase-api-keys.json').read_text()) if v['name']=='service_role')
  authurl=f'https://{PROJECT}.supabase.co/auth/v1/admin/users/'+uid
  authheaders={'apikey':key,'Authorization':'Bearer '+key}
  save('auth-delete-started')
  response=session.delete(authurl,headers=authheaders,timeout=(10,40),allow_redirects=False)
  check(response.status_code in (200,204,404),'sandbox_reset_auth_cleanup_unknown')
  verify=session.get(authurl,headers=authheaders,timeout=(10,40),allow_redirects=False);check(verify.status_code==404,'sandbox_reset_auth_cleanup_not_verified')
  with connect() as c:
   c.execute("set local lock_timeout='5s'");row=c.execute('select status::text,auth_user_id from public.editorlm_accounts where id=%s for update',(uid,)).fetchone()
   check(row[0] in ('suspended','deleted') and row[1] is None,'sandbox_reset_auth_binding_remains')
   before=digest_other_accounts(c,uid)
   amount=c.execute('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s for update',(uid,)).fetchone()[0]
   if amount:c.execute("select editorlm_private.post_credit(%s,'adjustment',%s,%s,'Owner-authorized sandbox test reset; history retained')",(uid,-amount,'sandbox-reset:'+receipt['action']))
   c.execute('select editorlm_private.assert_credit_funding(%s)',(uid,))
   c.execute("update public.editorlm_accounts set status='deleted',deleted_at=coalesce(deleted_at,clock_timestamp()),updated_at=clock_timestamp(),retention_until=greatest(retention_until,clock_timestamp()+interval '1 year') where id=%s",(uid,))
   c.execute('update public.editorlm_plan_assignments set revoked_at=coalesce(revoked_at,clock_timestamp()) where account_id=%s',(uid,))
   c.execute('update public.skill_entitlements set enabled=false where account_id=%s',(uid,))
   # Reset only the reviewed test identity's eligibility, never ordinary users.
   c.execute('delete from editorlm_private.trial_redemptions where account_id=%s',(uid,))
   c.execute("insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result) values(%s,%s,%s,'sandbox_test_reset','Owner-authorized deletion and new registration test',%s) on conflict do nothing",('f6a7ab83-07c1-4a74-9aed-05068aa051a4',uid,'sandbox-reset:'+receipt['action'],json.dumps(dict(auth_deleted=True,cloud_deleted=True,eligibility_reset=True,billing_evidence_retained=True))))
   check(before==digest_other_accounts(c,uid),'sandbox_reset_other_account_changed')
  remote('finish',uid,args.email,plan['control']);save('complete')
 finally:
  if stopped:remote('start',uid,args.email,plan['control'])
 print(json.dumps(dict(state='complete',account=uid,email=args.email,billing_evidence_retained=True)))

if __name__=='__main__':main()
