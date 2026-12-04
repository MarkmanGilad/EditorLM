"""Issue short-lived links to approved native installers."""
import base64
import html
import json
import logging
import os
import re
import time
from pathlib import Path

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from account_gateway import AccountFault
from auth_provider import AuthFault
from browser_routes import SESSION_COOKIE, bearer
from browser_sessions import BrowserFault
from desktop_lease import desktop_access_until, pilot_user
from desktop_policy import public_desktop
from secret_records import record_id
from datetime import datetime, timezone

PLATFORMS = {"windows": ".exe", "macos": ".pkg"}
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
audit = logging.getLogger("editorlm.desktop.download")


DOWNLOAD_RETURN_COOKIE = "__Host-editorlm-download"


def sign_in_for_download(platform):
    response = RedirectResponse("/sign-in", 303, headers=HEADERS)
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


def released_catalog():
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
        version = row["version"]
        if (not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
                or row["file"] != f"EditorLM-Setup-{version}{PLATFORMS[platform]}"
                or type(row["bytes"]) is not int or not 0 < row["bytes"] <= 4 * 1024**3
                or not re.fullmatch(r"[a-f0-9]{64}", row["sha256"])
                or not (row.get("signatureVerified") is True or unsigned_windows_approved(platform, row))
                or platform == "macos" and row.get("notarized") is not True):
            raise ValueError("invalid release receipt")
        result[platform] = {key: row[key] for key in ("version", "file", "bytes", "sha256")}
        result[platform]["path"] = "/download?platform=" + platform
        result[platform]["signatureStatus"] = "verified" if row.get("signatureVerified") is True else "unsigned"
    return result


def unsigned_windows_approved(platform, row):
    from desktop_release_policy import unsigned_windows_approved as approved
    return approved(platform, row, os.environ.get("EDITORLM_DESKTOP_UNSIGNED_WINDOWS_APPROVAL"))


def component_catalog():
    file = os.environ.get("EDITORLM_DESKTOP_COMPONENT_CATALOG")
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
    def __init__(self, sessions, provider, gateway, records, storage, catalog=released_catalog):
        self.sessions, self.provider, self.gateway, self.records = sessions, provider, gateway, records
        self.storage, self.catalog = storage, catalog

    def download(self, request, platform, *, components=False):
        error = lambda code, status: JSONResponse({"error": code}, status, headers=HEADERS)
        if set(request.query_params) - {"platform"} or len(request.query_params.getlist("platform")) > 1:
            return error("invalid_download_request", 400)
        if platform is not None and platform not in PLATFORMS:
            return error("unsupported_platform", 400)
        native = bool(request.headers.get("authorization"))
        try:
            if native:
                token = bearer(request)
            else:
                token = self.sessions.read(request.cookies.get(SESSION_COOKIE, "")).access_token
            identity = self.provider.verified_user(token)
            if not pilot_user(identity) or not desktop_access_until(self.gateway.billing(token), datetime.now(timezone.utc)):
                if native:
                    return error("entitlement_required", 403)
                return HTMLResponse('<p>An active EditorLM desktop subscription is required.</p><a href="/account">Manage or renew subscription</a>', 403, headers=HEADERS)
            catalog = component_catalog() if components else self.catalog()
            if platform is None:
                agent = request.headers.get("user-agent", "").lower()
                preferred = "macos" if "macintosh" in agent else "windows" if "windows" in agent else None
                platforms = sorted(catalog, key=lambda name: name != preferred)
                links = "".join(f'<p><a href="/download?platform={name}">Download for {("Windows" if name == "windows" else "Mac (Apple Silicon)")}</a></p>' for name in platforms)
                details = "".join('<p>Windows ' + html.escape(row['version']) + ' · ' + str(row['bytes']) + ' bytes</p>'
                    + ('<p>This Windows installer is not publisher-signed. Windows may warn or block installation. Download only from the official website.</p>'
                       if row.get('signatureStatus') == 'unsigned' else '') for name, row in catalog.items() if name == 'windows')
                mac = '<section><h2>Mac (Apple Silicon)</h2><button disabled>Coming soon — after signing and installation testing</button></section>' if public_desktop() and 'macos' not in catalog else ''
                return HTMLResponse('<h1>EditorLM Desktop</h1>' + details + (links or '<p>An installer is being prepared.</p>') + mac, headers=HEADERS)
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
                return error("sign_in_required", 401) if native else sign_in_for_download(platform)
        except AuthFault as exc:
            if exc.code in {"authentication_rejected", "authentication_session_rejected"}:
                return error("sign_in_required", 401) if native else sign_in_for_download(platform)
        except (AccountFault, ValueError, OSError, KeyError):
            pass
        except Exception:
            # Storage faults may carry provider URLs. Never log request/response payloads here.
            pass
        return error("download_unavailable", 503)
