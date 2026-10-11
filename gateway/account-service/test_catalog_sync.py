"""Offline catalog configuration and target/lifecycle boundaries.

HTTP/SQL/action acceptance lives in scripts/verify-catalog-sync.py.
"""
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx

from account_gateway import AccountGateway
from catalog_sync import CatalogSync, catalog_configuration
from paddle_api import PaddleConfiguration
from paddle_catalog import PaddleCatalogAPI
from test_account_deployment import TARGET, environment, load_main
from test_paddle_api import KEY
from test_auth import MemoryStore
from test_browser import BrowserProvider
from email_signin import EmailSignIn
from web_app import create_app
from fastapi.testclient import TestClient


class CatalogConfigurationTests(unittest.TestCase):
    def test_catalog_configuration_is_separate_and_has_no_checkout_token(self):
        value = json.dumps({'environment': 'sandbox', 'api_key': KEY})
        self.assertIsNone(catalog_configuration({'EDITORLM_PADDLE_CONFIGURATION': value}, TARGET))
        configured = catalog_configuration({'EDITORLM_PADDLE_CATALOG_CONFIGURATION': value}, TARGET)
        self.assertEqual(configured, PaddleConfiguration(TARGET, 'sandbox', KEY))
        for raw in ('{}', '{bad', json.dumps({'environment': 'live', 'api_key': KEY}),
                    json.dumps({'environment': 'sandbox', 'api_key': KEY, 'client_token': 'test_' + 'a' * 24})):
            with self.subTest(raw=raw[:12]), self.assertRaises(ValueError):
                catalog_configuration({'EDITORLM_PADDLE_CATALOG_CONFIGURATION': raw}, TARGET)

    def test_production_wiring_can_prepare_catalog_while_sales_are_unconfigured(self):
        values = environment() | {'EDITORLM_PADDLE_CATALOG_CONFIGURATION': json.dumps({'environment': 'sandbox', 'api_key': KEY})}
        # Constructors send nothing; the HTTP class is replaced to catch any
        # unexpected attempt while building the production application graph.
        transport = httpx.MockTransport(lambda _: self.fail('unexpected provider call'))
        real_api = PaddleCatalogAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=transport)
        self.addCleanup(real_api.close)
        with patch('web_app.create_app', return_value='app') as create, patch('paddle_catalog.PaddleCatalogAPI', return_value=real_api):
            self.assertEqual(load_main(values).app, 'app')
        flow, origin, gateway = create.call_args.args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        service = create.call_args.kwargs['catalog_sync']
        self.assertIs(service.store, flow.store)
        self.assertIs(service.gateway, gateway)
        self.assertEqual(service.target['account_origin'], origin)
        self.assertIsNone(create.call_args.kwargs['purchases'])
        self.assertIsNone(create.call_args.kwargs['paddle_checkout'])

    def test_bad_catalog_config_does_not_disable_free_account_flow(self):
        with patch('web_app.create_app', return_value='app') as create:
            load_main(environment() | {'EDITORLM_PADDLE_CATALOG_CONFIGURATION': '{bad'})
        flow, _, gateway = create.call_args.args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        self.assertIsNone(create.call_args.kwargs['catalog_sync'])

    def test_target_mismatch_and_service_resource_cleanup(self):
        api = PaddleCatalogAPI(PaddleConfiguration(TARGET, 'sandbox', KEY),
                               transport=httpx.MockTransport(lambda _: self.fail('unexpected provider call')))
        self.addCleanup(api.close)
        gateway = AccountGateway(TARGET.supabase_origin + '/rest/v1', 'sb_publishable_fixture',
                                 deployment=TARGET, ledger_unit='microcredits', transport=httpx.MockTransport(lambda _: self.fail('unexpected account call')))
        self.addCleanup(gateway.close)
        store = MemoryStore(lambda: 1000000)
        store.ledger_unit = 'microcredits'
        with self.assertRaises(ValueError):
            CatalogSync(SimpleNamespace(ledger_unit='tokens'), gateway, api)
        with self.assertRaises(ValueError):
            CatalogSync(store, SimpleNamespace(ledger_unit='microcredits', deployment=None), api)
        service = CatalogSync(store, gateway, api)
        flow = EmailSignIn(store, BrowserProvider(), b'k' * 32, clock=store.clock)
        with self.assertRaises(ValueError):
            create_app(flow, 'https://foreign.invalid', gateway, catalog_sync=service)
        with self.assertRaises(ValueError):
            create_app(flow, TARGET.web_origin, None, catalog_sync=service)
        app = create_app(flow, TARGET.web_origin, gateway, catalog_sync=service)
        with TestClient(app) as client:
            self.assertEqual(client.get('/healthz').status_code, 200)
        self.assertTrue(api.client.is_closed)
        self.assertTrue(gateway.client.is_closed)


if __name__ == '__main__':
    unittest.main()
