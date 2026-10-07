"""One-use website approval, redeemable only by its operator-bound workspace.

The service stores key hashes, not workspace keys. Browser credentials stay in
encrypted records; an independently rotating OAuth session goes server-to-server.
"""
import re
import secrets

from auth_provider import AuthFault
from browser_sessions import BrowserFault
from secret_records import record_id


class CloudAccountBridge:
    def __init__(self, sessions, provider, context_for_cookie, keys):
        self.sessions, self.provider = sessions, provider
        self.context_for_cookie, self.keys = context_for_cookie, keys

    def prepare(self, context, cookie):
        if context.user_id not in self.keys:
            return
        # Current authenticated website entry is the only source of approval.
        with self.sessions.store.transaction() as tx:
            tx.put("desktop_signin", record_id("cloud-account:" + context.user_id),
                   {"kind": "cloud-account", "cookie": cookie, "key_hash": self.keys[context.user_id]},
                   self.sessions.clock() + 300, account_id=context.user_id)

    def redeem(self, key):
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", key):
            raise BrowserFault("request_not_allowed")
        digest = record_id(key)
        user = next((user for user, expected in self.keys.items()
                     if secrets.compare_digest(expected, digest)), None)
        if user is None:
            raise BrowserFault("request_not_allowed")
        with self.sessions.store.transaction() as tx:
            pending = tx.get("desktop_signin", record_id("cloud-account:" + user))
            if not pending:
                return None
            tx.delete("desktop_signin", record_id("cloud-account:" + user))
        # Consume before network calls. A failed/uncertain issue is never replayed.
        if pending.get("kind") != "cloud-account" or not secrets.compare_digest(pending["key_hash"], digest):
            raise BrowserFault("request_not_allowed")
        context = self.context_for_cookie(pending["cookie"])
        if context.user_id != user:
            raise BrowserFault("request_not_allowed")
        session = self.provider.create_browser_session(context.access_token)
        if session.user_id != user:
            self.provider.logout_local(session.access_token)
            raise AuthFault("authentication_response_invalid")
        return session
