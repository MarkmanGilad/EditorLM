"""Issue short-lived links to approved native installers."""
import base64
import school_package
import html
import json
import logging
import os
import re
import time
from pathlib import Path

from fastapi import Request
from fastapi.responses import Response, JSONResponse, RedirectResponse
from account_gateway import AccountFault
from auth_provider import AuthFault
from browser_routes import SESSION_COOKIE, bearer
from browser_sessions import BrowserFault
from desktop_lease import desktop_access_until, pilot_user
from desktop_policy import public_desktop
from secret_records import record_id
from site_layout import page
from datetime import datetime, timezone

PLATFORMS = {"windows": ".exe", "macos": ".pkg"}
CATALOG_ERRORS = (OSError, ValueError, KeyError, TypeError, AttributeError)
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
audit = logging.getLogger("editorlm.desktop.download")


DOWNLOAD_RETURN_COOKIE = "__Host-editorlm-download"


def download_page(title, message, form, status=200):
    response = page(title, message, form=form, status=status)
    response.headers.update(HEADERS)
    return response


def download_problem(code, status, platform=None):
    retry = "/download?platform=" + platform if platform in PLATFORMS else "/download"
    if code == "entitlement_required":
        title, message = "Check your desktop access", "Open your account to see your current plan and available access options."
        href, label = "/account", "View my account"
    elif code == "download_rate_limited":
        title, message = "Please wait before downloading again", "Several downloads were requested recently. Try again in 10 minutes."
        href, label = retry, "Try download again"
    elif code in {"invalid_download_request", "unsupported_platform", "installer_not_released"}:
        title, message = "Choose an available installer", "This download link is unavailable. Open the downloads page to see the installers available for your computer."
        href, label = "/download", "View available installers"
    else:
        title, message = "Download temporarily unavailable", "Please try again in a few minutes."
        href, label = retry, "Try download again"
    return download_page(title, message, f'<a class="button" href="{href}">{label}</a>', status)


def continue_download_at(path, platform):
    response = RedirectResponse(path, 303, headers=HEADERS)
    response.set_cookie(DOWNLOAD_RETURN_COOKIE, platform or "choose", max_age=900,
                        secure=True, httponly=True, samesite="lax", path="/")
    return response


def download_return(request):
    value = request.cookies.get(DOWNLOAD_RETURN_COOKIE)
    if value == "choose":
        return "/download"
    if value in PLATFORMS:
        return "/download?platform=" + value
    return None


def preferred_platform(request):
    """Order buttons only. The download request still checks access and the release."""
    agent = request.headers.get("user-agent", "").lower()
    if any(marker in agent for marker in ("mobile", "iphone", "ipad", "ipod", "android")):
        return None
    if "windows" in agent and "macintosh" not in agent:
        return "windows"
    if "macintosh" in agent and "windows" not in agent:
        return "macos"
    return None


def windows_notice(row):
    if not row or row.get("signatureStatus") != "unsigned":
        return ""
    return ("<p>This Windows installer is not publisher-signed. Windows may warn or block installation. "
            "Download only from the official website.</p>")


def trial_download_action(request, download, he):
    # Honor a prior choice. Only suggest a default if the visitor started
    # at registration and the app for this platform is actually available.
    platform = request.cookies.get(DOWNLOAD_RETURN_COOKIE) if download else preferred_platform(request)
    row = None
    if platform in PLATFORMS:
        try:
            row = available_installers().get(platform)
        except CATALOG_ERRORS:
            # A catalog problem must not hide a successfully activated account.
            audit.warning("Could not read desktop catalog for trial confirmation")
    label = "הורדת EditorLM" if he else "Download EditorLM"
    if platform not in PLATFORMS:
        return '<p><a class="button" href="/download">' + label + '</a></p>'
    name = "Mac (Apple Silicon)" if platform == "macos" else "Windows"
    if not row:
        # Even an explicit choice can become unavailable during verification.
        message = (f"המתקין ל־{name} אינו זמין כרגע. אפשר לנסות שוב מאוחר יותר." if he else
                   f"The installer for {name} is temporarily unavailable. Please try again later.")
        label = "הצגת המתקינים הזמינים" if he else "View available installers"
        return f'<p>{message}</p><p><a class="button" href="/download">{label}</a></p>'
    label += (" ל־" if he else " for ") + name
    other = "הורדה למחשב אחר" if he else "Download for another computer"
    notice = windows_notice(row) if platform == "windows" else ""
    return (notice + '<p><a class="button" href="/download?platform=' + platform + '">' + label + '</a></p>'
            '<p><a href="/download">' + other + '</a></p>')


