"""Removal selection, request ownership and browser boundaries without a network."""
from copy import deepcopy
from types import SimpleNamespace
from urllib.parse import urlencode
from uuid import uuid4
import unittest
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from deferred_items_gateway import DeferredItemsGateway, inventory, removal_selection
from deferred_items_routes import register_deferred_items
import test_renewal_change_website as renewal_tests
from test_sales_admin import proposal


def addon():
    return {'price_id':str(uuid4()),'price_revision':1,'offer':proposal(kind='storage',billing_cycle='month',
        credits='0',storage_gib=16,name='Storage <script>bad()</script>')|{'currency':'USD','tax_mode':'included',
        'quantity':1,'credit_units':'0','definition_sha256':'b'*64}}


class SelectionGatewayTests(unittest.TestCase):
    parse=renewal_tests.RenewalWebsiteTests.parse
    rpc=renewal_tests.RenewalWebsiteTests.rpc

    def setUp(self):
        renewal_tests.RenewalWebsiteTests.setUp(self)
        self.subject=DeferredItemsGateway(self.owner)
        self.row=addon()
        self.item['addon_changes']={'retained':[],'removed':[self.row]}
        self.current={'base_price_id':self.price,'base_price_revision':1,'billing_cycle':'month',
            'effective_at':self.item['effective_at'],'addons':[self.row]}

    def test_complete_public_inventory_rejects_unknown_fields_and_inconsistent_items(self):
        self.assertEqual(inventory(self.current,'sandbox'),self.current)
        self.assertIsNone(inventory(None,'sandbox'))
        self.assertEqual(inventory(self.current|{'addons':[]},'sandbox')['addons'],[])
        for change in ({'base_price_revision':True},{'billing_cycle':'year'},{'addons':None},
                {'addons':[self.row,self.row]},{'provider_subscription_id':'private'},
                {'addons':[self.row|{'price_id':self.price}]}):
            with self.subTest(change=change),self.assertRaises(AccountFault):inventory(self.current|change,'sandbox')
        self.owner.purchases.context=Mock()
        self.owner.gateway._rpc=Mock(return_value=self.current)
        self.assertEqual(self.subject.items('owned'),self.current)
        self.owner.gateway._rpc.assert_called_once_with('get_editorlm_subscription_items','owned',{})

    def test_lost_preparation_reply_recovers_same_selection_with_checkout_closed(self):
        stored=None
        def read(token,action): return deepcopy(stored)
        def rpc(name,token,args):
            nonlocal stored
            self.assertEqual(name,'prepare_editorlm_renewal_items')
            self.assertEqual(args,{'p_action_id':self.action,'p_price_id':self.price,'p_revision':1,
                'p_remove_prices':[self.row['price_id']]})
            stored=deepcopy(self.item)
            raise AccountFault('account_service_unavailable')
        self.owner._read=Mock(side_effect=read)
        self.owner.gateway._rpc=Mock(side_effect=rpc)
        self.owner.purchases.context=Mock()
        with self.assertRaises(AccountFault):
            self.subject.prepare('owned',self.action,self.price,1,[self.row['price_id']])
        def closed(token,*,for_new_purchase=False):
            if for_new_purchase: raise AccountFault('checkout_closed')
        self.owner.purchases.context.side_effect=closed
        self.assertEqual(self.subject.prepare('owned',self.action,self.price,1,[self.row['price_id']]),self.item)
        self.assertEqual(self.owner.gateway._rpc.call_count,1)
        for price,selected in ((str(uuid4()),[self.row['price_id']]),(self.price,[str(uuid4())])):
            with self.assertRaisesRegex(AccountFault,'renewal_change_action_conflict'):
                self.subject.prepare('owned',self.action,price,1,selected)

    def test_invalid_selection_never_reaches_account_transport(self):
        self.owner.gateway._rpc=Mock()
        self.owner._read=Mock()
        for selected in ([],None,{},[self.row['price_id']]*2,[None],['bad']):
            with self.subTest(selected=selected),self.assertRaises(AccountFault):
                self.subject.prepare('owned',self.action,self.price,1,selected)
        self.owner._read.assert_not_called()
        self.owner.gateway._rpc.assert_not_called()
        second=str(uuid4())
        self.assertEqual(removal_selection([second,self.row['price_id']]),sorted([second,self.row['price_id']]))


