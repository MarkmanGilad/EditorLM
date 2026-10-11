import copy
from html.parser import HTMLParser
from types import SimpleNamespace
import unittest
from uuid import uuid4

from ocr_admin_views import overview, confirmation, checked_job, checked_preview


class Forms(HTMLParser):
    def __init__(self,body):
        super().__init__();self.forms=[];self.current=None;self.feed(body)
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='form':
            if self.current is not None:raise AssertionError('nested form')
            self.current={'action':attrs['action'],'method':attrs['method'],'fields':{}}
        if self.current is not None and tag in ('input','select'):
            self.current['fields'][attrs['name']]=attrs.get('value')
    def handle_endtag(self,tag):
        if tag=='form':self.forms.append(self.current);self.current=None


class OcrAdminViewTests(unittest.TestCase):
    def setUp(self):
        self.actor=str(uuid4());self.owner=str(uuid4());self.job=str(uuid4());self.attempt=str(uuid4());self.receipt=str(uuid4())
        self.context=SimpleNamespace(user_id=self.actor,locale='en',csrf='csrf<&"',access_token='NEVER-RENDER-ACCESS-TOKEN')
        self.status=dict(id=self.job,owner=self.owner,state='submission_unknown',attempt_id=self.attempt,
                         sha='a'*64,pages=2,provider_id=None)
        self.preview=dict(id=self.receipt,digest='b'*64,expires=1060,
            proposal=dict(receipt_id=self.receipt,owner=self.owner,job_id=self.job,attempt_id=self.attempt,
                          payload_sha256='a'*64,pages=2,operator_id=self.actor,evidence_sha256='c'*64,
                          decision='not_accepted',provider_id=None))

    def test_lookup_recovery_and_preview_forms_use_existing_admin_paths_and_csrf(self):
        body=overview(self.context,self.status);forms=Forms(body)
        self.assertIsNone(forms.current)
        self.assertEqual([form['action'] for form in forms.forms],['/admin/ocr/lookup','/admin/ocr/receipt','/admin/ocr/preview'])
        for form in forms.forms:
            self.assertEqual(form['method'],'post');self.assertEqual(form['fields']['csrf'],self.context.csrf)
        self.assertEqual(forms.forms[-1]['fields']['job_id'],self.job)
        self.assertNotIn('owner',forms.forms[-1]['fields'])
        self.assertNotIn(self.context.access_token,body)
        self.assertIn('A timeout or 404 alone',body)
        self.assertIn('evidence_verified',body)

    def test_confirmation_transmits_only_id_digest_and_confirmation_not_mutable_proposal(self):
        body=confirmation(self.context,self.preview,now=1000);form=Forms(body).forms[0]
        self.assertEqual(form['action'],'/admin/ocr/apply')
        self.assertEqual(form['fields'],dict(csrf=self.context.csrf,preview_id=self.receipt,confirmed_digest='b'*64,confirmed='yes'))
        for value in (self.owner,self.job,self.attempt,'a'*64,'c'*64):self.assertIn(value,body)
        self.assertNotIn(self.context.access_token,body)

    def test_delivered_or_completed_work_never_offers_a_new_reconciliation_decision(self):
        for state in ('running','delivering','delivered','acknowledged','failed','reconciling'):
            body=overview(self.context,self.status | {'state':state})
            self.assertNotIn('/admin/ocr/preview',body)
        body=overview(self.context,self.status | {'state':'authorizing'})
        self.assertNotIn('value="operation_found"',body)
        self.assertNotIn('value="provider_failed"',body)
        self.assertIn('value="not_accepted"',body)

    def test_expiry_and_unknown_response_preserve_the_same_confirmation(self):
        expired=confirmation(self.context,self.preview,now=1060)
        self.assertNotIn('/admin/ocr/apply',expired)
        self.assertIn('has expired',expired)
        uncertain=confirmation(self.context,self.preview,now=1200,uncertain=True)
        self.assertIn('/admin/ocr/apply',uncertain)
        self.assertIn('do not create a replacement',uncertain)
        self.assertNotIn('preparing a new decision',uncertain)
        pending=self.preview | {'state':'applying','result':None}
        self.assertIn('/admin/ocr/apply',confirmation(self.context,pending,now=1200))

    def test_completed_receipt_has_no_apply_button_and_requires_consistent_result(self):
        value=self.preview | {'state':'applied','result':dict(receipt_id=self.receipt,job_id=self.job,status='failed')}
        body=confirmation(self.context,value,now=1200)
        self.assertNotIn('/admin/ocr/apply',body);self.assertIn('recorded and completed',body)
        value['result']['job_id']=str(uuid4())
        with self.assertRaises(ValueError):confirmation(self.context,value,now=1200)

    def test_private_or_malformed_metadata_and_other_operator_previews_are_refused(self):
        for changes in ({'pages':True},{'pages':17},{'sha':'<script>bad</script>'},{'source_text':'private text'}):
            with self.assertRaises(ValueError):checked_job(self.status | changes)
        for changes in ({'expires':float('nan')},{'expires':float('inf')},{'digest':'bad'},{'extra':'private'}):
            with self.assertRaises(ValueError):checked_preview(self.preview | changes,self.actor)
        with self.assertRaises(ValueError):checked_preview(self.preview,str(uuid4()))

    def test_hebrew_confirmation_and_escaped_csrf_have_the_same_action_contract(self):
        self.context.locale='he'
        body=confirmation(self.context,copy.deepcopy(self.preview),now=1000)
        self.assertIn('אישור ההחלטה המוצגת',body)
        self.assertIn('csrf&lt;&amp;&quot;',body)
        self.assertEqual(Forms(body).forms[0]['fields']['csrf'],self.context.csrf)


if __name__=='__main__':unittest.main()