def available_installers():
    """Users see only independently verified rows. Operators check the entire catalog."""
    return released_catalog(available_only=True)


def _installer_offer(platform, row):
    version = row["version"]
    if (not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
            or row["file"] != f"EditorLM-Setup-{version}{PLATFORMS[platform]}"
            or type(row["bytes"]) is not int or not 0 < row["bytes"] <= 4 * 1024**3
            or not re.fullmatch(r"[a-f0-9]{64}", row["sha256"])
            or platform == "macos" and row.get("notarized") is not True):
        raise ValueError("invalid release receipt")
    return {key: row[key] for key in ("version", "file", "bytes", "sha256")} | {
        "path": "/download?platform=" + platform,
        "signatureStatus": "verified" if row.get("signatureVerified") is True else "unsigned"}


def native_installers(catalog, user_id):
    """A short, operator-staged Windows test for one authenticated desktop user.

    Never select a build from request data. Both discovery and the download
    grant recheck the same base installer, audience and exact file approval.
    With no matching test, even a damaged preview leaves public offers alone.
    """
    from desktop_release_policy import unsigned_windows_approved as approved
    file = os.environ.get("EDITORLM_DESKTOP_RELEASE_CATALOG")
    if not file or "windows" not in catalog or not user_id:
        return catalog
    try:
        selection = Path(file).with_name("desktop-windows-preview.json")
        if not selection.is_file() or selection.is_symlink():
            return catalog
        with selection.open("rb") as stream:
            raw = stream.read(4097)
        if len(raw) > 4096:
            return catalog
        trial = json.loads(raw)
        active = catalog["windows"]
        if (not isinstance(trial, dict) or set(trial) != {"userSha256", "baseSha256", "start", "windows"}
                or trial["userSha256"] != record_id("desktop-windows-preview:" + user_id)
                or trial["baseSha256"] != active["sha256"] or type(trial["start"]) is not int
                or not 0 <= time.time() - trial["start"] < 6 * 3600):
            return catalog
        row = trial["windows"]
        if not isinstance(row, dict) or set(row) != {"version", "file", "bytes", "sha256"}:
            return catalog
        candidate = dict(row, signatureVerified=False, signatureStatus="unsigned")
        offer = _installer_offer("windows", candidate)
        approval = selection.with_name("desktop-windows-preview-approval.json")
        if (tuple(map(int, offer["version"].split("."))) <= tuple(map(int, active["version"].split(".")))
                or offer["sha256"] == active["sha256"] or approval.is_symlink()
                or not approved("windows", candidate, approval)):
            return catalog
        return {**catalog, "windows": offer}
    except CATALOG_ERRORS + (OverflowError, RecursionError):
        return catalog


def released_catalog(*, available_only=False):
    file = os.environ.get("EDITORLM_DESKTOP_RELEASE_CATALOG")
    if not file:
        return {}
    raw = Path(file).read_bytes()
    if len(raw) > 16384:
        raise ValueError("invalid release catalog")
    rows = json.loads(raw)
    if not isinstance(rows, dict) or set(rows) - PLATFORMS.keys():
        raise ValueError("invalid release catalog")
    result = {}
    for platform, row in rows.items():
        if row.get("state") != "released":
            continue
        if public_desktop() and platform == "macos" and (
                row.get("signatureVerified") is not True or row.get("notarized") is not True):
            continue
        offer = _installer_offer(platform, row)
        if row.get("signatureVerified") is not True:
            try:
                approved = unsigned_windows_approved(platform, row)
            except CATALOG_ERRORS:
                if not available_only or platform != "windows":
                    raise
                approved = False
            if not approved:
                if available_only and platform == "windows":
                    # Never offer or link to this EXE. A lapsed or unreadable
                    # approval must not disable the separately signed Mac build.
                    continue
                raise ValueError("invalid release receipt")
        result[platform] = offer
    return result