class SelectionRoutesTests(unittest.TestCase):
    def setUp(self):
        self.path='/account/renewal-changes';self.origin='https://account.example.test'
        self.context=SimpleNamespace(access_token='owned',csrf='csrf',locale='en')
        self.row=addon();self.price=str(uuid4());self.action=str(uuid4())
        self.service=Mock()
        self.service.owner.current.return_value=None
        self.service.items.items.return_value={'base_price_id':self.price,'base_price_revision':1,'billing_cycle':'month',
            'effective_at':'2026-12-01T00:00:00Z','addons':[self.row]}
        self.service.prepare_items.return_value={'id':self.action}
        sessions=Mock();sessions.csrf_matches.side_effect=lambda context,value:value=='csrf'
        app=FastAPI()
        app.add_exception_handler(BrowserFault,lambda request,error:HTMLResponse('denied',status_code=403))
        app.add_exception_handler(AccountFault,lambda request,error:HTMLResponse('denied',status_code=403))
        def display(context,body='',*,message='',status=200): return HTMLResponse(body+message,status_code=status)
        def failure(context,error,operation=None): return HTMLResponse(str(operation),status_code=503)
        register_deferred_items(app,sessions,self.service,self.origin,path=self.path,
            identity=lambda request:self.context,display=display,failure=failure)
        self.client=TestClient(app,base_url=self.origin,follow_redirects=False)
        self.addCleanup(self.client.close)

    def post(self,fields=None,*,origin=None):
        values=[('csrf','csrf'),('operation_id',self.action),('price_id',self.price),('price_revision','1')]
        values+=fields if fields is not None else [('remove_prices',self.row['price_id'])]
        return self.client.post(self.path+'/items/prepare',content=urlencode(values),
            headers={'origin':origin or self.origin,'content-type':'application/x-www-form-urlencoded'})

    def test_selector_is_read_only_escaped_and_redirects_existing_work(self):
        response=self.client.get(self.path+'/items')
        self.assertEqual(response.status_code,200)
        self.assertIn('name="remove_prices"',response.text)
        self.assertIn('&lt;script&gt;',response.text)
        self.assertIn('no refund',response.text)
        self.service.prepare_items.assert_not_called()
        self.service.owner.current.return_value={'id':self.action,'state':'uncertain'}
        response=self.client.get(self.path+'/items')
        self.assertEqual(response.status_code,303)
        self.assertEqual(response.headers['location'],self.path+'/'+self.action)

    def test_owned_selection_reaches_preview_without_confirming_or_charging(self):
        second=str(uuid4())
        response=self.post([('remove_prices',self.row['price_id']),('remove_prices',second)])
        self.assertEqual(response.status_code,303)
        self.service.prepare_items.assert_called_once_with(self.context,self.action,self.price,1,sorted([self.row['price_id'],second]))
        self.service.confirm.assert_not_called()
        self.assertEqual(response.headers['location'],self.path+'/'+self.action)

    def test_origin_csrf_duplicates_empty_and_extra_fields_do_not_prepare(self):
        self.assertEqual(self.post(origin='https://foreign.example').status_code,403)
        self.assertEqual(self.post([('csrf','wrong'),('remove_prices',self.row['price_id'])]).status_code,403)
        self.assertEqual(self.post([('unexpected','value')]).status_code,403)
        self.assertEqual(self.post([]).status_code,409)
        self.assertEqual(self.post([('remove_prices',self.row['price_id'])]*2).status_code,409)
        self.assertEqual(self.client.get(self.path+'/items?extra=1').status_code,403)
        self.service.prepare_items.assert_not_called()

    def test_uncertain_preparation_links_the_original_operation(self):
        self.service.prepare_items.side_effect=AccountFault('account_service_unavailable')
        response=self.post()
        self.assertEqual(response.status_code,503)
        self.assertIn(self.action,response.text)
