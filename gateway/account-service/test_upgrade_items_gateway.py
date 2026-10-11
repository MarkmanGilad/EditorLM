"""Public full-item upgrade consent contains no private payment references."""
from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from subscription_upgrade_gateway import snapshot
from subscription_upgrade_routes import register_subscription_upgrades,PATH
import test_subscription_upgrade_gateway as upgrade_tests
from test_deferred_items_selection import addon


class UpgradeItemsGatewayTests(unittest.TestCase):
    parse=upgrade_tests.UpgradeGatewayTests.parse
    rpc=upgrade_tests.UpgradeGatewayTests.rpc
    quoted=upgrade_tests.UpgradeGatewayTests.quoted

    def setUp(self):
        upgrade_tests.UpgradeGatewayTests.setUp(self)
        self.consent_values=self.quoted()
        self.row=addon()
        self.saved['retained_addons']=[self.row]
        self.saved['money_quote'].update(new_cycle_amount_minor='2000',recurring_amount_minor='2000',due_minor='1500')

    def test_public_snapshot_validates_complete_price_without_changing_credit_allocation(self):
        self.assertEqual(snapshot(self.saved,'sandbox'),self.saved)
        self.assertEqual(self.upgrades.get('synthetic-access',self.action),self.saved)
        self.assertEqual(self.saved['credit_quote']['grant_credit_units'],'2000000000')
        for change in ({'retained_addons':[]},{'retained_addons':None},{'retained_addons':[self.row,self.row]},
                {'retained_addons':[self.row|{'price_id':self.price}]},
                {'retained_addons':[self.row|{'offer':self.row['offer']|{'provider_price_id':'private'}}]}):
            with self.subTest(change=change),self.assertRaises(AccountFault):snapshot(self.saved|change,'sandbox')

    def test_consent_recovery_preserves_the_exact_addon_list(self):
        self.lose='accept_editorlm_subscription_upgrade'
        with self.assertRaises(AccountFault):self.upgrades.accept('synthetic-access',self.action,self.consent_values)
        self.context['checkout_enabled']=False
        accepted=self.upgrades.accept('synthetic-access',self.action,self.consent_values)
        self.assertEqual(accepted['retained_addons'],[self.row])
        self.assertEqual(sum(name=='accept_editorlm_subscription_upgrade' for name,_ in self.calls),1)

    def test_changed_addon_terms_cannot_be_returned_as_the_same_consent(self):
        original=self.upgrades.gateway._rpc
        def rpc(name,*args):
            value=original(name,*args)
            if name=='accept_editorlm_subscription_upgrade':
                value=deepcopy(value);value['retained_addons'][0]['offer']['name']='Changed addon'
            return value
        self.upgrades.gateway._rpc=rpc
        with self.assertRaisesRegex(AccountFault,'account_response_invalid'):
            self.upgrades.accept('synthetic-access',self.action,self.consent_values)

    def test_review_displays_retained_addon_price_escapes_names_and_has_no_payment_references(self):
        context=SimpleNamespace(user_id='synthetic-owner',access_token='synthetic-access',csrf='synthetic-csrf',locale='en')
        service=SimpleNamespace(owner=SimpleNamespace(get=Mock(return_value=self.saved)),purchases=self.purchases)
        sessions=SimpleNamespace(read=lambda cookie:context)
        def page(title,message='',**kwargs):return HTMLResponse(title+message+kwargs.get('form',''),status_code=kwargs.get('status',200))
        app=FastAPI();register_subscription_upgrades(app,sessions,service,'https://test-account.editorlm.com',page)
        with TestClient(app,base_url='https://test-account.editorlm.com') as client:
            response=client.get(PATH+'/'+self.action)
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Add-ons retained in the new billing cycle',response.text)
        self.assertIn('Storage &lt;script&gt;bad()&lt;/script&gt;',response.text)
        self.assertNotIn('<script>bad()</script>',response.text)
        self.assertIn('USD 10.00',response.text)
        self.assertNotIn('transaction_id',response.text)
