"""Owner-authorized checkout dispatch with durable, non-repeating POST intents."""
from copy import deepcopy
import hashlib
import json
import math
import time
from uuid import uuid4

from account_gateway import AccountFault, identifier
from paddle_api import PaddleAPI, PaddleFault, provider_id, check_price
from paddle_reconciliation import scan_page, verify_candidate
from secret_records import record_id


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


class PaddleCheckout:
    def __init__(self, store, purchases, api, *, clock=time.time):
        if (not isinstance(api, PaddleAPI) or getattr(store, "ledger_unit", None) != "microcredits"
                or api.configuration.target != purchases.configuration.target):
            raise ValueError("paddle_checkout_configuration_invalid")
        self.store, self.purchases, self.api = store, purchases, api
        self.configuration = api.configuration
        self.clock = clock

    def resolve(self, context, transaction):
        provider_id(transaction, "txn")
        result = self._command(identifier(context.user_id), None, "resolve", {"transaction_id": transaction})
        if not isinstance(result, dict) or set(result) != {"id"}:
            raise AccountFault("account_response_invalid")
        return identifier(result["id"])

    def view(self, context, intent):
        reviewed = self.purchases.intent(context.access_token, identifier(intent))
        snapshot = self._command(identifier(context.user_id), intent, "inspect", {})
        if (not isinstance(snapshot, dict) or snapshot.get("id") != intent or snapshot.get("account_id") != context.user_id
                or snapshot.get("environment") != self.configuration.environment
                or snapshot.get("state") not in {"checkout_ready", "paid"}):
            raise AccountFault("purchase_checkout_pending")
        return {"id": intent, "state": snapshot["state"], "transaction_id": provider_id(snapshot.get("transaction_id"), "txn"),
                "reviewed": reviewed}

    def _command(self, owner, intent, action, data):
        try:
            return self.store.paddle_checkout(self.configuration.target, owner, intent, action, data)
        except Exception:
            raise AccountFault("account_service_unavailable") from None

    def _key(self, purpose, owner, intent=None):
        return record_id(purpose + ":" + self.configuration.environment + ":" + owner + (":" + intent if intent else ""))

    def _locked(self, tx, purpose, owner, intent=None):
        key = self._key(purpose, owner, intent)
        tx.rate_status(key)
        row = tx.get(purpose, key)
        if row is not None and (row.get("account_id") != owner or row.get("target") != self.configuration.target):
            raise AccountFault("purchase_dispatch_conflict")
        return key, row

    def _save(self, tx, purpose, key, owner, row):
        tx.put(purpose, key, row, None, account_id=owner)

    def _tags(self, owner):
        return {"editorlm_account_id": owner, "editorlm_environment": self.configuration.environment,
                "editorlm_project_ref": self.configuration.deployment.project_ref}

    def _recover(self, purpose, owner, row, match, tags, *, intent=None, offer=None):
        # Leave the original in-flight dispatch alone. A later caller can only
        # read provider state; it never obtains another POST permission.
        ready_at = row.get('reconcile_after')
        if type(ready_at) not in (int, float) or not math.isfinite(ready_at) or self.clock() < ready_at:
            return row
        kind = 'customers' if purpose == 'paddle_customer' else 'transactions'
        if kind == 'transactions' and row['phase'] == 'authorizing':
            # POST requires a committed transition to sending. The CAS below
            # closes that transition, including for a delayed original caller
            # still holding its SQL permit. This is positive local evidence of
            # no send, not a conclusion drawn from an empty provider list.
            receipt = {'dispatch_id': row['dispatch_id'], 'receipt_id': str(uuid4()), 'outcome': 'rejected',
                       'transaction_id': None, 'evidence_sha256': fingerprint({'not_sent': row})}
            result = row | {'phase': 'received', 'receipt': receipt}
        else:
            progress = scan_page(self.api, kind, match, tags, row.get('reconciliation'))
            result = row | {'reconciliation': progress, 'reconcile_after': self.clock() + 1}
            if progress['conflict']:
                result['phase'] = 'attention'
            elif progress['complete'] and progress['candidate_id'] is not None:
                response = verify_candidate(self.api, kind, match, tags, progress['candidate_id'], offer=offer)
                if kind == 'customers':
                    receipt = {'customer_id': response.data['id'], 'evidence_sha256': response.sha256}
                else:
                    cancelled = response.data['status'] == 'canceled'
                    receipt = {'dispatch_id': row['dispatch_id'], 'receipt_id': str(uuid4()),
                               'outcome': 'rejected' if cancelled else 'created',
                               'transaction_id': None if cancelled else response.data['id'], 'evidence_sha256': response.sha256}
                result.update(phase='received', receipt=receipt)
        with self.store.transaction() as tx:
            key, current = self._locked(tx, purpose, owner, intent)
            if current != row:
                raise AccountFault('purchase_dispatch_pending')
            self._save(tx, purpose, key, owner, result)
        return result

    def _customer(self, context, intent):
        owner = context.user_id
        purpose = "paddle_customer"
        tags = self._tags(owner)
        request_hash = fingerprint({"email": context.email, "custom_data": tags})
        send = False
        with self.store.transaction() as tx:
            key, row = self._locked(tx, purpose, owner)
            if row is None:
                row = {"account_id": owner, "target": self.configuration.target, "phase": "sending",
                       "request_sha256": request_hash, "reconcile_after": self.clock() + 60}
                self._save(tx, purpose, key, owner, row)
                send = True
            elif row.get("request_sha256") != request_hash:
                raise AccountFault("purchase_customer_conflict")
        if send:
            try:
                response = self.api.create_customer(context.email, tags)
                result = row | {"phase": "received", "receipt": {"customer_id": response.data["id"], "evidence_sha256": response.sha256}}
            except PaddleFault as error:
                result = row | {"phase": "rejected" if error.outcome == "rejected" else "uncertain"}
            # A failed write leaves sending intact. A later call must reconcile,
            # never repeat the customer POST because it lacks a saved response.
            with self.store.transaction() as tx:
                key, current = self._locked(tx, purpose, owner)
                if current != row:
                    raise AccountFault("purchase_dispatch_conflict")
                self._save(tx, purpose, key, owner, result)
            row = result
        elif row.get('phase') in {'sending', 'uncertain'}:
            row = self._recover(purpose, owner, row, context.email, tags)
        if row.get("phase") != "received":
            raise AccountFault("purchase_customer_pending")
        receipt = row.get("receipt")
        if not isinstance(receipt, dict) or set(receipt) != {"customer_id", "evidence_sha256"}:
            raise AccountFault("purchase_dispatch_conflict")
        provider_id(receipt["customer_id"], "ctm")
        result = self._command(owner, intent, "bind_customer", receipt)
        if result != {"customer_id": receipt["customer_id"]}:
            raise AccountFault("account_response_invalid")
        return receipt["customer_id"]

    def start(self, context, intent):
        owner, intent = identifier(context.user_id), identifier(intent)
        with self.store.transaction() as tx:
            allowed = tx.allow(record_id("paddle-checkout-rate:" + owner), 24, 60)
        if not allowed:
            raise AccountFault("account_rate_limited")
        # Public owner-scoped RPC confirms that this caller owns the reviewed
        # purchase. Raw provider IDs come only from the narrow SQL wrapper.
        reviewed = self.purchases.intent(context.access_token, intent)
        snapshot = self._command(owner, intent, "inspect", {})
        if (not isinstance(snapshot, dict) or set(snapshot) != {"id", "account_id", "environment", "state", "offer", "customer_id", "dispatch_id", "transaction_id"}
                or snapshot["id"] != intent or snapshot["account_id"] != owner or snapshot["environment"] != self.configuration.environment
                or not isinstance(snapshot["offer"], dict)
                or {k: v for k, v in snapshot["offer"].items() if k not in {"product_id", "provider_price_id", "subscription_id"}} != reviewed["offer"]):
            raise AccountFault("account_response_invalid")
        if snapshot["state"] in {"checkout_ready", "paid"}:
            return {"id": intent, "state": snapshot["state"], "transaction_id": provider_id(snapshot["transaction_id"], "txn")}
        if snapshot["state"] == "prepared":
            self.purchases.context(context.access_token, for_new_purchase=True)
            check_price(self.api.get("prices", provider_id(snapshot["offer"].get("provider_price_id"), "pri")).data, snapshot["offer"])
        elif snapshot["state"] not in {"dispatching", "uncertain"}:
            raise AccountFault("purchase_state_conflict")
        customer = snapshot["customer_id"] or self._customer(context, intent)
        provider_id(customer, "ctm")
        offer = snapshot["offer"]
        price = provider_id(offer.get("provider_price_id"), "pri")
        purpose = "paddle_checkout"
        with self.store.transaction() as tx:
            key, row = self._locked(tx, purpose, owner, intent)
            if row is None:
                if snapshot["state"] != "prepared":
                    raise AccountFault("purchase_dispatch_conflict")
                row = {"account_id": owner, "target": self.configuration.target, "intent_id": intent,
                       "dispatch_id": str(uuid4()), "phase": "prepared", "customer_id": customer,
                       "offer_sha256": fingerprint(offer), "reconcile_after": self.clock() + 60}
                self._save(tx, purpose, key, owner, row)
            if (row.get("intent_id") != intent or row.get("customer_id") != customer
                    or row.get("offer_sha256") != fingerprint(offer)):
                raise AccountFault("purchase_dispatch_conflict")
        if (row['phase'] == 'sending' or (row['phase'] == 'authorizing' and snapshot['state'] != 'prepared')
                or (row['phase'] == 'received' and row.get('receipt', {}).get('outcome') == 'unknown')):
            tags = self._tags(owner) | {'editorlm_intent_id': intent, 'editorlm_dispatch_id': row['dispatch_id']}
            row = self._recover(purpose, owner, row, customer, tags, intent=intent, offer=offer)
        send = False
        if row["phase"] in {"prepared", "authorizing"}:
            if row["phase"] == "prepared":
                with self.store.transaction() as tx:
                    key, current = self._locked(tx, purpose, owner, intent)
                    if current != row:
                        raise AccountFault("purchase_dispatch_pending")
                    row = row | {"phase": "authorizing", "reconcile_after": self.clock() + 60}
                    self._save(tx, purpose, key, owner, row)
            # The SQL permit is committed before any provider request. If its
            # response is lost, replay returns send_authorized=false.
            permit = self._command(owner, intent, "begin", {"dispatch_id": row["dispatch_id"]})
            if (not isinstance(permit, dict) or permit.get("id") != intent or permit.get("dispatch_id") != row["dispatch_id"]
                    or type(permit.get("send_authorized")) is not bool):
                raise AccountFault("account_response_invalid")
            if permit["send_authorized"] and (permit.get("environment") != self.configuration.environment
                    or permit.get("customer_id") != customer or permit.get("offer") != offer or permit.get("state") != "dispatching"):
                raise AccountFault("account_response_invalid")
            if not permit["send_authorized"]:
                # Another caller may still hold the sole successful permit.
                # Do not overwrite its journal or turn false into a new POST.
                raise AccountFault("purchase_dispatch_pending")
            with self.store.transaction() as tx:
                key, current = self._locked(tx, purpose, owner, intent)
                if current != row:
                    raise AccountFault("purchase_dispatch_conflict")
                row = row | {"phase": "sending", "reconcile_after": self.clock() + 60}
                self._save(tx, purpose, key, owner, row)
            send = permit["send_authorized"]
        if send:
            tags = self._tags(owner) | {"editorlm_intent_id": intent, "editorlm_dispatch_id": row["dispatch_id"]}
            request = {"customer_id": customer, "price_id": price, "custom_data": tags}
            try:
                response = self.api.create_transaction(customer, price, tags,
                    self.configuration.deployment.web_origin + "/account/purchases/pay", offer=offer)
                outcome, transaction, evidence = "created", response.data["id"], response.sha256
            except PaddleFault as error:
                outcome, transaction = ("rejected" if error.outcome == "rejected" else "unknown"), None
                evidence = fingerprint({"request": request, "outcome": outcome, "error": error.code})
            result = row | {"phase": "received", "receipt": {"dispatch_id": row["dispatch_id"], "receipt_id": str(uuid4()),
                            "outcome": outcome, "transaction_id": transaction, "evidence_sha256": evidence}}
            with self.store.transaction() as tx:
                key, current = self._locked(tx, purpose, owner, intent)
                if current != row:
                    raise AccountFault("purchase_dispatch_conflict")
                self._save(tx, purpose, key, owner, result)
            row = result
        if row["phase"] != "received":
            raise AccountFault("purchase_dispatch_pending")
        result = self._command(owner, intent, "finish", deepcopy(row["receipt"]))
        if not isinstance(result, dict) or result.get("id") != intent:
            raise AccountFault("account_response_invalid")
        return {"id": intent, "state": result["state"], "transaction_id": row["receipt"]["transaction_id"]}
