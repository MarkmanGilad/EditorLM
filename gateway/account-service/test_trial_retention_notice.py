"""Synthetic transport only; never sends a customer message."""
from copy import deepcopy
import json
import unittest

import httpx

from test_payment_notice import configuration,MAIL_ID
from trial_retention_notice import TrialRetentionSender,notice_body

NOTICE=dict(id='ee000000-0000-4000-8000-000000000001',case_id='ee000000-0000-4000-8000-000000000002',
    account_id='ee000000-0000-4000-8000-000000000003',environment='sandbox',mode='standard',stage=1,
    lead_days=30,announced_not_before='2026-12-01T12:30:00.000000Z')


class TrialNoticeTests(unittest.TestCase):
    def sender(self,handler,config=None):
        result=TrialRetentionSender(config or configuration(recipient='trial-owner@example.invalid'),transport=httpx.MockTransport(handler))
        self.addCleanup(result.close);return result

    def test_bilingual_notice_uses_bound_owner_route_and_stable_trial_idempotency_key(self):
        calls=[]
        def send(request):calls.append(request);return httpx.Response(200,json={'id':MAIL_ID})
        sender=self.sender(send);route=sender.route_hash(NOTICE)
        for _ in range(2):self.assertEqual(sender.send(deepcopy(NOTICE),expected_route=route),dict(outcome='accepted',provider_id=MAIL_ID))
        self.assertEqual(calls[0].content,calls[1].content)
        self.assertEqual(str(calls[0].url),'https://api.resend.com/emails')
        self.assertEqual(calls[0].headers['Idempotency-Key'],'editorlm-trial-retention/'+NOTICE['id'])
        body=json.loads(calls[0].content)
        self.assertEqual(body['to'],['trial-owner@example.invalid'])
        for text in ('2026-12-01 12:30 UTC','לא תתבצע לפני','Deletion will not occur before','credit balance','הקמתה מחדש'):
            self.assertIn(text,body['text'])
        self.assertNotIn(NOTICE['account_id'],body['text']);self.assertNotIn('sources/',body['text'])

    def test_changed_recipient_deadline_identity_and_environment_cannot_reuse_a_claim(self):
        calls=[];sender=self.sender(lambda r:calls.append(r))
        route=sender.route_hash(NOTICE)
        for changed in (dict(NOTICE,announced_not_before='2026-12-02T12:30:00Z'),dict(NOTICE,stage=2),
                        dict(NOTICE,id=MAIL_ID),dict(NOTICE,account_id=MAIL_ID)):
            with self.assertRaises(ValueError):sender.send(changed,expected_route=route)
        other=self.sender(lambda r:calls.append(r),configuration(recipient='different-owner@example.invalid'))
        with self.assertRaises(ValueError):other.send(NOTICE,expected_route=route)
        for changed in (dict(NOTICE,environment='live'),dict(NOTICE,mode='empty',stage=2),dict(NOTICE,stage=True),
                        dict(NOTICE,lead_days=0),dict(NOTICE,extra='private'),dict(NOTICE,id='bad')):
            with self.assertRaises(ValueError):sender.send(changed,expected_route=route)
        self.assertEqual(calls,[])

    def test_empty_and_second_standard_notices_are_final_without_claiming_provider_delivery(self):
        config=configuration(recipient='trial-owner@example.invalid')
        for changed in (dict(NOTICE,mode='empty',lead_days=1),dict(NOTICE,stage=2,lead_days=7)):
            body=notice_body(config,changed)
            self.assertIn('Final trial',body['text']);self.assertIn('התראה אחרונה',body['text'])
            self.assertNotIn('delivered',body['text'])

    def test_unknown_or_redirected_provider_result_is_one_attempt_not_a_delivery_receipt(self):
        for response in (httpx.Response(302,headers={'Location':'https://other.invalid'}),httpx.Response(503),
                         httpx.Response(200,json={'id':'invalid'}),httpx.Response(200,content=b'x'*65537,
                         headers={'content-type':'application/json'})):
            calls=[]
            def send(request):calls.append(request);return response
            sender=self.sender(send)
            self.assertEqual(sender.send(NOTICE,expected_route=sender.route_hash(NOTICE)),dict(outcome='unknown',provider_id=None))
            self.assertEqual(len(calls),1)
        calls=[]
        def fail(request):calls.append(request);raise httpx.ReadTimeout('synthetic lost response')
        sender=self.sender(fail)
        self.assertEqual(sender.send(NOTICE,expected_route=sender.route_hash(NOTICE))['outcome'],'unknown')
        self.assertEqual(len(calls),1)


if __name__=='__main__':unittest.main()
