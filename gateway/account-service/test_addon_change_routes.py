from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from addon_change_routes import PATH, register_addon_changes
from browser_sessions import BrowserFault


class AddonRoutesTests(unittest.TestCase):
    def setUp(self):
        self.origin = 'https://accounts.example.test'
        self.operation, self.price = str(uuid4()), str(uuid4())
        self.context = SimpleNamespace(access_token='private-access-token', user_id=str(uuid4()), csrf='csrf-value', locale='en')
        self.item = dict(id=self.operation, state='quoted', expires_at='2026-10-10T12:15:00Z',
            offer=dict(kind='storage',name='<script>alert(1)</script>', amount_minor='2000', billing_cycle='month',
                       terms_version='terms-v1', privacy_version='privacy-v1'), quote_sha256='a'*64,
            money_quote=dict(charge_minor='1700', existing_credit_applied_minor='200', due_now_minor='1500',
                recurring_amount_minor='3000', next_due_minor='3000', paid_end='2026-11-01T12:00:00Z'))
        self.service = Mock()
        self.service.owner.current.return_value = None
        self.service.owner.offers.return_value = ([],None)
        self.service.owner.get.return_value = self.item
        self.service.prepare.return_value = self.item
        self.service.confirm.return_value = self.item
        self.service.send.return_value = self.item
        self.service.purchases.configuration.legal.return_value = {
            kind:dict(version=kind+'-v1', url='/legal/'+kind+'-v1') for kind in ('terms', 'privacy')}
        sessions = Mock()
        sessions.read.return_value = self.context
        sessions.csrf_matches.side_effect = lambda context, value: value==context.csrf
        app = FastAPI()
        for error in (AccountFault, BrowserFault):
            app.add_exception_handler(error, lambda request, error: HTMLResponse('denied', status_code=403))
        def page(title, message='', **kwargs):
            return HTMLResponse(title+message+kwargs.get('form',''), status_code=kwargs.get('status',200))
        register_addon_changes(app, sessions, self.service, self.origin, page)
        self.client = TestClient(app, base_url=self.origin, follow_redirects=False)
        self.addCleanup(self.client.close)
        self.consent = dict(csrf=self.context.csrf, action_id=str(uuid4()), quote_sha256='a'*64,
            terms_version='terms-v1', privacy_version='privacy-v1', consent='yes')

    def test_storage_payment_does_not_claim_resource_completion(self):
        self.item['state']='applied'
        response=self.client.get(PATH+'/'+self.operation)
        self.assertEqual(response.status_code,200)
        self.assertIn('Payment confirmation does not confirm that disk expansion has finished.',response.text)
        self.assertIn('href="/cloud/storage"',response.text)
        self.service.send.assert_not_called()

    def post(self, suffix, fields, *, origin=None):
        return self.client.post(PATH+suffix, data=fields, headers={'origin':origin or self.origin})

    def test_quote_distinguishes_proration_credit_cash_and_total_renewal_and_escapes(self):
        response = self.client.get(PATH+'/'+self.operation)
        self.assertEqual(response.status_code, 200)
        for value in ('USD 17.00','USD 2.00','USD 15.00','USD 30.00',
                      'Total subscription renewal price','2026-11-01 12:00 UTC',
                      '&lt;script&gt;alert(1)&lt;/script&gt;', 'name="quote_sha256"', '/legal/terms-v1'):
            self.assertIn(value, response.text)
        self.assertNotIn('<script>', response.text)
        self.assertNotIn(self.context.access_token, response.text)
        self.service.prepare.assert_not_called()
        self.service.confirm.assert_not_called()

    def test_forged_forms_never_reach_consent_service(self):
        endpoint = '/'+self.operation+'/confirm'
        for values in (self.consent|{'csrf':'wrong'}, self.consent|{'consent':'no'},
                       self.consent|{'amount_minor':'1'}, {k:v for k,v in self.consent.items() if k!='consent'}):
            self.assertEqual(self.post(endpoint, values).status_code, 403)
        self.assertEqual(self.post(endpoint, self.consent, origin='https://foreign.example').status_code, 403)
        self.assertEqual(self.post(endpoint+'?price=1', self.consent).status_code, 403)
        self.assertEqual(self.client.post(PATH+endpoint, content='csrf=x&csrf=y', headers={
            'origin':self.origin, 'content-type':'application/x-www-form-urlencoded'}).status_code, 403)
        self.service.confirm.assert_not_called()
        response = self.post(endpoint, self.consent)
        self.assertEqual(response.status_code, 303)
        self.service.confirm.assert_called_once_with(self.context, self.operation,
            {key:value for key,value in self.consent.items() if key not in ('csrf','consent')})

    def test_lost_preparation_retry_keeps_same_identity_and_price(self):
        self.service.prepare.side_effect = AccountFault('addon_preview_unavailable')
        fields = dict(csrf=self.context.csrf, operation_id=self.operation, price_id=self.price, price_revision='1')
        response = self.post('/prepare', fields)
        self.assertEqual(response.status_code, 409)
        self.assertIn('name="operation_id" value="'+self.operation+'"', response.text)
        self.assertIn('name="price_id" value="'+self.price+'"', response.text)
        self.assertNotIn('addon_preview_unavailable', response.text)

    def test_terminal_and_accepted_states_do_not_offer_new_consent(self):
        for state in ('accepted','cancelled','expired','dispatching','uncertain','observed','rejected','applied'):
            self.item['state'] = state
            response = self.client.get(PATH+'/'+self.operation)
            self.assertEqual(response.status_code, 200)
            self.assertNotIn('name="consent"', response.text)
            if state=='accepted':
                self.assertIn('has not been purchased or activated', response.text)
                self.assertIn('/cancel', response.text)
                self.assertIn('/send', response.text)
                self.assertIn('Purchase add-on', response.text)
            else:
                self.assertNotIn('/cancel', response.text)
                self.assertNotIn('/send', response.text)
        self.context.locale='he'
        self.item['state']='accepted'
        self.assertIn('התוספת טרם נרכשה או הופעלה', self.client.get(PATH+'/'+self.operation).text)

    def test_purchase_requires_same_origin_csrf_and_closed_form(self):
        endpoint='/'+self.operation+'/send'
        for fields in ({},dict(csrf='wrong'),dict(csrf=self.context.csrf,amount_minor='1')):
            self.assertEqual(self.post(endpoint,fields).status_code,403)
        self.assertEqual(self.post(endpoint,dict(csrf=self.context.csrf),origin='https://foreign.example').status_code,403)
        self.assertEqual(self.post(endpoint+'?price=1',dict(csrf=self.context.csrf)).status_code,403)
        self.service.send.assert_not_called()
        self.assertEqual(self.post(endpoint,dict(csrf=self.context.csrf)).status_code,303)
        self.service.send.assert_called_once_with(self.context,self.operation)

    def test_changed_legal_versions_require_new_review(self):
        documents = deepcopy(self.service.purchases.configuration.legal.return_value)
        documents['terms']['version']='terms-v2'
        self.service.purchases.configuration.legal.return_value=documents
        response=self.client.get(PATH+'/'+self.operation)
        self.assertIn('The terms changed.',response.text)
        self.assertNotIn('name="consent"',response.text)
        self.item['state']='accepted'
        response=self.client.get(PATH+'/'+self.operation)
        self.assertIn('The terms changed.',response.text)
        self.assertNotIn('/send',response.text)
        self.service.send.assert_not_called()

    def test_catalog_browsing_is_read_only_and_keeps_pagination(self):
        self.service.owner.offers.return_value=([dict(price_id=self.price,price_revision=2,name='<b>Storage</b>',
            amount_minor='700',billing_cycle='month',kind='storage',storage_gib=32)],self.price)
        response=self.client.get(PATH)
        self.assertEqual(response.status_code,200)
        for value in ('&lt;b&gt;Storage&lt;/b&gt;','32 GiB','USD 7.00','name="price_revision" value="2"',
                      PATH+'?after='+self.price):self.assertIn(value,response.text)
        self.service.prepare.assert_not_called()
        self.service.preview.assert_not_called()
        self.client.get(PATH+'?after='+self.price)
        self.service.owner.offers.assert_called_with(self.context.access_token,self.price)
        for query in ('?unexpected=1','?after='+self.price+'&after='+self.price,'?after=not-an-id'):
            self.assertEqual(self.client.get(PATH+query).status_code,403)

    def test_catalog_recovers_existing_request_before_new_offer_admission(self):
        self.service.owner.current.return_value=self.item
        response=self.client.get(PATH)
        self.assertEqual(response.status_code,303)
        self.assertEqual(response.headers['location'],PATH+'/'+self.operation)
        self.service.owner.offers.assert_not_called()
        self.service.prepare.assert_not_called()


if __name__=='__main__':
    unittest.main()
