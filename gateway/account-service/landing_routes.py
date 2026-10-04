"""Public English landing page and the stable download link; no account or source access."""
import os
import html
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import BackgroundTasks, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from brand import logo
from support_store import installer_version

DEFAULT_DOWNLOAD_URLS = {
    "windows": "https://github.com/MarkmanGilad/EditorLM-Downloads/releases/download/v2.6.37/EditorLM-Setup-2.6.37.exe",
    "macos": "https://github.com/MarkmanGilad/EditorLM-Downloads/releases/download/native-macos-2.6.39/EditorLM-Setup-2.6.39.pkg",
}


def download_url(platform, environ=os.environ) -> str:
    value = environ.get("EDITORLM_DOWNLOAD_" + platform.upper() + "_URL", "").strip() or DEFAULT_DOWNLOAD_URLS[platform]
    parts = urlsplit(value)
    suffixes = (".exe",) if platform == "windows" else (".zip", ".pkg", ".dmg")
    if parts.scheme != "https" or not parts.netloc or parts.username or parts.password or not parts.path.lower().endswith(suffixes):
        raise RuntimeError("Download URL must be an https installer-file URL for " + platform)
    return value


def register_landing_routes(app, account_origin, environ=os.environ, *, downloads=None):
    folder = Path(__file__).with_name("landing")
    targets = {platform: download_url(platform, environ) for platform in DEFAULT_DOWNLOAD_URLS}
    content = (folder / "index.html").read_text(encoding="utf-8").replace("{{logo}}", logo("/"))

    # The public site can use a separate domain; authentication stays on its canonical origin.
    for route in ("/sign-in", "/account", "/support/report"):
        content = content.replace(f'href="{route}"', f'href="{html.escape(account_origin + route, quote=True)}"')

    @app.get("/", include_in_schema=False)
    def landing(request: Request):
        if request.url.hostname == "app.editorlm.com":
            return RedirectResponse("https://editorlm.com/", 308)
        return HTMLResponse(content)

    versions = {platform: installer_version(url) for platform, url in targets.items()}

    def count(platform):
        # Aggregate daily request counter only; a failure never affects the download.
        try:
            downloads.record(platform, versions[platform])
        except Exception:
            pass

    @app.get("/download", include_in_schema=False)
    def download(background: BackgroundTasks, platform: str = "windows"):
        if platform not in targets:
            return Response("Unsupported download platform", status_code=400)
        if downloads is not None:
            background.add_task(count, platform)
        return RedirectResponse(targets[platform], 302)

    @app.get("/assets/landing.css", include_in_schema=False)
    def landing_stylesheet():
        return Response((folder / "landing.css").read_text(encoding="utf-8"), media_type="text/css")
