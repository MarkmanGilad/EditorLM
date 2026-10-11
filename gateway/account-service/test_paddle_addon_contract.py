"""Latest add-on correlation must remain bound to its complete local contract."""
from copy import deepcopy
from uuid import uuid4
import unittest

from paddle_payment import PaymentEvidenceFault, tags
from paddle_subscription import subscription_observation
from test_paddle_payment import evidence, TARGET_DATA, START, SUBSCRIPTION


class AddonContractTests(unittest.TestCase):
    def setUp(self):
        self.intent,_,self.subscription=evidence('base')
        self.intent.update(subscription_id=SUBSCRIPTION,anchor=START)
        offer=self.intent['offer']|dict(environment='sandbox',kind='capability',credit_units='0',
            provider_price_id='pri_'+'a'*26,product_id='pro_'+'a'*26)
        item=deepcopy(self.subscription['items'][0])
        item['price'].update(id=offer['provider_price_id'],product_id=offer['product_id'])
        self.subscription['items'].append(item)
        self.intent['addon_offers']=[offer]
        self.correlation=tags(TARGET_DATA,self.intent)|dict(editorlm_addon_id=str(uuid4()),
            editorlm_addon_dispatch_id=str(uuid4()),editorlm_addon_quote_sha256='a'*64)
        self.intent['provider_custom_data']=deepcopy(self.correlation)
        self.subscription['custom_data']=deepcopy(self.correlation)

    def observe(self):return subscription_observation(TARGET_DATA,self.intent,self.subscription)

    def test_exact_addon_identity_and_full_items_allow_active_and_retrying_reads(self):
        self.assertEqual(self.observe()['state'],'active')
        self.subscription['status']='past_due'
        self.assertEqual(self.observe()['state'],'retrying')
        self.subscription['items'].pop()
        with self.assertRaises(PaymentEvidenceFault):self.observe()

    def test_provider_cannot_replace_any_locally_bound_identity(self):
        for key in self.correlation:
            with self.subTest(key=key):
                self.subscription['custom_data']=self.correlation|{key:'changed'}
                with self.assertRaises(PaymentEvidenceFault):self.observe()

    def test_mixed_families_and_malformed_local_correlation_are_not_authority(self):
        variants=[self.correlation|dict(editorlm_upgrade_id=str(uuid4())),
            self.correlation|dict(editorlm_renewal_change_id=str(uuid4())),
            self.correlation|dict(editorlm_addon_id='not-a-uuid'),
            self.correlation|dict(editorlm_addon_quote_sha256='not-a-hash'),
            self.correlation|dict(editorlm_account_id=str(uuid4()))]
        for changed in variants:
            with self.subTest(correlation=changed):
                self.intent['provider_custom_data']=changed
                self.subscription['custom_data']=deepcopy(changed)
                with self.assertRaises(PaymentEvidenceFault):self.observe()


if __name__=='__main__':unittest.main()
