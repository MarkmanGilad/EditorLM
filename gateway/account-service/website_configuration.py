"""Optional trial secrets fail closed for activation without breaking old login."""
import base64
import ipaddress
import json
import logging
from urllib.parse import urlsplit

from trial_identity import TrialIdentity
from account_deployment import AccountDeployment
from legal_documents import credit_document_ready


def website_configuration(environment, *, deployment=None):
    legal_hosts = {"editorlm.com", "www.editorlm.com", "app.editorlm.com"}
    if deployment is not None:
        if not isinstance(deployment, AccountDeployment):
            raise ValueError("account_deployment_invalid")
        if deployment.ledger_unit == "microcredits":
            legal_hosts.remove("app.editorlm.com")
        legal_hosts.add(urlsplit(deployment.web_origin).hostname)
    identity = None
    try:
        keys = json.loads(environment.get("EDITORLM_TRIAL_IDENTITY_KEYS", "{}"))
        identity = TrialIdentity(environment.get("EDITORLM_TRIAL_ACTIVE_KEY", ""),
                                 {key: base64.b64decode(value, validate=True) for key, value in keys.items()})
    except Exception:
        logging.getLogger(__name__).error("trial_identity_configuration_unavailable")
    legal = {}
    try:
        values = json.loads(environment.get("EDITORLM_TRIAL_LEGAL_DOCUMENTS", "{}"))
        for kind in ("terms", "privacy"):
            item = values[kind]
            url = urlsplit(item["url"])
            if (not isinstance(item["version"], str) or not 1 <= len(item["version"]) <= 120
                    or url.scheme != "https" or url.hostname not in legal_hosts
                    or url.username or url.password or url.port not in {None, 443} or url.fragment or not url.path.startswith("/")):
                raise ValueError()
            if deployment is not None and deployment.ledger_unit == "microcredits" and not credit_document_ready(item):
                raise ValueError()
        legal = values
    except Exception:
        logging.getLogger(__name__).error("trial_legal_configuration_unavailable")
    networks = []
    for value in environment.get("EDITORLM_ACCOUNT_TRUSTED_PROXIES", "").split(","):
        if value.strip():
            network = ipaddress.ip_network(value.strip(), strict=True)
            if network.prefixlen == 0:
                raise ValueError("account_trusted_proxy_invalid")
            networks.append(str(network))
    mode = environment.get("EDITORLM_ACCOUNT_CLIENT_IP_MODE", "proxy-chain")
    if mode not in {"proxy-chain", "render-edge"}:
        raise ValueError("account_client_ip_mode_invalid")
    if mode == "render-edge" and (networks or environment.get("RENDER") != "true"
                                 or environment.get("RENDER_SERVICE_TYPE") != "web"):
        raise ValueError("account_render_edge_configuration_invalid")
    # Enable only after the Auth email templates show the code next to the link.
    # An invalid value disables it and never stops the existing sign-in.
    code_entry = environment.get("EDITORLM_SIGNIN_EMAIL_CODE", "disabled")
    if code_entry not in {"enabled", "disabled"}:
        logging.getLogger(__name__).error("signin_email_code_configuration_invalid")
        code_entry = "disabled"
    return identity, {"site_key": environment.get("EDITORLM_TURNSTILE_SITE_KEY") or None,
                      "legal": legal, "trusted_proxies": tuple(networks), "client_ip_mode": mode,
                      "code_entry": code_entry == "enabled"}
