"""Reject known historical or review-only documents for credit consent.

This validates local configuration, not publication or legal approval. Operators
must verify the reviewed content at the configured URLs before enabling trials.
"""
import re
from urllib.parse import unquote, urlsplit


_HISTORICAL = ("trial-terms-2026-10-03-v1", "trial-privacy-2026-10-03-v1")
_REVIEW_ONLY = re.compile(r"(?:^|[-_/.])(?:draft[0-9]*|candidate)(?:$|[-_/.])", re.I)


def credit_document_ready(document):
    if not isinstance(document, dict) or document.get("balance_unit") != "microcredits":
        return False
    version, url = document.get("version"), document.get("url")
    if not isinstance(version, str) or not 1 <= len(version) <= 120 or not isinstance(url, str):
        return False
    try:
        parsed = urlsplit(url)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
                or parsed.port not in {None, 443} or parsed.fragment or not parsed.path.startswith("/")):
            return False
        references = (unquote(parsed.path).casefold(), unquote(parsed.query).casefold())
    except ValueError:
        return False
    values = (version.strip().casefold(), *references)
    return not any(any(old in value for old in _HISTORICAL) or _REVIEW_ONLY.search(value)
                   for value in values)


def desktop_document_ready(document, kind):
    return (kind in {'terms', 'privacy'} and credit_document_ready(document)
            and document['version'].startswith('desktop-trial-' + kind + '-'))


def public_document_ready(document, kind):
    if not (kind in {'terms', 'privacy'} and credit_document_ready(document)
            and document['version'].startswith('public-trial-' + kind + '-')):
        return False
    if '-sandbox-' in document['version'] or '-sandbox-' in document['url']:
        import os
        return os.environ.get('EDITORLM_PUBLIC_TRIAL_SANDBOX') == 'true'
    return True
