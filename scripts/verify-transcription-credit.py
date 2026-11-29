"""Exercise real credit holds and settlements in a harness-owned disposable local PostgreSQL database."""
import json
import re
import sys
from uuid import uuid4

import psycopg


def exercise(db):
    admin,user,plan,track,recording=(uuid4() for _ in range(5))
    def one(stmt,args=()):return db.execute(stmt,args).fetchone()[0]
    for uid in (admin,user):
     db.execute('insert into auth.users values(%s,%s,now())',(uid,str(uid)+'@example.invalid'))
     db.execute("update public.editorlm_accounts set status='active' where id=%s",(uid,))
    db.execute('insert into public.editorlm_admins(account_id) values(%s)',(admin,))
    with db.transaction():
     db.execute('set local role authenticated')
     one("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=str(admin),role='authenticated',aal='aal2')),))
     one("select public.admin_put_editorlm_track(%s,'Test',true,true,0,%s,'test')",(track,uuid4()))
     for k,r,c in [('machine','standard','40'),('transcription','openai','1'),('transcription','azure','1')]:
      one("select public.admin_put_editorlm_credit_rate(%s,%s,%s,true,0,%s,'test')",(k,r,c,uuid4()))
     one("select public.admin_put_editorlm_credit_plan(%s,%s,'Test','trial','200','month',1,array[]::text[],true,true,0,%s,'test','cloud','standard',32)",(plan,track,uuid4()))
     one("select public.admin_assign_editorlm_plan(%s,%s,1,%s,'test')",(user,plan,uuid4()))
     one("select public.admin_grant_editorlm_credits(%s,'200',now()+interval '30 days',%s,'test')",(user,uuid4()))
    db.execute('reset role')
    def balance():return tuple(db.execute("select allowance_tokens,used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s",(user,)).fetchone())
    assert balance()==(200000000,0,0),balance()
    got={}
    for provider,parts in [('openai',[5244]),('azure',[1,5243])]:
     charges=[]
     for ms in parts:
      jid=uuid4()
      def reserve():return one("select editorlm_private.reserve_transcription_credit(%s,%s,%s,repeat('a',64),%s,%s,'test-consent','northeurope','en')",(jid,user,recording,ms,provider))
      hold=reserve();assert hold==reserve() and int(hold['reserved_credit_units'])==(ms*1000000+59999)//60000,hold
      assert one("select editorlm_private.dispatch_transcription_credit(%s,%s)",(user,jid))['dispatch_permitted'] is True
      def capture():return one("select editorlm_private.finish_transcription_credit(%s,%s,%s,'delivered',repeat('b',64))",(user,jid,ms))
      receipt=capture();assert receipt==capture() and receipt['state']=='settled';charges.append(int(receipt['charged_credit_units']))
     got[provider]=sum(charges)
    assert got=={'openai':87400,'azure':87400},got
    assert balance()==(200000000,174800,0),balance()
    jid=uuid4()
    assert one("select editorlm_private.reserve_transcription_credit(%s,%s,%s,repeat('a',64),60000,'azure','test-consent','northeurope','en')",(jid,user,recording))['state']=='reserved'
    assert one("select editorlm_private.finish_transcription_credit(%s,%s,0,'not_submitted',null)",(user,jid))['state']=='released'
    assert balance()==(200000000,174800,0),balance()
    assert one("select sum(-delta_tokens) from public.credit_ledger where account_id=%s and kind='transcription_usage'",(user,))==174800
    print('isolated native ledger: 200 -> 199.8252 credits; both providers 0.0874 each; duplicate settlements, splitting, and release verified')
    with db.transaction():
        db.execute('set local role authenticated')
        one("select set_config('request.jwt.claims',%s,true)", (json.dumps(dict(sub=str(user),role='authenticated')),))
        state = one("select public.get_editorlm_transcription_status()")
        azure = state['providers']['azure']
        assert state['balanceUnit']=='microcredits' and azure['enabled'] and not azure['consented']
        assert azure['microcreditsPerMinute']=='1000000'
        accepted = one("select public.accept_editorlm_transcription_consent('azure',%s)",(azure['policy'],))
        assert accepted['accepted'] and accepted['provider']=='azure'
        state = one("select public.get_editorlm_transcription_status()")
        assert state['providers']['azure']['consented'] and not state['providers']['openai']['consented']
    db.execute('reset role')
    assert not one("select has_function_privilege('authenticated','editorlm_web.transcription_worker(uuid,uuid,text,jsonb)','execute')")
    job = uuid4()
    def worker(action, payload):
        return one('select editorlm_web.transcription_worker(%s,%s,%s,%s::jsonb)',(user,job,action,json.dumps(payload)))
    meta = dict(provider='azure',recording=str(recording),sha='a'*64,duration=12000,language='he')
    with db.transaction(force_rollback=True):
        try:
            with db.transaction():
                worker('reserve',dict(meta,provider='openai'))
        except psycopg.Error as error:
            assert error.diag.message_primary=='transcription_consent_required'
        else: raise AssertionError('consent for Azure admitted OpenAI')
    assert worker('reserve',meta)['state']=='reserved'
    assert worker('dispatch',{})['dispatch_permitted']
    receipt = dict(duration=12000,receipt='d'*64)
    settled = worker('delivered',receipt)
    assert settled['charged_credit_units']=='200000' and worker('delivered',receipt)==settled
    assert balance()==(200000000,374800,0)
    print('Verified provider-specific consent, worker-only settlement, 12 seconds = 0.2 credit, and duplicate acknowledgement.')

if __name__ == '__main__':
    database, port = sys.argv[1:]
    if not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', database) or not 1024 <= int(port) <= 65535:
        raise ValueError('disposable localhost credit database required')
    with psycopg.connect(host='127.0.0.1', port=int(port), dbname=database, user='postgres', connect_timeout=8) as db:
        try:
            exercise(db)
        finally:
            db.rollback()