def unsigned_windows_approved(platform, row):
    from desktop_release_policy import unsigned_windows_approved as approved
    return approved(platform, row, os.environ.get("EDITORLM_DESKTOP_UNSIGNED_WINDOWS_APPROVAL"))


def component_catalog(identity=None):
    # The regular feed is independent. The teacher build has its own private
    # catalog and must never displace a newer general update.
    result = _components(os.environ.get("EDITORLM_DESKTOP_COMPONENT_CATALOG"))
    if school_package.allowed(identity):
        try:
            row = _components(os.environ.get("EDITORLM_SCHOOL_WINDOWS_COMPONENT_CATALOG")).get("windows")
            current = result.get("windows", {}).get("version", "0.0.0")
            if row and tuple(map(int, row["version"].split("."))) > tuple(map(int, current.split("."))):
                result["windows"] = row
        except CATALOG_ERRORS:
            pass
    return result


def _components(file):
    if not file:
        return {}
    raw = Path(file).read_bytes()
    if len(raw) > 32768:
        raise ValueError("invalid component catalog")
    result = {}
    for platform, row in json.loads(raw).items():
        if platform not in PLATFORMS or row.get("state") != "released":
            continue
        if public_desktop() and platform == "macos":
            continue
        envelope = row["envelope"]
        manifest = json.loads(base64.urlsafe_b64decode(envelope["payload"] + "==="))
        if (manifest["platform"] != platform or manifest["kind"] != "editorlm.desktop-components.v1"
                or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", manifest["version"])
                or not re.fullmatch(r"[0-9a-f]{64}",manifest["sha256"])):
            raise ValueError("invalid component identity")
        result[platform] = {"version":manifest["version"],"file":f'EditorLM-Components-{manifest["version"]}.json.gz',"envelope":envelope}
    return result


def installer_store(account):
    # Account-site packaging includes these two unchanged controller modules.
    # An unpackaged repository checkout uses the same canonical source.
    try:
        from blob_delegation import DelegatedBlobStorage
    except ModuleNotFoundError as error:
        if error.name != "blob_delegation":
            raise
        import sys
        folder = Path(__file__).resolve().parents[2] / "infrastructure/azure"
        if not (folder / "blob_delegation.py").is_file():
            raise
        sys.path.insert(0, str(folder))
        from blob_delegation import DelegatedBlobStorage
    return DelegatedBlobStorage(account)


