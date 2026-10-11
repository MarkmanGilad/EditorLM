"""A renewal reference is correlation only; SQL and provider facts still bind it."""
from copy import deepcopy
import unittest

from paddle_payment import PaymentEvidenceFault, payment_observation, tags
import test_paddle_payment as fixtures
import test_payment_worker as worker_fixtures


class RenewalPaymentReviewTests(unittest.TestCase):
    def fixture(self):
        intent,transaction,subscription=fixtures.evidence('base')
        change='d1000000-0000-4000-8000-000000000001'
        custom=tags(fixtures.TARGET_DATA,intent)|{'editorlm_renewal_change_id':change,
            'editorlm_renewal_dispatch_id':'d1000000-0000-4000-8000-000000000002',
            'editorlm_renewal_quote_sha256':'a'*64}
        intent.update(subscription_id=fixtures.SUBSCRIPTION,anchor=fixtures.START,
            renewal_change_id=change,provider_custom_data=custom)
        transaction.update(id='txn_'+'r'*26,origin='subscription_recurring',custom_data=deepcopy(custom),
            billing_period={'starts_at':fixtures.END,'ends_at':'2026-12-10T00:00:00.123456Z'})
        subscription['custom_data']=deepcopy(custom)
        return intent,transaction,subscription

    def test_financial_projection_carries_only_matching_durable_change_identity(self):
        intent,transaction,subscription=self.fixture()
        observed=payment_observation(fixtures.TARGET_DATA,intent,transaction,subscription,renewal=True)
        self.assertEqual(observed['renewal_change_id'],intent['renewal_change_id'])
        for bad in ('d1000000-0000-4000-8000-000000000099','bad',42):
            with self.subTest(bad=bad),self.assertRaises(PaymentEvidenceFault):
                payment_observation(fixtures.TARGET_DATA,intent|{'renewal_change_id':bad},transaction,subscription,renewal=True)
        changed=deepcopy(transaction)
        changed['custom_data']['editorlm_account_id']='d1000000-0000-4000-8000-000000000099'
        with self.assertRaises(PaymentEvidenceFault):
            payment_observation(fixtures.TARGET_DATA,intent,changed,subscription,renewal=True)

    def test_malformed_provider_reference_never_reaches_lookup_or_settlement(self):
        test=worker_fixtures.WorkerTests('test_verified_transaction_and_subscription_feed_one_atomic_settlement')
        test.setUp(); self.addCleanup(test.doCleanups)
        test.transaction['origin']='subscription_recurring'
        test.transaction['billing_period']={'starts_at':fixtures.END,'ends_at':'2026-12-10T00:00:00.123456Z'}
        test.transaction['custom_data']['editorlm_renewal_change_id']='not-a-uuid'
        self.assertEqual(test.worker.process_one(),'attention')
        self.assertNotIn('lookup',[name for name,_ in test.store.calls])
        self.assertNotIn('settle',[name for name,_ in test.store.calls])


if __name__=='__main__':unittest.main()
