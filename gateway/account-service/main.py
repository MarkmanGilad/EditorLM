"""Production entry point. Run uvicorn with --no-access-log; URLs carry codes."""
import base64
import json
import logging
import os
from account_deployment import deployment_configuration

from auth_provider import AuthProvider
from account_gateway import AccountGateway
from email_signin import EmailSignIn
from flow_store import FlowStore
from secret_records import RecordCipher
from web_app import create_app
from trial_service import TrialService
from website_configuration import website_configuration
from cloud_access import cloud_configuration
from office_service import office_configuration
from machine_billing import MachineBillingService, machine_configuration
from machine_provisioning import configured_machine_provisioning
from ocr_billing import OcrBillingService, ocr_configuration
from ocr_operator_client import configured_operator
from purchase_configuration import purchase_configuration
from purchase_gateway import PurchaseGateway
from paddle_webhook import PaddleWebhook, webhook_configuration
from paddle_api import PaddleAPI, paddle_configuration
from paddle_checkout import PaddleCheckout
from paddle_portal import configured_portal
from payment_health import configured_health, configured_trial_health
from catalog_sync import CatalogSync, catalog_configuration
from paddle_catalog import PaddleCatalogAPI
from checkout_control import CheckoutControl


def configured_app():
    provider = gateway = payment_api = portal = catalog_api = ocr_operator = None
    try:
        deployment = deployment_configuration(os.environ)
        machine_controllers = machine_configuration(os.environ, deployment)
        ocr_services = ocr_configuration(os.environ, deployment)
        ocr_operator = configured_operator(os.environ, deployment, ocr_services)
        identity, website_options = website_configuration(os.environ, deployment=deployment)
        cloud_options = cloud_configuration(os.environ, deployment=deployment)
        try:
            webhook_options = webhook_configuration(os.environ, deployment)
        except ValueError:
            logging.getLogger(__name__).error("paddle_webhook_configuration_unavailable")
            webhook_options = None
        try:
            purchase_options = purchase_configuration(os.environ, deployment)
        except ValueError:
            # A missing/unreviewed sales document must not take free sign-in
            # or trial activation offline. No fallback payment target exists.
            logging.getLogger(__name__).error("purchase_configuration_unavailable")
            purchase_options = None
        try:
            payment_options = paddle_configuration(os.environ, deployment)
            if payment_options and (not purchase_options or payment_options.target != purchase_options.target):
                raise ValueError()
        except ValueError:
            logging.getLogger(__name__).error("paddle_checkout_configuration_unavailable")
            payment_options = None
        try:
            catalog_options = catalog_configuration(os.environ, deployment)
        except ValueError:
            logging.getLogger(__name__).error('paddle_catalog_configuration_unavailable')
            catalog_options = None
        keys = json.loads(os.environ["EDITORLM_ACCOUNT_ENCRYPTION_KEYS"])
        cipher = RecordCipher(os.environ["EDITORLM_ACCOUNT_ACTIVE_KEY"],
                              {key: base64.b64decode(value, validate=True) for key, value in keys.items()})
        rate_key = base64.b64decode(os.environ["EDITORLM_ACCOUNT_RATE_KEY"], validate=True)
        provider = AuthProvider(os.environ["SUPABASE_URL"].rstrip("/") + "/auth/v1",
                                os.environ["SUPABASE_PUBLISHABLE_KEY"], deployment.web_origin,
                                os.environ["EDITORLM_ACCOUNT_OAUTH_CLIENT_ID"], os.environ["EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET"],
                                deployment=deployment)
        database_url = os.environ["EDITORLM_ACCOUNT_DATABASE_URL"]
        store = FlowStore(database_url, cipher, ledger_unit=deployment.ledger_unit)
        try:
            payment_health = configured_health(store, deployment, os.environ)
        except ValueError:
            logging.getLogger(__name__).error('payment_health_configuration_unavailable')
            payment_health = None
        try:
            trial_health = configured_trial_health(store, deployment, os.environ)
        except ValueError:
            logging.getLogger(__name__).error('trial_health_configuration_unavailable')
            trial_health = None
        gateway = AccountGateway(deployment.supabase_origin + "/rest/v1", os.environ["SUPABASE_PUBLISHABLE_KEY"],
                                 ledger_unit=deployment.ledger_unit, deployment=deployment)
        purchases = PurchaseGateway(gateway,purchase_options) if purchase_options else None
        payment_api = PaddleAPI(payment_options) if payment_options and payment_options.client_token else None
        catalog_api = PaddleCatalogAPI(catalog_options) if catalog_options else None
        try:
            portal = configured_portal(gateway, os.environ, deployment)
        except ValueError:
            logging.getLogger(__name__).error('payment_portal_configuration_unavailable')
            portal = None
        webhook = PaddleWebhook(store, webhook_options) if webhook_options else None
        checkout = PaddleCheckout(store, purchases, payment_api) if payment_api else None
        catalog = CatalogSync(store, gateway, catalog_api) if catalog_api else None
        checkout_control = CheckoutControl(store, gateway, deployment, purchases=purchases, checkout=checkout,
            webhook=webhook, catalog=catalog) if deployment.name == 'credits-new-azure' else None
        return create_app(EmailSignIn(store, provider, rate_key), deployment.web_origin, gateway,
                          trials=TrialService(store, provider, identity, rate_key=rate_key, ledger_unit=deployment.ledger_unit),
                          website_options=website_options, cloud_options=cloud_options,
                          paddle_webhook=webhook,
                          purchases=purchases,
                          paddle_checkout=checkout,
                          paddle_portal=portal,
                          payment_health=payment_health,
                          trial_health=trial_health,
                          catalog_sync=catalog,
                          checkout_control=checkout_control,
                          machine_billing=MachineBillingService(store,machine_controllers) if machine_controllers else None,
                          ocr_billing=OcrBillingService(store,provider,ocr_services,gateway=gateway) if ocr_services else None,
                          ocr_operator=ocr_operator,
                          office=office_configuration(os.environ, cipher, deployment.web_origin),
                          machine_provisioning=configured_machine_provisioning(os.environ,store,machine_controllers,provider,deployment))
    except Exception:
        for client in (provider, gateway, payment_api, portal.api if portal else None, catalog_api, ocr_operator):
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
        raise RuntimeError("account_service_configuration_invalid") from None


app = configured_app()
