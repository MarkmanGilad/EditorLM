"""Offline deployment/document checks; synthetic documents are never published."""
from hashlib import sha256
import json
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from account_deployment import AccountDeployment, LEGACY_ACCOUNT_ORIGIN, LEGACY_PROJECT
from account_gateway import AccountGateway, AccountFault
from email_signin import EmailSignIn
import legal_routes
from purchase_configuration import PurchaseConfiguration, PurchaseDocument, purchase_configuration
from purchase_gateway import PurchaseGateway
from test_account_deployment import TARGET, environment, load_main
from test_auth import MemoryStore, FakeProvider
from web_app import create_app


class PurchaseConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory(prefix="editorlm-purchase-legal-")))
        self.documents, files, approved = {}, {}, {}
        for kind in ("terms", "privacy"):
            version = "synthetic-sales-" + kind + "-v1"
            content = ("<!doctype html><html><body><h1>Synthetic " + kind + " fixture</h1></body></html>").encode()
            (self.root / (version + ".html")).write_bytes(content)
            digest = sha256(content).hexdigest()
            self.documents[kind] = {"version":version,"sha256":digest}
            files[version] = (version + ".html", "text/html")
            approved[version] = {"kind":kind,"sha256":digest}
        self.enterContext(patch.object(legal_routes,"LEGAL_ROOT",self.root))
        self.enterContext(patch.object(legal_routes,"LEGAL_FILES",files))
        self.enterContext(patch.object(legal_routes,"SALES_LEGAL_DOCUMENTS",approved))
        self.values = {"environment":"sandbox","documents":self.documents}
        self.config = self.parse()
        self.context = {"deployment":self.config.target,"checkout_enabled":True,"policy":{
            "revision":1,"quote_seconds":600,"terms_version":self.documents["terms"]["version"],"privacy_version":self.documents["privacy"]["version"]}}
        self.calls = []
        self.gateway = AccountGateway("http://127.0.0.1","sb_publishable_fixture",local_test=True,ledger_unit="microcredits",transport=httpx.MockTransport(self.rpc))
        self.addCleanup(self.gateway.close)
        self.purchases = PurchaseGateway(self.gateway,self.config,local_test=True)

    def parse(self, values=None, target=TARGET):
        return purchase_configuration({"EDITORLM_PURCHASE_CONFIGURATION":json.dumps(self.values if values is None else values)},target)

    def rpc(self, request):
        self.calls.append((str(request.url),json.loads(request.content)))
        self.assertEqual(request.headers["authorization"],"Bearer synthetic-access")
        self.assertEqual(str(request.url),"http://127.0.0.1/rpc/get_editorlm_purchase_context")
        return httpx.Response(200,json=self.context)

    def test_optional_configuration_has_no_default_environment_and_targets_only_new_credit_service(self):
        self.assertIsNone(purchase_configuration({},TARGET))
        self.assertEqual(self.config.target,{"environment":"sandbox","project_ref":TARGET.project_ref,"account_origin":TARGET.web_origin})
        self.assertEqual(self.parse(self.values | {"environment":"live"}).environment,"live")
        old=AccountDeployment("legacy",LEGACY_PROJECT,LEGACY_ACCOUNT_ORIGIN,"tokens")
        with self.assertRaises(ValueError):
            self.parse(target=old)
        for value in ({},self.values | {"environment":""},self.values | {"environment":"test"},self.values | {"return_url":"https://other.invalid"}):
            with self.assertRaises(ValueError):
                self.parse(value)

    def test_documents_require_code_registration_kind_hash_and_real_utf8_content(self):
        version=self.documents["terms"]["version"]
        with patch.object(legal_routes,"SALES_LEGAL_DOCUMENTS",{}):
            with self.assertRaises(ValueError):self.parse()
        with patch.dict(legal_routes.SALES_LEGAL_DOCUMENTS,{version:{"kind":"privacy","sha256":self.documents["terms"]["sha256"]}}):
            with self.assertRaises(ValueError):self.parse()
        with patch.dict(legal_routes.LEGAL_FILES,{version:(version+".html","text/plain")}):
            with self.assertRaises(ValueError):self.parse()
        with patch.dict(legal_routes.LEGAL_FILES,{version:("../outside.html","text/html")}):
            with self.assertRaises(ValueError):self.parse()
        (self.root/(version+".html")).write_text("Changed content",encoding="utf-8")
        with self.assertRaises(ValueError):self.parse()

    def test_configuration_cannot_invent_document_location_scope_or_hash(self):
        for change in ({"version":"unregistered"},{"sha256":"b"*64},{"url":"https://outside.invalid/terms"},{"balance_unit":"microcredits"}):
            values=self.values | {"documents":self.documents | {"terms":self.documents["terms"] | change}}
            with self.assertRaises(ValueError):self.parse(values)
        with self.assertRaises(ValueError):
            purchase_configuration({"EDITORLM_PURCHASE_CONFIGURATION":"{"},TARGET)

    def test_review_only_or_historical_documents_are_not_sales_approvals(self):
        old=self.documents["terms"]["version"]
        for version in ("sales-terms-candidate","sales-terms-draft1","trial-terms-2026-10-03-v1"):
            files=legal_routes.LEGAL_FILES | {version:legal_routes.LEGAL_FILES[old]}
            approved=legal_routes.SALES_LEGAL_DOCUMENTS | {version:legal_routes.SALES_LEGAL_DOCUMENTS[old]}
            with patch.object(legal_routes,"LEGAL_FILES",files),patch.object(legal_routes,"SALES_LEGAL_DOCUMENTS",approved):
                values=self.values | {"documents":self.documents | {"terms":self.documents["terms"] | {"version":version}}}
                with self.assertRaises(ValueError):self.parse(values)

    def test_legal_urls_are_same_origin_and_resolve_to_exact_registered_bytes(self):
        flow=EmailSignIn(MemoryStore(lambda:100000),FakeProvider(),secrets.token_bytes(32),clock=lambda:100000)
        with TestClient(create_app(flow,TARGET.web_origin),base_url=TARGET.web_origin) as client:
            for doc in self.config.legal().values():
                response=client.get(doc["url"])
                self.assertEqual(response.status_code,200)
                self.assertEqual(sha256(response.content).hexdigest(),doc["sha256"])
                self.assertIn("Content-Security-Policy",response.headers)

    def test_service_rejects_different_gateway_or_target_and_local_exception_is_explicit(self):
        with self.assertRaises(ValueError):PurchaseGateway(self.gateway,self.config)
        with self.assertRaises(ValueError):PurchaseGateway(self.gateway,self.config,local_test="true")
        self.gateway.local_test=False
        with self.assertRaises(ValueError):PurchaseGateway(self.gateway,self.config,local_test=True)
        remote=AccountGateway(TARGET.supabase_origin+"/rest/v1","sb_publishable_fixture",ledger_unit="microcredits",deployment=TARGET,
            transport=httpx.MockTransport(lambda request: (_ for _ in ()).throw(AssertionError("No HTTP expected"))))
        self.addCleanup(remote.close)
        PurchaseGateway(remote,self.config)
        other=AccountDeployment("credits-new-azure","abcdefghijklmnopqrsu","https://other-account.editorlm.com","microcredits")
        with self.assertRaises(ValueError):PurchaseGateway(remote,self.parse(target=other))

    def test_each_context_matches_database_environment_project_and_account_origin(self):
        self.assertEqual(self.purchases.context("synthetic-access",for_new_purchase=True),self.context)
        expected=self.context["deployment"]
        for change in ({"environment":"live"},{"project_ref":"abcdefghijklmnopqrsu"},{"account_origin":"https://other-account.editorlm.com"},{"extra":True}):
            self.context["deployment"]=expected | change
            with self.assertRaisesRegex(AccountFault,"purchase_environment_mismatch"):
                self.purchases.context("synthetic-access")
        self.assertTrue(all(body=={} for _,body in self.calls))

    def test_closed_checkout_preserves_context_reads_and_never_claims_purchase_readiness(self):
        self.context["checkout_enabled"]=False
        self.assertFalse(self.purchases.context("synthetic-access")["checkout_enabled"])
        with self.assertRaisesRegex(AccountFault,"purchase_checkout_closed"):
            self.purchases.context("synthetic-access",for_new_purchase=True)
        self.context["checkout_enabled"]="false"
        with self.assertRaises(AccountFault):self.purchases.context("synthetic-access")

    def test_missing_or_changed_terms_stop_new_purchases_but_preserve_read_only_context(self):
        policy=self.context["policy"]
        for changed in (None,policy | {"terms_version":"different"},policy | {"privacy_version":"different"}):
            self.context["policy"]=changed
            self.purchases.context("synthetic-access")
            with self.assertRaisesRegex(AccountFault,"purchase_terms_changed"):
                self.purchases.context("synthetic-access",for_new_purchase=True)
        for changed in (policy | {"quote_seconds":True},policy | {"quote_seconds":86401},policy | {"revision":0},policy | {"extra":True}):
            self.context["policy"]=changed
            with self.assertRaisesRegex(AccountFault,"account_response_invalid"):
                self.purchases.context("synthetic-access")

    def test_document_changed_after_startup_stops_new_purchases_without_changing_the_binding(self):
        (self.root/(self.documents["privacy"]["version"]+".html")).write_bytes(b"Changed after startup")
        with self.assertRaisesRegex(AccountFault,"purchase_legal_unavailable"):
            self.purchases.context("synthetic-access",for_new_purchase=True)
        self.assertEqual(self.purchases.context("synthetic-access")["deployment"],self.config.target)

    def test_entrypoint_wires_optional_purchase_service_to_same_target_without_making_requests(self):
        values=environment() | {"EDITORLM_PURCHASE_CONFIGURATION":json.dumps(self.values)}
        with patch("web_app.create_app",return_value="app") as create:
            module=load_main(values)
        flow,origin,gateway=create.call_args.args
        self.addCleanup(flow.provider.close);self.addCleanup(gateway.close)
        purchases=create.call_args.kwargs["purchases"]
        self.assertEqual(module.app,"app")
        self.assertIs(purchases.gateway,gateway)
        self.assertEqual(purchases.configuration.deployment.web_origin,origin)

    def test_invalid_purchase_configuration_disables_only_payments_in_production_factory(self):
        values=environment() | {"EDITORLM_PURCHASE_CONFIGURATION":json.dumps(self.values | {"environment":"wrong"})}
        with self.assertLogs(level="ERROR") as log,patch("web_app.create_app",return_value="app") as create:
            module=load_main(values)
        flow,origin,gateway=create.call_args.args
        self.addCleanup(flow.provider.close);self.addCleanup(gateway.close)
        self.assertEqual(module.app,"app")
        self.assertIsNone(create.call_args.kwargs["purchases"])
        self.assertIsNotNone(create.call_args.kwargs["trials"])
        self.assertTrue(any("purchase_configuration_unavailable" in line for line in log.output))
        self.assertFalse(any("wrong" in line or "sha256" in line for line in log.output))


if __name__=="__main__":unittest.main()
