"""Item-level deferred consent is visible, validated and immutable on replay."""
from copy import deepcopy
import unittest
from unittest.mock import patch
from uuid import uuid4

from account_gateway import AccountFault
from renewal_change_gateway import snapshot
from renewal_change_routes import PATH
import test_renewal_change_website as renewal_tests
from test_sales_admin import proposal


class DeferredItemsWebsiteTests(unittest.TestCase):
    parse=renewal_tests.RenewalWebsiteTests.parse
    setUp=renewal_tests.RenewalWebsiteTests.setUp
    rpc=renewal_tests.RenewalWebsiteTests.rpc
    quoted=renewal_tests.RenewalWebsiteTests.quoted
    client=renewal_tests.RenewalWebsiteTests.client

    def changes(self):
        self.quoted()
        rows=[]
        for kind,values in [('storage',{'storage_gib':16}),('compute',{'machine_resource':'large'})]:
            offer=proposal(kind=kind,billing_cycle='month',credits='0',name='Keep files <script>bad()</script>',**values)|{
                'credit_units':'0','quantity':1,'currency':'USD','tax_mode':'included','definition_sha256':'d'*64}
            rows.append({'price_id':str(uuid4()),'price_revision':1,'offer':offer})
        self.saved['addon_changes']={'removed':[rows[0]],'retained':[rows[1]]}
        amount=str(int(self.saved['offer']['amount_minor'])+int(rows[1]['offer']['amount_minor']))
        self.saved['money_quote'].update(recurring_amount_minor=amount,next_due_minor=amount)
        return rows

    def test_visible_retained_and_removed_items_and_storage_policy_precede_consent(self):
        self.changes()
        client,_,_=self.client()
        response=client.get(PATH+'/'+self.action)
        self.assertEqual(response.status_code,200,response.text)
        for text in ('Add-ons retained at renewal','Add-ons removed at renewal','no refund','Your files remain',
                'name="consent"','&lt;script&gt;'):
            self.assertIn(text,response.text)
        self.assertNotIn('<script>bad()',response.text)
        self.assertLess(response.text.index('Add-ons removed'),response.text.index('name="consent"'))

    def test_quote_total_cadence_identity_and_complete_offer_are_validated(self):
        rows=self.changes()
        self.assertEqual(snapshot(self.saved,'sandbox'),self.saved)
        for change in ({'retained':[rows[0]],'removed':[rows[0]]}, {'retained':[],'removed':[rows[0]]},
                {'retained':[rows[1]],'removed':None}, {'retained':[rows[1]],'removed':[rows[0]],'extra':True}):
            with self.subTest(change=change),self.assertRaises(AccountFault):
                snapshot(self.saved|{'addon_changes':change},'sandbox')
        for change in ({'billing_cycle':'year'},{'environment':'live'},{'provider_price_id':'private'},
                {'credit_units':'1'},{'quantity':True}):
            altered=deepcopy(self.saved)
            altered['addon_changes']['retained'][0]['offer'].update(change)
            with self.subTest(change=change),self.assertRaises(AccountFault):snapshot(altered,'sandbox')

    def test_changed_item_selection_cannot_be_replayed_as_the_same_consent(self):
        self.changes()
        values={'action_id':self.consent,'quote_sha256':'a'*64,**self.saved['consent_terms']}
        changed=deepcopy(self.saved)|{'state':'accepted','consent_action_id':self.consent}
        # Same amount and document versions do not authorize a different item.
        changed['addon_changes']['removed'][0]['price_id']=str(uuid4())
        with patch.object(self.owner.gateway,'_rpc',return_value=changed),\
                patch.object(self.owner,'get',return_value=self.saved),\
                patch.object(self.owner.purchases,'context'),self.assertRaises(AccountFault):
            self.owner.accept('synthetic-access',self.action,values)
