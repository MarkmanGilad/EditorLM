"""AES-256-GCM for the bounded result retention. The key comes from the server secret store."""
import base64
import os


class ResultCipher:
    def __init__(self, key):
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        raw = base64.b64decode(key, validate=True) if isinstance(key, str) else key
        if not isinstance(raw, bytes) or len(raw) != 32: raise ValueError('a 256-bit result key is required')
        self.aead = AESGCM(raw)

    def encrypt(self, plaintext, associated):
        nonce = os.urandom(12)
        return nonce + self.aead.encrypt(nonce, plaintext, associated)

    def decrypt(self, sealed, associated):
        if not isinstance(sealed, bytes) or len(sealed) < 28: raise ValueError('sealed result invalid')
        return self.aead.decrypt(sealed[:12], sealed[12:], associated)
