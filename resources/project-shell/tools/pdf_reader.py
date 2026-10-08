"""Read-only, bounded PDF opening shared by source text and inventory routes.

Never rewrite the source or serialize a repaired document. Native tolerant
parsing handles recoverable cross-reference defects. A single stricter retry
may discard a recognized transport/text prefix or restore a missing terminal
EOF marker after an intact startxref, in memory only.
"""
from io import BytesIO
from pathlib import Path
import re

from pypdf import PdfReader
from pypdf.errors import PdfReadError

MAX_INPUT_BYTES = 128000000
MAX_PREFIX_BYTES = 4096
MAX_PAGES = 10000


class PdfSourceError(ValueError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(f'{code}: {message}')


def _prefix_length(data):
    header = re.search(rb'%PDF-[12]\.[0-9](?=[\r\n])', data[:MAX_PREFIX_BYTES + 16])
    if header is None or not 0 < header.start() <= MAX_PREFIX_BYTES:
        return 0
    prefix = data[:header.start()]
    if prefix.startswith(b'\xef\xbb\xbf'):
        prefix = prefix[3:]
    if not prefix.strip():
        return header.start()
    # HTTP status/header wrappers, including a lone Content-length line.
    # Do not mistake an HTML error page or arbitrary binary for a wrapper.
    lines = prefix.strip().splitlines()
    if lines and re.fullmatch(rb'HTTP/1\.[01] [0-9]{3}[^\r\n]*', lines[0]):
        lines = lines[1:]
    if lines and all(re.fullmatch(rb"[!#$%&'*+.^_`|~0-9A-Za-z-]+:[\t\x20-\x7e]*", line) for line in lines):
        return header.start()
    return 0


def _open(data, strict):
    reader = PdfReader(BytesIO(data), strict=strict)
    if reader.is_encrypted:
        raise PdfSourceError('pdf_encrypted', 'Encrypted PDF requires a supported unlocked source.')
    # Force lazy catalog/page-tree failures inside the recovery boundary.
    root = reader.trailer['/Root']
    if root.get('/Type') != '/Catalog' or '/Pages' not in root:
        raise PdfReadError('Invalid PDF catalog or missing page tree')
    count = len(reader.pages)
    if not 1 <= count <= MAX_PAGES:
        raise PdfSourceError('pdf_page_limit', 'PDF physical page count is outside the supported limit.')
    if strict and root['/Pages'].get('/Count') != count:
        raise PdfReadError('Declared and parsed physical page counts disagree')
    return reader


def read_pdf(source):
    """Return (reader, diagnostics); identity always belongs to original bytes.

    Resource, I/O and encryption errors never trigger structural recovery.
    Callers retain their existing worker time/memory limits.
    """
    if isinstance(source, bytes):
        data = source
    else:
        with Path(source).open('rb') as stream:
            data = stream.read(MAX_INPUT_BYTES + 1)
    if len(data) > MAX_INPUT_BYTES:
        raise PdfSourceError('pdf_byte_limit', 'PDF input exceeds its byte limit.')
    try:
        reader = _open(data, strict=False)
        return reader, dict(strategy='native_tolerant', prefixBytesRemoved=0)
    except (PdfReadError, KeyError, TypeError, ValueError, RecursionError) as error:
        if isinstance(error, PdfSourceError):
            raise
        original_error = error
    offset = _prefix_length(data)
    candidate = data[offset:] if offset else data
    # Only a missing terminal marker can be supplied. A truncated object,
    # trailer or pointer cannot be reconstructed by this recovery rule.
    tail = re.search(rb'\bstartxref\s+([0-9]+)\s*\Z', candidate[-128:])
    restore_eof = False
    if tail:
        pointer = int(tail.group(1))
        target = candidate[pointer:pointer + 64]
        restore_eof = target.startswith(b'xref') or bool(re.match(rb'[0-9]+\s+[0-9]+\s+obj\b', target))
    if restore_eof:
        candidate += b'\n%%EOF\n'
    if offset or restore_eof:
        try:
            reader = _open(candidate, strict=True)
            strategy = 'prefix_removed_strict' if not restore_eof else 'eof_restored_strict' if not offset else 'prefix_and_eof_strict'
            return reader, dict(strategy=strategy, prefixBytesRemoved=offset, eofMarkerRestored=restore_eof)
        except (PdfReadError, KeyError, TypeError, ValueError, RecursionError) as error:
            if isinstance(error, PdfSourceError):
                raise
            raise PdfSourceError('pdf_invalid_structure',
                f'PDF structure could not be read; bounded recovery also failed ({type(error).__name__}).') from error
    raise PdfSourceError('pdf_invalid_structure',
        f'PDF structure could not be read; no supported recovery applies ({type(original_error).__name__}).') from original_error
