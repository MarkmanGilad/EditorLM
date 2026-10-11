"""Paddle signature verification and minimal durable inbox ingress.

No payment is granted here. The worker must fetch authoritative provider state.
Raw bodies, signatures and personal fields never enter the store or error text.
"""
from dataclasses import dataclass, field
from datetime import datetime
import hashlib
import hmac
import json
import math
import re
import time

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from account_deployment import AccountDeployment
from paddle_event import event_sha256

WEBHOOK_PATH = "/api/payments/paddle/webhook"
MAX_BODY = 1048576
ID = r"[a-z0-9]{26}"
KINDS = {"transaction": "txn", "subscription": "sub", "adjustment": "adj", "customer": "ctm"}


class WebhookFault(ValueError):
    def __init__(self, status, code):
        self.status, self.code = status, code
        super().__init__(code)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate_json_key")
        result[key] = value
    return result


@dataclass(frozen=True)
class WebhookConfiguration:
    deployment: AccountDeployment
    environment: str
    secret: str = field(repr=False)

    def __post_init__(self):
        if (not isinstance(self.deployment, AccountDeployment)
                or self.deployment.name != "credits-new-azure"
                or self.environment not in ("sandbox", "live")
                or not isinstance(self.secret, str)
                or not re.fullmatch(r"pdl_ntfset_[!-~]{32,240}", self.secret)):
            raise ValueError("paddle_webhook_configuration_invalid")

    @property
    def target(self):
        return {"environment": self.environment, "project_ref": self.deployment.project_ref,
                "account_origin": self.deployment.web_origin}


def webhook_configuration(environment, deployment):
    raw = environment.get("EDITORLM_PADDLE_WEBHOOK_CONFIGURATION")
    if raw is None:
        return None
    try:
        if not isinstance(raw, str) or len(raw) > 4096:
            raise ValueError()
        value = json.loads(raw, object_pairs_hook=unique_object)
        if not isinstance(value, dict) or set(value) != {"environment", "secret"}:
            raise ValueError()
        return WebhookConfiguration(deployment, value["environment"], value["secret"])
    except (TypeError, ValueError, RecursionError):
        raise ValueError("paddle_webhook_configuration_invalid") from None


def verify_signature(body, headers, secret, now):
    """Authenticate original bytes before JSON parsing; accept rotating h1 values."""
    if not isinstance(body, bytes) or not body or len(body) > MAX_BODY:
        raise WebhookFault(413 if isinstance(body, bytes) and len(body) > MAX_BODY else 400,
                           "paddle_body_invalid")
    try:
        if len(headers) != 1 or not isinstance(headers[0], str) or len(headers[0]) > 2048:
            raise ValueError()
        timestamps, signatures = [], []
        for part in headers[0].split(";"):
            key, value = part.strip().split("=", 1)
            if key == "ts" and re.fullmatch(r"[1-9][0-9]{0,11}", value):
                timestamps.append(value)
            elif key == "h1" and re.fullmatch(r"[a-f0-9]{64}", value):
                signatures.append(value)
            else:
                raise ValueError()
        if (len(timestamps) != 1 or not 1 <= len(signatures) <= 16
                or not isinstance(now, (float, int)) or isinstance(now, bool) or not math.isfinite(now)
                or abs(now - int(timestamps[0])) > 5):
            raise ValueError()
        expected = hmac.new(secret.encode("ascii"), timestamps[0].encode("ascii") + b":" + body,
                            hashlib.sha256).hexdigest()
        matches = [hmac.compare_digest(expected, signature) for signature in signatures]
        if not any(matches):
            raise ValueError()
    except (TypeError, ValueError, UnicodeError):
        raise WebhookFault(401, "paddle_signature_invalid") from None


def project_event(body):
    """Discard provider payload after extracting scope and both fingerprints."""
    try:
        def invalid_constant(_):
            raise ValueError()
        value = json.loads(body.decode("utf-8"), object_pairs_hook=unique_object,
                           parse_constant=invalid_constant)
        if not isinstance(value, dict):
            raise ValueError()
        event, kind_action, occurred, data = (value.get(key) for key in ("event_id", "event_type", "occurred_at", "data"))
        if (not isinstance(event, str) or not re.fullmatch("evt_" + ID, event)
                or not isinstance(value.get("notification_id"), str)
                or not re.fullmatch("ntf_" + ID, value["notification_id"])
                or not isinstance(kind_action, str) or not re.fullmatch(r"[a-z]+\.[a-z][a-z0-9_]{0,95}", kind_action)
                or not isinstance(occurred, str)
                or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})", occurred)
                or not isinstance(data, dict)):
            raise ValueError()
        datetime.fromisoformat(occurred.replace("Z", "+00:00"))
        kind = kind_action.split(".", 1)[0]
        if kind not in KINDS:
            raise WebhookFault(422, "paddle_event_unsupported")
        resource = data.get("id")
        if not isinstance(resource, str) or not re.fullmatch(KINDS[kind] + "_" + ID, resource):
            raise ValueError()
        return {"event_id": event, "body_sha256": hashlib.sha256(body).hexdigest(),
                "event_sha256": event_sha256(value), "notification_id": value['notification_id'],
                "event_type": kind_action, "resource_kind": kind, "resource_id": resource,
                "occurred_at": occurred}
    except (TypeError, ValueError, RecursionError) as error:
        if isinstance(error, WebhookFault):
            raise
        raise WebhookFault(400, "paddle_event_invalid") from None


class PaddleWebhook:
    def __init__(self, store, configuration, *, clock=time.time):
        if not isinstance(configuration, WebhookConfiguration) or getattr(store, "ledger_unit", None) != "microcredits":
            raise ValueError("paddle_webhook_configuration_invalid")
        self.store, self.configuration, self.clock = store, configuration, clock

    def receive(self, body, signatures):
        verify_signature(body, signatures, self.configuration.secret, self.clock())
        event = project_event(body)
        try:
            receipt = self.store.receive_paddle_event(self.configuration.target, event)
            if (not isinstance(receipt, dict)
                    or set(receipt) != {"environment", "event_id", "duplicate", "conflict", "state"}
                    or receipt["environment"] != self.configuration.environment or receipt["event_id"] != event["event_id"]
                    or type(receipt["duplicate"]) is not bool or type(receipt["conflict"]) is not bool
                    or receipt["state"] not in {"queued", "processing", "processed", "attention"}
                    or (receipt["conflict"] and receipt["state"] != "attention")):
                raise ValueError()
        except Exception:
            raise WebhookFault(503, "paddle_inbox_unavailable") from None
        # A persisted conflict is acknowledged too: it requires reconciliation,
        # not repeated delivery. No financial action occurs in this request.


def register_paddle_webhook(app, service):
    @app.post(WEBHOOK_PATH)
    async def receive(request: Request):
        if service is None:
            return JSONResponse({"error": "paddle_webhook_unavailable"}, 503)
        if (len(request.headers.getlist("content-type")) != 1
                or request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json"
                or request.headers.get("content-encoding", "identity").lower() != "identity"):
            return JSONResponse({"error": "paddle_content_invalid"}, 415)
        try:
            body = await request.body()  # SafeRequests bounds and preserves bytes.
            await run_in_threadpool(service.receive, body, request.headers.getlist("paddle-signature"))
        except WebhookFault as error:
            return JSONResponse({"error": error.code}, error.status)
        return JSONResponse({"received": True}, 200)
