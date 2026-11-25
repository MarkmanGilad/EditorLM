"""EditorLM landing page and authenticated desktop downloads."""
import html
from pathlib import Path

from fastapi import Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from brand import logo
from legal_documents import credit_document_ready

DOWNLOAD_PLATFORMS = frozenset(("windows", "macos"))


def register_landing_routes(app, account_origin, *, credit_legal=None, downloads=None):
    folder = Path(__file__).with_name("landing")
    content = (folder / "index.html").read_text(encoding="utf-8").replace("{{logo}}", logo("/"))

    # Credit deployments show their configured, approved consent documents.
    # Missing configuration must not silently advertise historical token terms.
    if credit_legal is not None:
        for kind, label in (("terms", "Trial terms"), ("privacy", "Privacy")):
            old = f'<a href="/legal/trial-{kind}-2026-10-03-v1">{label}</a>'
            document = credit_legal.get(kind) if isinstance(credit_legal, dict) else None
            link = (f'<a href="{html.escape(document["url"], quote=True)}">{label}</a>'
                    if credit_document_ready(document) else "")
            content = content.replace(old, link)

    download_origin = account_origin if downloads else "https://test-account.editorlm.com"
    content = content.replace("{{desktop_download_url}}", html.escape(download_origin + "/download", quote=True))

    # The public site can use a separate domain; authentication stays on its canonical origin.
    for route in ("/sign-in", "/account", "/cloud"):
        content = content.replace(f'href="{route}"', f'href="{html.escape(account_origin + route, quote=True)}"')

    @app.get("/", include_in_schema=False)
    def landing(request: Request):
        if request.url.hostname == "app.editorlm.com":
            return RedirectResponse("https://editorlm.com/", 308)
        return HTMLResponse(content)

    @app.get("/download", include_in_schema=False)
    def download(request: Request, platform: str | None = None):
        if downloads:
            return downloads.download(request, platform)
        if platform is not None and platform not in DOWNLOAD_PLATFORMS:
            return Response("Unsupported download platform", status_code=400)
        return RedirectResponse(account_origin + "/cloud", 303)

    if downloads:
        @app.get("/download/components", include_in_schema=False)
        def component_download(request: Request, platform: str):
            return downloads.download(request, platform, components=True)

    @app.get("/assets/landing.css", include_in_schema=False)
    def landing_stylesheet():
        return Response((folder / "landing.css").read_text(encoding="utf-8"), media_type="text/css")

    # Fixed allowlist: the product screenshot shows a synthetic demo project only.
    def image_route(name):
        def landing_image():
            return Response((folder / name).read_bytes(), media_type="image/webp",
                            headers={"Cache-Control": "public, max-age=86400"})
        return landing_image

    for image in ("app-screenshot.webp", "app-screenshot-small.webp"):
        app.get("/assets/" + image, include_in_schema=False)(image_route(image))