class DesktopDownloads:
    def __init__(self, sessions, provider, gateway, records, storage, catalog=available_installers):
        self.sessions, self.provider, self.gateway, self.records = sessions, provider, gateway, records
        self.storage, self.catalog = storage, catalog

    def download(self, request, platform, *, components=False, school=False, school_mode="zip"):
        native = bool(request.headers.get("authorization"))
        def error(code, status):
            if native or components:
                return JSONResponse({"error": code}, status, headers=HEADERS)
            return download_problem(code, status, platform)
        if school and (request.query_params or components or platform is not None):
            return error("invalid_download_request", 400)
        if school and school_mode != "zip" and not native:
            return JSONResponse({"error": "authentication_required"}, 401, headers=HEADERS)
        if set(request.query_params) - {"platform"} or len(request.query_params.getlist("platform")) > 1:
            return error("invalid_download_request", 400)
        if platform is not None and platform not in PLATFORMS:
            return error("unsupported_platform", 400)
        try:
            if native:
                token = bearer(request)
            else:
                token = self.sessions.read(request.cookies.get(SESSION_COOKIE, "")).access_token
            identity = self.provider.verified_user(token)
            billing = self.gateway.billing(token) if pilot_user(identity) else None
            if not billing or not desktop_access_until(billing, datetime.now(timezone.utc)):
                if native:
                    return error("entitlement_required", 403)
                if (public_desktop() and not components and billing
                        and billing["overview"]["status"] == "invited" and not billing["plan_active"]):
                    return continue_download_at("/register/trial", platform)
                return error("entitlement_required", 403)
            if school:
                if not school_package.allowed(identity):
                    return error("entitlement_required", 403)
                if school_mode == "access":
                    return JSONResponse({"kind": "editorlm.school-access.v1", "version": school_package.VERSION,
                                         "allowed": True, "subject": identity["id"]}, headers=HEADERS)
                if school_mode not in ("manifest", "bundle"):
                    return error("desktop_required", 403)
                if school_mode == "manifest":
                    return JSONResponse({**school_package.manifest(), "classroom": school_package.classroom_app()},
                                        headers=HEADERS)
                with self.records.transaction() as tx:
                    if not tx.allow(record_id("school-mcp-download:" + identity["id"]), 8, 600):
                        return error("download_rate_limited", 429)
                return Response(school_package.bundle(), media_type="application/json", headers=HEADERS)
            catalog = component_catalog(identity) if components else self.catalog()
            if native and not components and platform == "windows":
                catalog = native_installers(catalog, identity["id"])
            if platform is None:
                preferred = preferred_platform(request)
                platforms = sorted(catalog, key=lambda name: name != preferred)
                links = "".join(f'<p><a class="button" href="/download?platform={name}">Download for {("Windows" if name == "windows" else "Mac (Apple Silicon)")}</a></p>' for name in platforms)
                details = "".join('<p>Windows ' + html.escape(row['version']) + ' · ' + f"{row['bytes']/1_000_000:,.1f} MB</p>"
                    + windows_notice(row) for name, row in catalog.items() if name == 'windows')
                mac = '<p>The Mac (Apple Silicon) installer is being prepared.</p>' if public_desktop() and 'macos' not in catalog else ''
                message = "Choose your installer, then open the downloaded file." if links else "The installers are being prepared. Please check back later."
                windows = '<p>The Windows installer is temporarily unavailable. Please try again later.</p>' if public_desktop() and 'windows' not in catalog and links else ''
                optional = ""
                if not components and school_package.allowed(identity):
                    optional = ('<h2>Private school tools</h2><p>This account can enable School MCP '
                                'inside EditorLM Desktop. Use only authorized test data.</p>')
                return download_page("Download EditorLM Desktop", message, windows + links + details + mac + optional)
            row = catalog.get(platform)
            if not row:
                return error("installer_not_released", 404)
            with self.records.transaction() as tx:
                if not tx.allow(record_id("desktop-download:" + identity["id"]), 8, 600):
                    return error("download_rate_limited", 429)
            issue = self.storage.components_sas if components else self.storage.installer_sas
            url = issue(row["version"], platform, row["file"])
            audit.info("account=%s version=%s platform=%s time=%d", identity["id"], row["version"], platform, int(time.time()))
            return RedirectResponse(url, 303, headers=HEADERS)
        except BrowserFault as exc:
            if exc.code in {"browser_sign_in_required", "browser_auth_required"}:
                return error("sign_in_required", 401) if native else continue_download_at("/sign-in", platform)
        except AuthFault as exc:
            if exc.code in {"authentication_rejected", "authentication_session_rejected"}:
                return error("sign_in_required", 401) if native else continue_download_at("/sign-in", platform)
        except (AccountFault, ValueError, OSError, KeyError):
            pass
        except Exception:
            # Storage faults may carry provider URLs. Never log request/response payloads here.
            pass
        return error("download_unavailable", 503)
