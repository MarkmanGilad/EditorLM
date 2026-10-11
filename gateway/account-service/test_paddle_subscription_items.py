"""Multi-item lifecycle evidence must match all locally owned snapshots."""
from copy import deepcopy
import unittest

from paddle_payment import PaymentEvidenceFault
from paddle_subscription import subscription_observation
from test_paddle_payment import evidence, TARGET_DATA, START, SUBSCRIPTION


class SubscriptionItemsTests(unittest.TestCase):
    def setUp(self):
        self.intent,_,self.subscription=evidence('base')
        self.intent.update(subscription_id=SUBSCRIPTION,anchor=START,addon_offers=[])
        for index,kind in enumerate(('capability','storage','compute')):
            offer=self.intent['offer']|dict(environment='sandbox',kind=kind,provider_price_id='pri_'+str(index)*26,
                product_id='pro_'+str(index)*26,credit_units='0',amount_minor=str(100*(index+1)))
            item=deepcopy(self.subscription['items'][0])
            item['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'],
                unit_price={'amount':offer['amount_minor'],'currency_code':'USD'})
            self.intent['addon_offers'].append(offer)
            self.subscription['items'].append(item)

    def normalize(self,intent=None,value=None):
        return subscription_observation(TARGET_DATA,intent or self.intent,value or self.subscription)

    def test_all_known_items_are_checked_independent_of_provider_order(self):
        original=deepcopy((self.intent,self.subscription))
        result=self.normalize()
        self.assertEqual(result['state'],'active')
        self.assertEqual(result,self.normalize(value=self.subscription|{'items':list(reversed(self.subscription['items']))}))
        self.assertEqual((self.intent,self.subscription),original)
        self.assertNotIn('addon_offers',result)  # Configuration is not paid entitlement evidence.

    def test_missing_duplicate_extra_and_unowned_items_are_rejected(self):
        items=self.subscription['items']
        for changed in (items[:-1],items+[items[-1]],items[:-1]+[items[0]],[],None):
            with self.subTest(items=changed),self.assertRaises(PaymentEvidenceFault):
                self.normalize(value=self.subscription|{'items':changed})
        with self.assertRaises(PaymentEvidenceFault):
            self.normalize(intent=self.intent|{'addon_offers':[]})
        foreign=deepcopy(self.subscription);foreign['items'][1]['price']['id']='pri_'+'z'*26
        with self.assertRaises(PaymentEvidenceFault):self.normalize(value=foreign)

    def test_every_addon_price_and_quantity_must_match_immutable_terms(self):
        for index in range(1,4):
            for field,value in (('quantity',True),('quantity',2),('recurring',False),('trial_dates',{}),('status','trialing')):
                changed=deepcopy(self.subscription);changed['items'][index][field]=value
                with self.subTest(index=index,field=field,value=value),self.assertRaises(PaymentEvidenceFault):self.normalize(value=changed)
            for field,value in (('unit_price',{'amount':'1','currency_code':'USD'}),('product_id','pro_'+'z'*26),
                    ('billing_cycle',{'interval':'year','frequency':1}),('tax_mode','external')):
                changed=deepcopy(self.subscription);changed['items'][index]['price'][field]=value
                with self.subTest(index=index,field=field),self.assertRaises(PaymentEvidenceFault):self.normalize(value=changed)

    def test_malformed_local_item_contract_cannot_authorize_provider_items(self):
        for changed in (None,{},[None],self.intent['addon_offers']*34):
            with self.subTest(addons=changed),self.assertRaises(PaymentEvidenceFault):
                self.normalize(intent=self.intent|{'addon_offers':changed})
        for field,value in (('environment','live'),('billing_cycle','year'),('credit_units','1'),('kind','base')):
            intent=deepcopy(self.intent);intent['addon_offers'][0][field]=value
            with self.subTest(field=field),self.assertRaises(PaymentEvidenceFault):self.normalize(intent=intent)
        intent=deepcopy(self.intent);intent['addon_offers'][0]['provider_price_id']=intent['offer']['provider_price_id']
        with self.assertRaises(PaymentEvidenceFault):self.normalize(intent=intent)

    def test_terminal_and_retrying_states_still_require_all_owned_items(self):
        for status,expected in (('past_due','retrying'),('canceled','ended')):
            value=self.subscription|dict(status=status,canceled_at=START if status=='canceled' else None)
            self.assertEqual(self.normalize(value=value)['state'],expected)
            value=deepcopy(value);value['items'][2]['price']['status']='archived'
            self.assertEqual(self.normalize(value=value)['state'],expected)
            value['items'].pop()
            with self.assertRaises(PaymentEvidenceFault):self.normalize(value=value)


if __name__=='__main__':unittest.main()
