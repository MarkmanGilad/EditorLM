"""EditorLM landing page and authenticated desktop downloads."""
import html
import re
from pathlib import Path

from fastapi import Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from brand import logo
from legal_documents import credit_document_ready
from desktop_policy import public_desktop, unified_trial
from desktop_downloads import download_problem

DOWNLOAD_PLATFORMS = frozenset(("windows", "macos"))


def register_landing_routes(app, account_origin, *, credit_legal=None, downloads=None, cloud_available=None):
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
    if public_desktop():
        download_origin = account_origin
        content = content.replace('https://test-account.editorlm.com/cloud', html.escape(account_origin + '/cloud', quote=True))
        content = content.replace('Open New EditorLM', 'Open cloud workspace')
        content = content.replace('Open the new cloud workspace.', 'Cloud workspace access requires a separate invitation.')
        offer = ('One account, one free month and shared credits for desktop, cloud computing, embedding and OCR. No payment required.'
                 if unified_trial() else 'Verify your email to get 200 credits for one calendar month on desktop. No payment card required.')
        content = content.replace('Try EditorLM on your computer. Pilot access required.', offer)
        content = content.replace('<a class="btn btn-ghost" href="{{desktop_download_url}}">Download Desktop</a>',
            '<a class="btn btn-ghost" href="' + html.escape(account_origin + '/register', quote=True) + '">Start free desktop trial</a>'
            '<a href="{{desktop_download_url}}">Downloads for Windows and Mac (Apple Silicon)</a>')
    content = content.replace("{{desktop_download_url}}", html.escape(download_origin + "/download", quote=True))
    if unified_trial():
        content = re.sub(r'<a[^>]+href="https://app\.editorlm\.com/cloud"[^>]*>.*?</a>', '', content)
        content = content.replace('Start free desktop trial', 'Start free trial')

    # The public site can use a separate domain; authentication stays on its canonical origin.
    for route in ("/sign-in", "/account", "/cloud"):
        content = content.replace(f'href="{route}"', f'href="{html.escape(account_origin + route, quote=True)}"')

    @app.get("/", include_in_schema=False)
    def landing(request: Request):
        if request.url.hostname == "app.editorlm.com":
            return RedirectResponse("https://editorlm.com/", 308)
        visible = content
        if unified_trial():
            try: opened = cloud_available is not None and cloud_available() is True
            except Exception: opened = False
            if not opened:
                visible = re.sub(r'<a\b[^>]*href="' + re.escape(account_origin) + r'/cloud"[^>]*>.*?</a>', '', visible)
        return HTMLResponse(visible)

    @app.get("/download", include_in_schema=False)
    def download(request: Request, platform: str | None = None):
        if downloads:
            return downloads.download(request, platform)
        if platform is not None and platform not in DOWNLOAD_PLATFORMS:
            return download_problem("unsupported_platform", 400)
        if public_desktop():
            return download_problem("download_unavailable", 503, platform)
        return RedirectResponse(account_origin + "/cloud", 303)

    if downloads:
        @app.get("/download/school-mcp", include_in_schema=False)
        def school_download(request: Request):
            return downloads.download(request, None, school=True)

        @app.get("/download/school-mcp/access", include_in_schema=False)
        def school_access(request: Request):
            return downloads.download(request, None, school=True, school_mode="access")

        @app.get("/download/school-mcp/manifest", include_in_schema=False)
        def school_manifest(request: Request):
            return downloads.download(request, None, school=True, school_mode="manifest")

        @app.get("/download/school-mcp/bundle", include_in_schema=False)
        def school_bundle(request: Request):
            return downloads.download(request, None, school=True, school_mode="bundle")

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
