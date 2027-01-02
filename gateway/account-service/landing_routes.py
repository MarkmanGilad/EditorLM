"""Public landing page and compatibility redirects to the desktop download service."""
import html
from pathlib import Path

from fastapi import Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from brand import logo

DESKTOP_DOWNLOAD_URL = "https://account.editorlm.com/download"
DOWNLOAD_PLATFORMS = frozenset(("windows", "macos"))
PUBLIC_PLAN_PAGES = ("/pricing", "/terms", "/privacy")


def register_landing_routes(app, account_origin, page):
    folder = Path(__file__).with_name("landing")
    content = (folder / "index.html").read_text(encoding="utf-8").replace("{{logo}}", logo("/"))

    # The public site can use a separate domain; authentication stays on its canonical origin.
    for route in ("/sign-in?destination=account", "/account", "/cloud"):
        content = content.replace(f'href="{route}"', f'href="{html.escape(account_origin + route, quote=True)}"')

    @app.get("/", include_in_schema=False)
    def landing(request: Request):
        if request.url.hostname == "app.editorlm.com":
            return RedirectResponse("https://editorlm.com/", 308)
        return HTMLResponse(content)

    # The public plan preview is independent of account consent and checkout.
    def plan_page(path):
        document = (folder / (path[1:] + ".html")).read_text(encoding="utf-8").replace("{{logo}}", logo("/"))

        def show(request: Request):
            if request.url.hostname == "app.editorlm.com":
                return RedirectResponse("https://editorlm.com" + path, 308)
            return HTMLResponse(document)

        return show

    for path in PUBLIC_PLAN_PAGES:
        app.get(path, name="desktop_" + path[1:], include_in_schema=False)(plan_page(path))

    @app.get("/download", include_in_schema=False)
    def download(request: Request):
        platforms = request.query_params.getlist("platform")
        if not platforms:
            return RedirectResponse(DESKTOP_DOWNLOAD_URL, 303)
        if len(platforms) != 1 or platforms[0] not in DOWNLOAD_PLATFORMS:
            return page("Choose your installer", "This link does not specify a supported platform. Select Windows or Mac on the downloads page.",
                        form=f'<a class="button" href="{DESKTOP_DOWNLOAD_URL}">View available installers</a>', status=400)
        return RedirectResponse(f"{DESKTOP_DOWNLOAD_URL}?platform={platforms[0]}", 303)

    @app.get("/assets/landing.css", include_in_schema=False)
    def landing_stylesheet():
        return Response((folder / "landing.css").read_text(encoding="utf-8"), media_type="text/css")

    @app.get("/assets/landing-language.js", include_in_schema=False)
    def landing_language():
        return Response((folder / "landing-language.js").read_bytes(), media_type="application/javascript")

    # Fixed allowlist: the product screenshot shows a synthetic demo project only.
    def image_route(name):
        def landing_image():
            return Response((folder / name).read_bytes(), media_type="image/webp",
                            headers={"Cache-Control": "public, max-age=86400"})
        return landing_image

    for image in ("app-screenshot.webp", "app-screenshot-small.webp"):
        app.get("/assets/" + image, include_in_schema=False)(image_route(image))
