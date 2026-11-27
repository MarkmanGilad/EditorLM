import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from workspace_billing import BillingDenied, BillingUnavailable, MachineBilling
from workspace_cloud_availability import enabled, require_available
from workspace_warm_pool import WarmPool


class CloudAvailabilityTests(unittest.TestCase):
    def test_legacy_controller_keeps_existing_contract_without_new_calls(self):
        control=SimpleNamespace(configuration={},billing_client=Mock())
        self.assertTrue(enabled(control));control.billing_client.availability.assert_not_called()

    def test_closed_and_unknown_policy_cannot_authorize_entry(self):
        control=SimpleNamespace(configuration={'cloudAvailability':True,'billingControllerId':'controller'},billing_client=Mock())
        control.billing_client.availability.return_value={'enabled':False}
        with self.assertRaises(BillingDenied):require_available(control)
        for value in ({'enabled':'false'},{'enabled':None},{}):
            control.billing_client.availability.return_value=value
            with self.assertRaises(BillingUnavailable):require_available(control)
        control.billing_client.availability.side_effect=BillingUnavailable('synthetic')
        with self.assertRaises(BillingUnavailable):require_available(control)

    def test_closed_pool_does_not_create_and_existing_slot_uses_retirement(self):
        pool=object.__new__(WarmPool)
        pool.worker=threading.Lock();pool.availability=lambda:False
        pool.catalog=SimpleNamespace(read=lambda:{'slots':[]})
        pool._plan=Mock(side_effect=AssertionError('cloud creation is forbidden'))
        self.assertEqual(pool.advance(),{'action':'disabled'});pool._plan.assert_not_called()
        slot={'claim':None,'phase':'ready'}
        pool.catalog.read=lambda:{'slots':[slot]}
        pool._advance=Mock(return_value={'action':'retiring'})
        self.assertEqual(pool.advance(),{'action':'retiring'})
        pool._advance.assert_called_once_with(slot,service_disabled=True)

    def test_zero_machine_reservation_requires_typed_unmetered_receipt(self):
        intent=dict(id='request',account_id='account',workspace_id='workspace',instance_id='instance',cycle_id='cycle',hour_number=0,resource='standard')
        receipt=dict(balance_unit='microcredits',units_per_credit='1000000',state='reserved',reservation_id='request',
            **{k:v for k,v in intent.items() if k!='id'},rate_revision=1,reserved_credit_units='0',charged_credit_units=None,
            measured_microseconds=None,unmetered=True)
        MachineBilling._receipt(intent,receipt,'reserved')
        for change in ({'unmetered':False},{'unmetered':'true'},{'reserved_credit_units':'1'}):
            with self.assertRaises(BillingUnavailable):MachineBilling._receipt(intent,receipt|change,'reserved')
        invalid=dict(receipt);invalid.pop('unmetered')
        with self.assertRaises(BillingUnavailable):MachineBilling._receipt(intent,invalid,'reserved')


if __name__=='__main__':unittest.main()
