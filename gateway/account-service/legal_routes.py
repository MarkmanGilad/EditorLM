"""Public, versioned owner-approved documents; no account or source access."""
from pathlib import Path

from fastapi.responses import Response

LEGAL_FILES = {
    "desktop-trial-terms-2026-12-04-v1": ("desktop-trial-terms-2026-12-04-v1.html", "text/html"),
    "desktop-trial-privacy-2026-12-04-v1": ("desktop-trial-privacy-2026-12-04-v1.html", "text/html"),
    "cloud-trial-terms-2026-10-12-v1": ("cloud-trial-terms-2026-10-12-v1.html", "text/html"),
    "cloud-trial-privacy-2026-10-12-v1": ("cloud-trial-privacy-2026-10-12-v1.html", "text/html"),
    "trial-terms-2026-10-03-v1": ("trial-terms-2026-10-03-v1.html", "text/html"),
    "trial-privacy-2026-10-03-v1": ("trial-privacy-2026-10-03-v1.html", "text/html"),
    "legal-2026-10-03.css": ("legal-2026-10-03.css", "text/css"),
}

LEGAL_ROOT = Path(__file__).with_name("legal")
SANDBOX_LEGAL_FILES = {
    "public-trial-terms-sandbox-2026-11-27-v1": ("public-trial-terms-sandbox-2026-11-27-v1.html", "text/html"),
    "public-trial-privacy-sandbox-2026-11-27-v1": ("public-trial-privacy-sandbox-2026-11-27-v1.html", "text/html"),
}
# Populated only when owner-reviewed sales documents are added to this release.
# Each version records its kind and exact SHA-256. Trial documents are not sales
# terms and a configuration value cannot publish or approve a new document.
SALES_LEGAL_DOCUMENTS = {}


def register_legal_routes(app):
    @app.get("/legal/{document}", include_in_schema=False)
    def legal_document(document: str):
        entry = LEGAL_FILES.get(document)
        if entry is None:
            import os
            if (os.environ.get('EDITORLM_PUBLIC_TRIAL_SANDBOX') == 'true'
                    or os.environ.get('EDITORLM_ARCHIVE_SANDBOX_TRIAL_NOTICES') == 'true'):
                entry = SANDBOX_LEGAL_FILES.get(document)
        if entry is None:
            return Response(status_code=404)
        filename, media_type = entry
        content = (LEGAL_ROOT / filename).read_text(encoding="utf-8")
        return Response(content, media_type=media_type)
