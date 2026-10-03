"""Versioned, domain-separated trial identities; keys never enter the database."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets


GROUP_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"


def new_group_code() -> str:
    return "".join(secrets.choice(GROUP_CODE_ALPHABET) for _ in range(6))


class TrialFault(Exception):
    def __init__(self, code="trial_service_unavailable"):
        super().__init__(code)
        self.code = code


def normalized_email(value: str) -> str:
    if (not isinstance(value, str) or len(value) > 254
            or re.fullmatch(r"[^\s@<>\x00-\x1f]{1,64}@[^\s@<>\x00-\x1f]{1,189}", value) is None):
        raise TrialFault("account_unverified")
    # Match the existing email identity contract. Do not strip provider-specific
    # dots or plus suffixes, and never treat an email address as a unique person.
    return value.casefold()


class TrialIdentity:
    def __init__(self, active_key: str, keys: dict[str, bytes]):
        if (not isinstance(keys, dict) or not 1 <= len(keys) <= 10 or active_key not in keys
                or any(not isinstance(key, str) or re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", key) is None
                       or not isinstance(value, bytes) or len(value) != 32 for key, value in keys.items())):
            raise TrialFault("trial_identity_unavailable")
        self.active_key = active_key
        self._keys = dict(keys)

    def verified_identity(self, verified_email: str) -> list[dict[str, str]]:
        email = normalized_email(verified_email).encode("utf8")
        return [{"key_id": key,
                 "digest": hmac.new(secret, b"editorlm-trial-email-v1\0" + email, hashlib.sha256).hexdigest(),
                 "key_check": hmac.new(secret, b"editorlm-trial-key-check-v1", hashlib.sha256).hexdigest()}
                for key, secret in sorted(self._keys.items())]


def group_code_hash(code: str | None) -> str | None:
    if code is None:
        return None
    if not isinstance(code, str) or len(code) > 100:
        raise TrialFault("trial_group_unavailable")
    compact = re.sub(r"[\s-]", "", code)
    if len(compact) == 6 and all(char in GROUP_CODE_ALPHABET + GROUP_CODE_ALPHABET.lower() for char in compact):
        code = compact.upper()
    elif re.fullmatch(r"[A-Za-z0-9_-]{43}", code) is None:
        raise TrialFault("trial_group_unavailable")
    # Already issued long codes retain their case-sensitive digest. No source
    # records are rewritten, and neither format sends raw codes to SQL.
    return hashlib.sha256(("editorlm-trial-group-v1\0" + code).encode("ascii")).hexdigest()
