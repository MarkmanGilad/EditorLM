"""Offline constructor, isolation and fail-closed response boundaries."""
from copy import deepcopy
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from account_gateway import AccountFault
from checkout_control import CheckoutControl
from test_account_deployment import TARGET, USER, environment, load_main


class CheckoutControlTests(unittest.TestCase):
    def test_production_exposes_closure_but_does_not_invent_payment_configuration(self):
        with patch('web_app.create_app', return_value='app') as create:
            self.assertEqual(load_main(environment()).app, 'app')
        flow, origin, gateway = create.call_args.args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        service = create.call_args.kwargs['checkout_control']
        self.assertIs(service.store, flow.store)
        self.assertIs(service.gateway, gateway)
        self.assertEqual(service.deployment.web_origin, origin)
        self.assertIsNone(service.purchases)
        self.assertIsNone(service.checkout)
        self.assertIsNone(service.webhook)
        self.assertIsNone(service.catalog)

    def service(self, response):
        def forbidden(*args): self.fail('unconfigured readiness attempted a provider or database action')
        store = SimpleNamespace(ledger_unit='microcredits', checkout_readiness=forbidden)
        gateway = SimpleNamespace(ledger_unit='microcredits', deployment=TARGET, admin_context=lambda _: False,
                                  _rpc=lambda *args: deepcopy(response))
        return CheckoutControl(store, gateway, TARGET)

    def test_unbound_status_stays_closed_without_provider_calls_and_refuses_opening(self):
        response = {'target': None, 'policy': None, 'catalog_sha256': 'a' * 64, 'enabled': False, 'revision': 0,
                    'offer_count': 0, 'problems': ['purchase_deployment_unconfigured']}
        service = self.service(response)
        context = SimpleNamespace(user_id=USER, access_token='synthetic')
        result = service.status(context)
        self.assertFalse(result['enabled'])
        self.assertFalse(result['worker_healthy'])
        self.assertEqual(len(result['runtime_problems']), 4)
        with self.assertRaisesRegex(AccountFault, 'checkout_not_ready'):
            service._ready(context)
        for changed in ({'revision': True}, {'enabled': 0}, {'offer_count': -1}, {'problems': [{}]},
                        {'target': {'environment': 'sandbox', 'project_ref': 'z' * 20, 'account_origin': TARGET.web_origin}}):
            with self.subTest(changed=changed), self.assertRaises(AccountFault):
                self.service(response | changed).status(context)

    def test_closure_uses_only_authorized_rpc_even_without_provider_connections(self):
        service = self.service({'enabled': False, 'revision': 2})
        calls = []
        def rpc(name, token, values):
            calls.append((name, values))
            return {'enabled': False, 'revision': 2}
        service.gateway._rpc = rpc
        result = service.close(SimpleNamespace(user_id=USER, access_token='synthetic'), 1, True, USER, 'Synthetic stop')
        self.assertEqual(result, {'enabled': False, 'revision': 2})
        self.assertEqual([name for name, _ in calls], ['admin_close_editorlm_checkout'])

    def test_cross_component_or_legacy_authority_cannot_construct_gate(self):
        service = self.service({})
        with self.assertRaises(ValueError):
            CheckoutControl(SimpleNamespace(ledger_unit='tokens'), service.gateway, TARGET)
        with self.assertRaises(ValueError):
            CheckoutControl(service.store, service.gateway, TARGET, purchases=SimpleNamespace(gateway=object()))
        with self.assertRaises(ValueError):
            CheckoutControl(service.store, service.gateway, TARGET, webhook=SimpleNamespace(store=object()))


if __name__ == '__main__': unittest.main()
