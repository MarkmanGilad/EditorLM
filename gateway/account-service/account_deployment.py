"""Explicit account-service targets. Parsing never connects or changes a service."""
from dataclasses import dataclass
import re
from urllib.parse import urlsplit

from psycopg.conninfo import conninfo_to_dict

LEGACY_PROJECT = "kggaqypblwbpttlovtns"
LEGACY_ACCOUNT_ORIGIN = "https://app.editorlm.com"
NEW_CLOUD_ORIGIN = "https://test-cloud.editorlm.com"
NEW_WORKSPACE_DOMAIN = "test-workspaces.editorlm.com"


def account_origin(value):
    if not isinstance(value, str) or not re.fullmatch(r"https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", value):
        raise ValueError("account_deployment_invalid")
    host = urlsplit(value).hostname
    if (not host or len(host) > 253 or not (host == "editorlm.com" or host.endswith(".editorlm.com"))
            or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in host.split("."))
            or host in {"app.editorlm.com", "www.editorlm.com", "cloud.editorlm.com", "workspaces.editorlm.com",
                        "test-cloud.editorlm.com", "test-workspaces.editorlm.com"}
            or host.endswith(".workspaces.editorlm.com") or host.endswith(".test-workspaces.editorlm.com")):
        raise ValueError("account_deployment_invalid")
    return value


@dataclass(frozen=True)
class AccountDeployment:
    name: str
    project_ref: str
    web_origin: str
    ledger_unit: str

    def __post_init__(self):
        if self.name == "legacy":
            if (self.project_ref, self.web_origin, self.ledger_unit) != (LEGACY_PROJECT, LEGACY_ACCOUNT_ORIGIN, "tokens"):
                raise ValueError("account_deployment_invalid")
        elif self.name == "credits-new-azure":
            if (not isinstance(self.project_ref, str) or not re.fullmatch(r"[a-z]{20}", self.project_ref)
                    or self.project_ref == LEGACY_PROJECT or self.ledger_unit != "microcredits"):
                raise ValueError("account_deployment_invalid")
            account_origin(self.web_origin)
        else:
            raise ValueError("account_deployment_invalid")

    @property
    def supabase_origin(self):
        return "https://" + self.project_ref + ".supabase.co"

    def validate_database(self, dsn):
        values = conninfo_to_dict(dsn)
        if self.ledger_unit == "tokens":
            if values.get("sslmode") not in {"require", "verify-full"}:
                raise ValueError("database_tls_required")
            return
        allowed = {"host", "port", "dbname", "user", "password", "sslmode", "sslrootcert", "connect_timeout", "application_name", "channel_binding"}
        if (set(values) - allowed or values.get("sslmode") != "verify-full" or values.get("dbname") != "postgres"
                or values.get("port", "5432") not in {"5432", "6543"} or not values.get("password")):
            raise ValueError("account_database_target_invalid")
        host, user = values.get("host", ""), values.get("user", "")
        direct = host == "db." + self.project_ref + ".supabase.co" and re.fullmatch(r"[a-z][a-z0-9_]{0,62}", user)
        pooled = (re.fullmatch(r"aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com", host)
                  and re.fullmatch(r"[a-z][a-z0-9_]{0,62}\." + re.escape(self.project_ref), user))
        if not (direct or pooled):
            raise ValueError("account_database_target_invalid")


def deployment_configuration(environment):
    name = environment.get("EDITORLM_ACCOUNT_DEPLOYMENT", "legacy")
    if name == "legacy":
        target = AccountDeployment("legacy", LEGACY_PROJECT, LEGACY_ACCOUNT_ORIGIN, "tokens")
        if environment.get("EDITORLM_ACCOUNT_ORIGIN", LEGACY_ACCOUNT_ORIGIN) != LEGACY_ACCOUNT_ORIGIN:
            raise ValueError("account_deployment_invalid")
    elif name == "credits-new-azure":
        origin = environment.get("SUPABASE_URL", "")
        match = re.fullmatch(r"https://([a-z]{20})\.supabase\.co", origin)
        if not match:
            raise ValueError("account_deployment_invalid")
        target = AccountDeployment(name, match[1], environment.get("EDITORLM_ACCOUNT_ORIGIN", ""), "microcredits")
    else:
        raise ValueError("account_deployment_invalid")
    if environment.get("SUPABASE_URL", "").rstrip("/") != target.supabase_origin:
        raise ValueError("account_deployment_invalid")
    target.validate_database(environment.get("EDITORLM_ACCOUNT_DATABASE_URL", ""))
    return target
