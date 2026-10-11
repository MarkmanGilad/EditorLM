"""Typed sales-catalog RPCs through the existing authenticated account transport.

This module has no provider client or authority to confirm provider observations.
"""
from __future__ import annotations

import re

from account_gateway import AccountFault, credit_amount, identifier
from credit_values import format_credit_units


DEFINITION_FIELDS = frozenset({"environment", "kind", "name", "billing_cycle", "amount_minor", "credits", "is_public",
    "terms_version", "privacy_version", "plan_id", "plan_revision", "capability_id", "machine_resource", "storage_gib"})
KINDS = ("base", "topup", "capability", "storage", "compute", "service")
ENVIRONMENTS = ("sandbox", "live")
CATALOG_ERRORS = frozenset({"sales_price_invalid", "sales_price_missing", "sales_price_revision_conflict",
    "sales_price_identity_conflict", "sales_price_publication_conflict", "sales_price_not_confirmed",
    "sales_price_plan_unavailable", "sales_price_capability_unavailable", "credit_rate_unavailable", "action_conflict"})


def _string(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _integer(value, minimum=1):
    return type(value) is int and minimum <= value <= 2147483647


def definition(value):
    """Closed proposal shape, exact money and credits; SQL checks live availability."""
    if not isinstance(value, dict) or set(value) != DEFINITION_FIELDS:
        raise AccountFault("sales_price_invalid")
    if (value["environment"] not in ENVIRONMENTS or value["kind"] not in KINDS
            or not isinstance(value["name"], str) or not 1 <= len(value["name"].strip()) <= 120
            or not _string(value["amount_minor"], r"[1-9][0-9]{0,11}")
            or type(value["is_public"]) is not bool
            or any(not _string(value[key], r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}") for key in ("terms_version", "privacy_version"))):
        raise AccountFault("sales_price_invalid")
    kind = value["kind"]
    if value["billing_cycle"] not in (("once",) if kind in ("topup", "service") else ("month", "year")):
        raise AccountFault("sales_price_invalid")
    try:
        units = credit_amount(value["credits"], allow_zero=True)
        if units > 1000000000000 or kind == "topup" and units == 0 or kind in {"service", "capability", "storage", "compute"} and units != 0:
            raise AccountFault()
        if kind == "base":
            identifier(value["plan_id"])
            if not _integer(value["plan_revision"]):
                raise AccountFault()
        elif value["plan_id"] is not None or value["plan_revision"] is not None:
            raise AccountFault()
        for field, expected, pattern in (("capability_id", "capability", r"[a-z0-9][a-z0-9._-]{0,119}"),
                                         ("machine_resource", "compute", r"[a-z0-9][a-z0-9._-]{0,79}")):
            if (kind == expected and not _string(value[field], pattern)) or (kind != expected and value[field] is not None):
                raise AccountFault()
        if (kind == "storage" and not _integer(value["storage_gib"])) or (kind != "storage" and value["storage_gib"] is not None):
            raise AccountFault()
    except AccountFault:
        raise AccountFault("sales_price_invalid") from None
    return value | {"name": value["name"].strip(), "credits": format_credit_units(units).replace(",", "")}


def snapshot(row):
    """Validate provider-independent evidence, including internal consistency."""
    try:
        extra = {"id", "revision", "current_revision", "published_revision", "enabled", "is_published", "credit_units",
                 "currency", "tax_mode", "quantity_min", "quantity_max", "provider_confirmed", "product_id",
                 "provider_price_id", "definition_sha256"}
        if not isinstance(row, dict) or set(row) != DEFINITION_FIELDS | extra:
            raise AccountFault()
        identifier(row["id"])
        normalized = definition({key: row[key] for key in DEFINITION_FIELDS})
        if (not _integer(row["revision"]) or not _integer(row["current_revision"])
                or row["revision"] > row["current_revision"]
                or row["published_revision"] is not None and (not _integer(row["published_revision"]) or row["published_revision"] > row["current_revision"])
                or any(type(row[key]) is not bool for key in ("enabled", "is_published", "provider_confirmed"))
                or row["enabled"] and row["published_revision"] is None
                or row["is_published"] != (row["enabled"] and row["revision"] == row["published_revision"])
                or row["revision"] == row["published_revision"] and not row["provider_confirmed"]
                or row["currency"] != "USD" or row["tax_mode"] != "included"
                or any(type(row[key]) is not int or row[key] != 1 for key in ("quantity_min", "quantity_max"))
                or not _string(row["credit_units"], r"0|[1-9][0-9]{0,12}")
                or int(row["credit_units"]) != credit_amount(normalized["credits"], allow_zero=True)
                or not _string(row["definition_sha256"], r"[a-f0-9]{64}")):
            raise AccountFault()
        for field in ("product_id", "provider_price_id"):
            if (row["provider_confirmed"] and not _string(row[field], r"[A-Za-z0-9_-]{1,128}")) or (not row["provider_confirmed"] and row[field] is not None):
                raise AccountFault()
    except AccountFault:
        raise AccountFault("account_response_invalid") from None
    return row | normalized


def action_arguments(action, payload, action_id, reason):
    if (not isinstance(payload, dict) or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300):
        raise AccountFault("sales_price_invalid")
    args = {"p_action_id": identifier(action_id), "p_reason": reason.strip()}
    if action == "draft" and set(payload) == {"id", "expected_revision", "definition"}:
        if not _integer(payload["expected_revision"], 0) or payload["expected_revision"] == 2147483647:
            raise AccountFault("sales_price_invalid")
        definition(payload["definition"])
        # Preserve the exact reviewed proposal for DB operation identity and recovery.
        args.update(p_id=identifier(payload["id"]), p_expected_revision=payload["expected_revision"], p_definition=payload["definition"])
    elif action == "publish" and set(payload) == {"id", "revision", "expected_published_revision", "enabled"}:
        if (not _integer(payload["revision"]) or type(payload["enabled"]) is not bool
                or payload["expected_published_revision"] is not None and not _integer(payload["expected_published_revision"])):
            raise AccountFault("sales_price_invalid")
        args.update({"p_" + key: value for key, value in payload.items()})
        args["p_id"] = identifier(payload["id"])
    else:
        raise AccountFault("sales_price_invalid")
    return args


class SalesCatalog:
    def __init__(self, gateway):
        self.gateway = gateway

    def _rpc(self, name, token, args):
        if getattr(self.gateway, "ledger_unit", None) != "microcredits":
            raise AccountFault("request_not_allowed")
        return self.gateway._rpc(name, token, args)

    def get(self, token, price_id, revision=None):
        if revision is not None and not _integer(revision):
            raise AccountFault("sales_price_invalid")
        row = snapshot(self._rpc("admin_get_editorlm_sales_price", token, {"p_id": identifier(price_id), "p_revision": revision}))
        if row["id"] != price_id or (revision is not None and row["revision"] != revision) or (revision is None and row["revision"] != row["current_revision"]):
            raise AccountFault("account_response_invalid")
        return row

    def list(self, token, environment, offset=0, limit=50):
        if (environment not in ENVIRONMENTS or type(offset) is not int or not 0 <= offset <= 1000000
                or type(limit) is not int or not 1 <= limit <= 100):
            raise AccountFault("sales_price_invalid")
        result = self._rpc("admin_get_editorlm_sales_prices", token, {"p_environment": environment, "p_offset": offset, "p_limit": limit})
        if (not isinstance(result, dict) or set(result) != {"offset", "limit", "total", "rows"}
                or type(result["offset"]) is not int or result["offset"] != offset
                or type(result["limit"]) is not int or result["limit"] != limit or type(result["total"]) is not int or result["total"] < 0
                or not isinstance(result["rows"], list) or len(result["rows"]) != min(limit, max(0, result["total"] - offset))):
            raise AccountFault("account_response_invalid")
        rows = [snapshot(row) for row in result["rows"]]
        ids = [row["id"] for row in rows]
        if ids != sorted(set(ids)) or any(row["environment"] != environment or row["revision"] != row["current_revision"] for row in rows):
            raise AccountFault("account_response_invalid")
        return result | {"rows": rows}

    @staticmethod
    def _confirmation(action, payload, result):
        row = snapshot(result)
        if row["id"] != payload["id"]:
            raise AccountFault("account_response_invalid")
        if action == "draft":
            expected = definition(payload["definition"])
            if (row["revision"] != payload["expected_revision"] + 1 or row["current_revision"] != row["revision"]
                    or any(row[key] != expected[key] for key in DEFINITION_FIELDS)):
                raise AccountFault("account_response_invalid")
        elif row["revision"] != payload["revision"] or row["published_revision"] != payload["revision"] or row["enabled"] != payload["enabled"]:
            raise AccountFault("account_response_invalid")
        return row

    def apply(self, token, action, payload, action_id, reason):
        args = action_arguments(action, payload, action_id, reason)
        name = "admin_put_editorlm_sales_price" if action == "draft" else "admin_publish_editorlm_sales_price"
        return self._confirmation(action, payload, self._rpc(name, token, args))

    def operation(self, token, action, payload, action_id, reason):
        args = action_arguments(action, payload, action_id, reason)
        name = "admin_get_editorlm_sales_price_operation" if action == "draft" else "admin_get_editorlm_sales_publication_operation"
        result = self._rpc(name, token, args)
        if not isinstance(result, dict):
            raise AccountFault("account_response_invalid")
        if result == {"state": "not_confirmed"}:
            return result
        if set(result) != {"state", "result"} or result["state"] != "committed":
            raise AccountFault("account_response_invalid")
        return {"state": "committed", "result": self._confirmation(action, payload, result["result"])}
