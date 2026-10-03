"""Public English landing page and the stable download link; no account or source access."""
import os
import html
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from brand import logo

DEFAULT_DOWNLOAD_URL = "https://github.com/MarkmanGilad/EditorLM-Downloads/releases"


def download_url(environ=os.environ) -> str:
    value = environ.get("EDITORLM_DOWNLOAD_URL", "").strip() or DEFAULT_DOWNLOAD_URL
    parts = urlsplit(value)
    if parts.scheme != "https" or not parts.netloc or parts.username or parts.password:
        raise RuntimeError("EDITORLM_DOWNLOAD_URL must be an https URL")
    return value


def register_landing_routes(app, account_origin, environ=os.environ):
    folder = Path(__file__).with_name("landing")
    target = download_url(environ)
    content = (folder / "index.html").read_text(encoding="utf-8").replace("{{logo}}", logo("/"))

    # The public site can use a separate domain; authentication stays on its canonical origin.
    for route in ("/sign-in", "/account"):
        content = content.replace(f'href="{route}"', f'href="{html.escape(account_origin + route, quote=True)}"')

    @app.get("/", include_in_schema=False)
    def landing(request: Request):
        if request.url.hostname == "app.editorlm.com":
            return RedirectResponse("https://editorlm.com/", 308)
        return HTMLResponse(content)

    @app.get("/download", include_in_schema=False)
    def download():
        return RedirectResponse(target, 302)

    @app.get("/assets/landing.css", include_in_schema=False)
    def landing_stylesheet():
        return Response((folder / "landing.css").read_text(encoding="utf-8"), media_type="text/css")
