"""Bounded lossless storage for the Auth provider's large SVG authenticator QR."""
import base64
import binascii
import zlib

MAX_SVG_BYTES = 512 * 1024
MAX_COMPRESSED_BYTES = 24 * 1024


def pack_qr(svg: str) -> str:
    if not isinstance(svg, str):
        raise ValueError("mfa_qr_invalid")
    raw = svg.encode("utf8")
    if not 1 <= len(raw) <= MAX_SVG_BYTES:
        raise ValueError("mfa_qr_invalid")
    packed = zlib.compress(raw)
    if len(packed) > MAX_COMPRESSED_BYTES:
        raise ValueError("mfa_qr_invalid")
    return base64.b64encode(packed).decode("ascii")


def unpack_qr(packed: str) -> bytes:
    try:
        if not isinstance(packed, str) or len(packed) > 4 * ((MAX_COMPRESSED_BYTES + 2) // 3):
            raise ValueError()
        compressed = base64.b64decode(packed, validate=True)
        if len(compressed) > MAX_COMPRESSED_BYTES:
            raise ValueError()
        decoder = zlib.decompressobj()
        raw = decoder.decompress(compressed, MAX_SVG_BYTES + 1)
        if not raw or len(raw) > MAX_SVG_BYTES or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
            raise ValueError()
        return raw
    except (ValueError, binascii.Error, zlib.error):
        raise ValueError("mfa_qr_invalid") from None
