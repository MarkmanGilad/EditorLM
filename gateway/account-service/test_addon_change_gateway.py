from unittest import TestCase
from unittest.mock import Mock
from uuid import UUID

from account_gateway import AccountFault
from addon_change_gateway import AddonChangeGateway


class AddonCatalogGatewayTests(TestCase):
    def setUp(self):
        self.purchases=Mock()
        self.subject=AddonChangeGateway(self.purchases)
        self.row=dict(price_id=str(UUID(int=1)),price_revision=1,name='Storage',kind='storage',
            amount_minor='1000',billing_cycle='month',credit_units='0',storage_gib=32,capability_id=None,machine_resource=None)

    def test_pagination_preserves_unseen_fifty_first_offer(self):
        rows=[self.row|dict(price_id=str(UUID(int=i))) for i in range(1,52)]
        self.purchases.gateway._rpc.return_value=rows
        first,cursor=self.subject.offers('owner')
        self.assertEqual(first,rows[:50])
        self.assertEqual(cursor,rows[49]['price_id'])
        self.purchases.gateway._rpc.return_value=rows[50:]
        last,cursor2=self.subject.offers('owner',cursor)
        self.assertEqual(last,rows[50:])
        self.assertIsNone(cursor2)
        self.purchases.gateway._rpc.assert_called_with('list_editorlm_addon_offers','owner',{'p_after':cursor})
        self.purchases.context.assert_called_with('owner',for_new_purchase=True)

    def test_invalid_inventory_cannot_be_rendered_as_an_offer(self):
        for change in (dict(credit_units='1'),dict(price_revision=True),dict(amount_minor='1.00'),dict(kind='base'),
                       dict(billing_cycle='once'),dict(storage_gib=True),dict(capability_id='medical.il-disability'),
                       dict(provider_price_id='private'),dict(name=''),dict(machine_resource='large')):
            self.purchases.gateway._rpc.return_value=[self.row|change]
            with self.subTest(change=change),self.assertRaises(AccountFault):self.subject.offers('owner')
        self.purchases.gateway._rpc.return_value=[self.row,self.row]
        with self.assertRaises(AccountFault):self.subject.offers('owner')
        self.purchases.gateway._rpc.return_value=[self.row]
        with self.assertRaises(AccountFault):self.subject.offers('owner',self.row['price_id'])

    def test_absent_current_request_does_not_require_checkout_open(self):
        self.purchases.gateway._rpc.return_value=None
        self.assertIsNone(self.subject.current('owner'))
        self.purchases.context.assert_called_once_with('owner')
        self.purchases.gateway._rpc.assert_called_once_with('get_editorlm_current_addon_change','owner',{})
