"""Authenticated encryption for short-lived flows and opaque browser sessions."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class RecordFault(Exception):
    pass


def opaque_token() -> str:
    return secrets.token_urlsafe(32)


def record_id(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


class RecordCipher:
    def __init__(self, active_key: str, keys: dict[str, bytes]):
        if (active_key not in keys or not keys or len(keys) > 10
                or any(not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", key) or len(value) != 32 for key, value in keys.items())):
            raise RecordFault("session_key_configuration_invalid")
        self.active_key, self.keys = active_key, dict(keys)

    @staticmethod
    def _aad(purpose: str, identifier: str) -> bytes:
        if not re.fullmatch(r"[a-z_]{1,32}", purpose) or not re.fullmatch(r"[a-f0-9]{64}", identifier):
            raise RecordFault("session_record_invalid")
        return f"editorlm-account-v1:{purpose}:{identifier}".encode("ascii")

    def seal(self, purpose: str, identifier: str, values: dict) -> str:
        plaintext = json.dumps(values, separators=(",", ":"), ensure_ascii=False).encode("utf8")
        if len(plaintext) > 65536:
            raise RecordFault("session_record_invalid")
        nonce = secrets.token_bytes(12)
        ciphertext = AESGCM(self.keys[self.active_key]).encrypt(nonce, plaintext, self._aad(purpose, identifier))
        return self.active_key + "." + base64.urlsafe_b64encode(nonce + ciphertext).decode("ascii")

    def open(self, purpose: str, identifier: str, sealed: str) -> dict:
        try:
            if len(sealed) > 90000:
                raise ValueError()
            key_id, encoded = sealed.split(".", 1)
            blob = base64.b64decode(encoded, altchars=b"-_", validate=True)
            plaintext = AESGCM(self.keys[key_id]).decrypt(blob[:12], blob[12:], self._aad(purpose, identifier))
            value = json.loads(plaintext)
            if not isinstance(value, dict):
                raise ValueError()
            return value
        except (KeyError, ValueError, TypeError, InvalidTag):
            raise RecordFault("session_record_invalid") from None
