"""Offline target isolation, startup wiring and workspace response boundaries."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

import httpx

from account_deployment import AccountDeployment, deployment_configuration, LEGACY_PROJECT, NEW_CLOUD_ORIGIN
from account_gateway import AccountGateway, AccountFault
from auth_provider import AuthProvider, AuthFault
from cloud_access import cloud_configuration
from cloud_workspace_client import prepare_workspace, checked_workspace
from flow_store import FlowStore
from website_configuration import website_configuration

PROJECT = "abcdefghijklmnopqrst"
TARGET = AccountDeployment("credits-new-azure", PROJECT, "https://test-account.editorlm.com", "microcredits")
USER = "00000000-0000-4000-8000-000000000001"
DSN = f"host=db.{PROJECT}.supabase.co dbname=postgres user=account_web password=synthetic sslmode=verify-full"


def environment():
    key = base64.b64encode(b"k" * 32).decode()
    return {"EDITORLM_ACCOUNT_DEPLOYMENT": TARGET.name, "EDITORLM_ACCOUNT_ORIGIN": TARGET.web_origin,
            "SUPABASE_URL": TARGET.supabase_origin, "EDITORLM_ACCOUNT_DATABASE_URL": DSN,
            "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_fixture", "EDITORLM_ACCOUNT_OAUTH_CLIENT_ID": USER,
            "EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET": "synthetic-secret", "EDITORLM_ACCOUNT_ACTIVE_KEY": "test",
            "EDITORLM_ACCOUNT_ENCRYPTION_KEYS": json.dumps({"test": key}), "EDITORLM_ACCOUNT_RATE_KEY": key,
            "EDITORLM_TRIAL_ACTIVE_KEY": "test", "EDITORLM_TRIAL_IDENTITY_KEYS": json.dumps({"test": key}),
            "EDITORLM_CLOUD_ENABLED": "true", "EDITORLM_CLOUD_CODER_ORIGIN": NEW_CLOUD_ORIGIN,
            "EDITORLM_CLOUD_OAUTH_CLIENT_ID": USER, "EDITORLM_CLOUD_AUTOMATIC_WORKSPACES": "true"}


def load_main(values):
    spec = importlib.util.spec_from_file_location("isolated_account_main", Path(__file__).with_name("main.py"))
    module = importlib.util.module_from_spec(spec)
    # Windows TLS needs the system directory even in an isolated test environment.
    platform_environment = {"SystemRoot": os.environ["SystemRoot"]} if os.name == "nt" else {}
    with patch.dict(os.environ, platform_environment | values, clear=True):
        spec.loader.exec_module(module)
    return module


class AccountDeploymentTests(unittest.TestCase):
    def test_explicit_target_binds_auth_account_and_database(self):
        self.assertEqual(deployment_configuration(environment()), TARGET)
        pooled = environment() | {"EDITORLM_ACCOUNT_DATABASE_URL":
            f"host=aws-0-eu-central-1.pooler.supabase.com port=6543 dbname=postgres user=account_web.{PROJECT} password=synthetic sslmode=verify-full"}
        self.assertEqual(deployment_configuration(pooled), TARGET)

    def test_missing_or_conflicting_new_target_cannot_fall_back(self):
        for key in ["EDITORLM_ACCOUNT_DEPLOYMENT", "SUPABASE_URL", "EDITORLM_ACCOUNT_ORIGIN", "EDITORLM_ACCOUNT_DATABASE_URL"]:
            values = environment()
            del values[key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                deployment_configuration(values)
        for change in [{"EDITORLM_ACCOUNT_DEPLOYMENT": "typo"},
                       {"SUPABASE_URL": f"https://{LEGACY_PROJECT}.supabase.co"},
                       {"EDITORLM_ACCOUNT_ORIGIN": "https://app.editorlm.com"},
                       {"EDITORLM_ACCOUNT_ORIGIN": "https://other.invalid"},
                       {"EDITORLM_ACCOUNT_ORIGIN": "https://test-cloud.editorlm.com"},
                       {"EDITORLM_ACCOUNT_ORIGIN": TARGET.web_origin + "/callback"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                deployment_configuration(environment() | change)

    def test_database_cannot_bypass_project_binding_or_tls(self):
        bad = [DSN.replace(PROJECT, LEGACY_PROJECT), DSN.replace("verify-full", "require"),
               DSN + " hostaddr=127.0.0.1", DSN + " service=production", DSN + " options='-c role=postgres'",
               DSN.replace("dbname=postgres", "dbname=other"), DSN.replace("password=synthetic", "password=''"),
               DSN.replace(f"db.{PROJECT}.supabase.co", "db.other.supabase.co"),
               DSN.replace("host=", "host=localhost,"), DSN + " port=1234",
               f"host=aws-0-eu-west-1.pooler.supabase.com dbname=postgres user=account_web.{LEGACY_PROJECT} password=synthetic sslmode=verify-full"]
        for dsn in bad:
            with self.subTest(dsn=dsn), self.assertRaises(ValueError):
                TARGET.validate_database(dsn)

    def test_legacy_remains_explicitly_token_based(self):
        values = {"SUPABASE_URL": f"https://{LEGACY_PROJECT}.supabase.co/",
                  "EDITORLM_ACCOUNT_DATABASE_URL": "host=localhost sslmode=require"}
        target = deployment_configuration(values)
        self.assertEqual(target.ledger_unit, "tokens")
        self.assertEqual(target.web_origin, "https://app.editorlm.com")

    def test_adapters_require_the_same_target_and_units(self):
        transport = httpx.MockTransport(lambda _: self.fail("Constructor sent a network request"))
        provider = AuthProvider(TARGET.supabase_origin + "/auth/v1", "sb_publishable_fixture", TARGET.web_origin,
                                USER, "secret", deployment=TARGET, transport=transport)
        gateway = AccountGateway(TARGET.supabase_origin + "/rest/v1", "sb_publishable_fixture",
                                 ledger_unit="microcredits", deployment=TARGET, transport=transport)
        provider.close()
        gateway.close()
        for origin in [f"https://{LEGACY_PROJECT}.supabase.co", "https://other.invalid"]:
            with self.assertRaises(AuthFault):
                AuthProvider(origin + "/auth/v1", "sb_publishable_fixture", TARGET.web_origin, USER, "secret", deployment=TARGET)
            with self.assertRaises(AccountFault):
                AccountGateway(origin + "/rest/v1", "sb_publishable_fixture", ledger_unit="microcredits", deployment=TARGET)
        with self.assertRaises(AccountFault):
            AccountGateway(TARGET.supabase_origin + "/rest/v1", "sb_publishable_fixture", deployment=TARGET)

    def test_cloud_configuration_rejects_old_control_and_editor_routes(self):
        config = cloud_configuration(environment(), deployment=TARGET)
        self.assertEqual(config.deployment, TARGET)
        self.assertTrue(config.automatic_workspaces)
        for change in [{"EDITORLM_CLOUD_CODER_ORIGIN": "https://cloud.editorlm.com"},
                       {"EDITORLM_CLOUD_USER_EDITORS": json.dumps({USER: "https://owner.workspaces.editorlm.com"})}]:
            with self.assertRaises(ValueError):
                cloud_configuration(environment() | change, deployment=TARGET)

    def test_workspace_request_and_return_url_are_both_bound_to_new_target(self):
        ready = {"schemaVersion": 1, "userId": USER, "status": "ready", "bridgeKeyHash": "a" * 64,
                 "url": "https://editorlm--integration-workspace--owner.test-workspaces.editorlm.com/"}
        calls = []
        def handle(request):
            calls.append(str(request.url))
            return httpx.Response(200, json=ready)
        self.assertEqual(prepare_workspace("fixture", USER, deployment=TARGET, transport=httpx.MockTransport(handle)), ready)
        self.assertEqual(calls, [NEW_CLOUD_ORIGIN + "/api/editorlm/workspace"])
        for replacement in ('my-workspace', 'other-workspace'):
            with self.subTest(replacement=replacement), self.assertRaises(AccountFault):
                checked_workspace(ready | {"url": ready["url"].replace('integration-workspace', replacement)}, USER, deployment=TARGET)
        with self.assertRaises(AccountFault):
            checked_workspace(ready, USER)
        with self.assertRaises(AccountFault):
            checked_workspace(ready | {"url": ready["url"].replace("test-workspaces", "workspaces")}, USER, deployment=TARGET)

    def test_legal_links_accept_new_account_host_and_exclude_old_account_host(self):
        documents = {kind: {"version": "credit-v1", "balance_unit": "microcredits", "url": TARGET.web_origin + "/" + kind}
                     for kind in ("terms", "privacy")}
        _, options = website_configuration(environment() | {"EDITORLM_TRIAL_LEGAL_DOCUMENTS": json.dumps(documents)}, deployment=TARGET)
        self.assertEqual(options["legal"], documents)
        documents["terms"]["url"] = "https://app.editorlm.com/terms"
        with self.assertLogs("website_configuration", level="ERROR"):
            _, options = website_configuration(environment() | {"EDITORLM_TRIAL_LEGAL_DOCUMENTS": json.dumps(documents)}, deployment=TARGET)
        self.assertEqual(options["legal"], {})

    def test_credit_configuration_rejects_old_unmarked_and_review_documents(self):
        documents = {kind: {"version": "credit-v1", "balance_unit": "microcredits", "url": TARGET.web_origin + "/" + kind}
                     for kind in ("terms", "privacy")}
        for kind in ("terms", "privacy"):
            for changes in ({"balance_unit": "tokens"},
                            {"version": "trial-" + kind + "-2026-10-03-v1"},
                            {"version": "cloud-trial-" + kind + "-2026-10-10-draft1"},
                            {"url": TARGET.web_origin + "/legal/trial-" + kind + "-2026-10-03-v1"},
                            {"url": TARGET.web_origin + "/legal/Cloud_Candidate_HE_EN.html"}):
                with self.subTest(kind=kind, changes=changes):
                    invalid = documents | {kind: documents[kind] | changes}
                    with self.assertLogs("website_configuration", level="ERROR"):
                        _, options = website_configuration(environment() | {"EDITORLM_TRIAL_LEGAL_DOCUMENTS": json.dumps(invalid)}, deployment=TARGET)
                    self.assertEqual(options["legal"], {})

    def test_entrypoint_wires_one_target_to_all_services(self):
        with patch("web_app.create_app", return_value="app") as create:
            module = load_main(environment())
        self.assertEqual(module.app, "app")
        args, kwargs = create.call_args
        flow, origin, gateway = args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        self.assertEqual(origin, TARGET.web_origin)
        self.assertEqual(flow.store.ledger_unit, "microcredits")
        self.assertEqual(flow.provider.auth_url, TARGET.supabase_origin + "/auth/v1")
        self.assertEqual(gateway.ledger_unit, "microcredits")
        self.assertEqual(kwargs["trials"].ledger_unit, "microcredits")
        self.assertEqual(kwargs["cloud_options"].deployment, TARGET)

    def test_invalid_target_fails_before_constructing_http_clients(self):
        with patch("auth_provider.AuthProvider") as provider, patch("account_gateway.AccountGateway") as gateway:
            with self.assertRaisesRegex(RuntimeError, "^account_service_configuration_invalid$"):
                load_main(environment() | {"EDITORLM_CLOUD_CODER_ORIGIN": "https://cloud.editorlm.com"})
            provider.assert_not_called()
            gateway.assert_not_called()

    def test_legacy_entrypoint_keeps_existing_origins_and_token_contract(self):
        values = environment()
        del values["EDITORLM_ACCOUNT_DEPLOYMENT"]
        del values["EDITORLM_ACCOUNT_ORIGIN"]
        values.update(SUPABASE_URL=f"https://{LEGACY_PROJECT}.supabase.co",
                      EDITORLM_ACCOUNT_DATABASE_URL="host=localhost sslmode=require",
                      EDITORLM_CLOUD_CODER_ORIGIN="https://cloud.editorlm.com")
        with patch("web_app.create_app", return_value="app") as create:
            load_main(values)
        flow, origin, gateway = create.call_args.args
        self.addCleanup(flow.provider.close)
        self.addCleanup(gateway.close)
        self.assertEqual(origin, "https://app.editorlm.com")
        self.assertEqual(flow.store.ledger_unit, "tokens")
        self.assertEqual(gateway.ledger_unit, "tokens")
        self.assertEqual(create.call_args.kwargs["trials"].ledger_unit, "tokens")

    def test_construction_failure_closes_clients_without_exposing_secrets(self):
        with patch("web_app.create_app", side_effect=ValueError("private-fixture-secret")), \
                patch("auth_provider.AuthProvider") as provider, patch("account_gateway.AccountGateway") as gateway:
            with self.assertRaisesRegex(RuntimeError, "^account_service_configuration_invalid$"):
                load_main(environment())
            provider.return_value.close.assert_called_once_with()
            gateway.return_value.close.assert_called_once_with()

    def test_authority_and_unit_attestation_must_pass_before_startup(self):
        for authority, contract, success in [(False, None, False), (True, None, False),
                (True, {"balance_unit": "tokens", "units_per_credit": "1000000"}, False),
                (True, {"balance_unit": "microcredits", "units_per_credit": 1000000}, False),
                (True, {"balance_unit": "microcredits", "units_per_credit": "1000000"}, True)]:
            connection = Mock()
            connection.execute.return_value.fetchone.side_effect = [(authority,), (contract,)]
            store = FlowStore(DSN, None, ledger_unit="microcredits")
            with patch.object(store, "transaction") as transaction:
                transaction.return_value.__enter__.return_value.connection = connection
                if success:
                    store.verify_authority()
                else:
                    with self.assertRaises(RuntimeError):
                        store.verify_authority()
            self.assertEqual(connection.execute.call_count, 2 if authority else 1)


if __name__ == "__main__":
    unittest.main()
