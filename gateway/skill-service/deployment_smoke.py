"""Private-session authentication for unattended, non-billable release smoke.

The operator provisions a dedicated, non-admin test account beforehand. This
module cannot create users, grant access, send email or call embedding providers.
"""
from __future__ import annotations

import base64
import json
import re
from contextlib import contextmanager
from uuid import UUID

from smoke_service import SmokeFailure, require

SUPABASE_ORIGIN = "https://kggaqypblwbpttlovtns.supabase.co"
MAX_AUTH_BYTES = 131072


def validate_public_key(value: str):
    require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,16384}", value), "smoke_public_key_invalid")
    if value.startswith("sb_publishable_"):
        return
    try:
        encoded = value.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        require(claims.get("role") == "anon", "smoke_public_key_invalid")
    except Exception:
        raise SmokeFailure("smoke_public_key_invalid") from None


class SmokeIdentity:
    def __init__(self, client, public_key: str, email: str, password: str, user_id: str):
        validate_public_key(public_key)
        require(isinstance(email, str) and re.fullmatch(r"[^\s@]{1,128}@[^\s@]{1,128}", email), "smoke_identity_invalid")
        require(isinstance(password, str) and 16 <= len(password) <= 4096 and not re.search(r"[\r\n\x00]", password), "smoke_identity_invalid")
        try:
            require(str(UUID(user_id)) == user_id, "smoke_identity_invalid")
        except (ValueError, TypeError, AttributeError):
            raise SmokeFailure("smoke_identity_invalid") from None
        self.client, self.public_key = client, public_key
        self.email, self.password, self.user_id = email, password, user_id

    def _request(self, method: str, path: str, payload=None, token=None):
        # All paths are fixed by this module. Auth secrets never share a client
        # header with the Render API or managed-service origin.
        headers = {"apikey": self.public_key, "Cache-Control": "no-store"}
        if token:
            headers["Authorization"] = "Bearer " + token
        try:
            with self.client.stream(method, SUPABASE_ORIGIN + path, headers=headers,
                                    json=payload, follow_redirects=False) as response:
                require(200 <= response.status_code < 500 and not 300 <= response.status_code < 400,
                        "smoke_identity_http_failure")
                if response.status_code == 204:
                    return 204, {}
                require(response.headers.get("content-type", "").split(";", 1)[0].strip().lower() == "application/json",
                        "smoke_identity_response_invalid")
                body = bytearray()
                for chunk in response.iter_bytes():
                    require(len(body) + len(chunk) <= MAX_AUTH_BYTES, "smoke_identity_response_invalid")
                    body.extend(chunk)
                data = json.loads(body)
                require(isinstance(data, (dict, list)), "smoke_identity_response_invalid")
                return response.status_code, data
        except SmokeFailure:
            raise
        except Exception:
            raise SmokeFailure("smoke_identity_transport_failure") from None

    @contextmanager
    def session(self):
        token = None
        try:
            status, session = self._request("POST", "/auth/v1/token?grant_type=password",
                                            {"email": self.email, "password": self.password})
            require(status == 200 and isinstance(session, dict), "smoke_identity_signin_failed")
            access = session.get("access_token")
            require(isinstance(access, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,16384}", access), "smoke_identity_response_invalid")
            token = access
            # No refresh token is retained or written into a repository secret.
            # A fresh independent session is acquired for each verification.
            session.clear()
            status, user = self._request("GET", "/auth/v1/user", token=token)
            require(status == 200 and isinstance(user, dict) and user.get("id") == self.user_id
                    and isinstance(user.get("email"), str) and user["email"].casefold() == self.email.casefold()
                    and bool(user.get("email_confirmed_at")),
                    "smoke_identity_mismatch")
            status, account = self._request("POST", "/rest/v1/rpc/get_current_editorlm_account", {}, token)
            require(status == 200 and isinstance(account, list) and len(account) == 1
                    and isinstance(account[0], dict) and account[0].get("status") == "active", "smoke_identity_account_inactive")
            # Fail closed unless the authoritative admin lookup returns exactly
            # its known non-admin denial. Network/RPC errors are not a denial.
            status, admin = self._request("POST", "/rest/v1/rpc/get_editorlm_admin_context", {}, token)
            require(status == 400 and isinstance(admin, dict) and admin.get("code") == "P0001"
                    and admin.get("message") == "admin_required", "smoke_identity_must_be_non_admin")
            yield token
        finally:
            if token:
                try:
                    status, _ = self._request("POST", "/auth/v1/logout?scope=local", token=token)
                    require(status == 204, "smoke_identity_cleanup_failed")
                except Exception:
                    raise SmokeFailure("smoke_identity_cleanup_failed") from None
                finally:
                    token = None
