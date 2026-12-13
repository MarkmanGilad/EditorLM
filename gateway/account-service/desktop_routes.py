"""Narrow native callback; only the initiating desktop can redeem its proof."""
import html
import hashlib
import secrets
from urllib.parse import urlencode, quote

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from auth_provider import AuthFault
from account_gateway import AccountFault
from ocr_consent_routes import ocr_review_form
from browser_routes import SESSION_COOKIE, WEBSITE_COOKIE, form_fields
from browser_sessions import BrowserFault
from desktop_signin import DesktopFault
from trial_identity import TrialFault

CONNECT_COOKIE = "__Host-editorlm-connect"


def desktop_handoff_response(target):
    if target == "/auth/workspace/complete":
        return RedirectResponse(target, 303)
    # The one-use proof stays in the fragment, never in HTTP request/access logs.
    page = "/auth/connect/complete?client=editorlm" if target.startswith("editorlm://account/sign-in?") else "/auth/connect/complete"
    return RedirectResponse(page + "#" + quote(target, safe=""), 303)



class DesktopStart(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    callback_uri: str = Field(max_length=180)
    locale: str = Field(default="en", pattern=r"^(en|he)$")


class DesktopProof(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    code: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{43,128}$")


class WorkspaceStart(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    locale: str = Field(default="en", pattern=r"^(en|he)$")


class WorkspaceProof(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    state: str = Field(pattern=r"^[a-f0-9]{64}$")
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{43,128}$")


class DesktopRefresh(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    refresh_token: str = Field(min_length=1, max_length=4096)
    user_id: str = Field(pattern=r"^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")


def register_desktop_routes(app, desktop, origin, page, source, *, ocr_consent=None):
    @app.post("/api/workspace/start")
    def workspace_start(body: WorkspaceStart, request: Request):
        return {"url": desktop.start(body.state, body.challenge, "", body.locale, source(request), workspace=True)}

    @app.post("/api/workspace/poll")
    def workspace_poll(body: WorkspaceProof):
        session = desktop.poll_workspace(body.state, body.verifier)
        if session is None:
            return JSONResponse({"status": "pending"}, 202, headers={"Retry-After": "5"})
        return JSONResponse({"accessToken": session.access_token, "refreshToken": session.refresh_token,
            "expiresIn": session.expires_in, "userId": session.user_id, "refreshKind": "account-oauth"})

    @app.get("/auth/workspace/complete")
    def workspace_complete():
        return page("Return to EditorLM", "Account approval is complete. Return to the EditorLM browser tab and keep it open until it connects.")

    @app.exception_handler(DesktopFault)
    async def failure(request, error):
        if error.code == "desktop_trial_required":
            return RedirectResponse("/register/trial", 303)
        status = {"desktop_sign_in_invalid": 400, "desktop_sign_in_rate_limited": 429,
                  "desktop_sign_in_unavailable": 503}.get(error.code, 410)
        if request.url.path.startswith("/api/"):
            return JSONResponse({"error": error.code}, status)
        return page("Connect EditorLM again", "This connection expired or belongs to another browser. Choose Sign in in the EditorLM window you want to connect.", status=status)

    @app.get("/auth/connect/complete")
    def complete(client: str = ""):
        pilot = client == "editorlm"
        if pilot:
            message = "If your browser asks, choose Open. Wait for EditorLM to finish connecting before closing this tab."
            guidance = '<p lang="he" dir="rtl">אם הדפדפן מבקש אישור, בחר בפתיחה. סגור את הלשונית רק אחרי שהחיבור ל־EditorLM הושלם.</p>'
        else:
            message = "Close this tab — go to VS Code and continue there."
            guidance = ('<p lang="he" dir="rtl"><strong>סגור לשונית זו — עבור ל־VS Code והמשך שם.</strong></p>'
                        '<p>If asked, choose Open in your browser to return to the editor.</p>')
        return page("Continue in EditorLM" if pilot else "Continue in VS Code", message,
                    form=guidance + '<p><a id="open-vscode" hidden>Open the editor again</a></p>'
                         '<p id="handoff-error" role="alert" hidden>This connection is unavailable. Choose Sign in again in the editor.</p>'
                         '<script src="/assets/desktop-connect.js" defer></script>')

    # The separate POST form in web_app.py uses /assets/desktop-handoff.js.
    @app.get("/assets/desktop-connect.js")
    def handoff_script():
        return Response(r"""(() => {
  const retry = document.getElementById('open-vscode');
  const error = document.getElementById('handoff-error');
  let target;
  try {
    const fragment = location.hash.slice(1);
    const client = new URLSearchParams(location.search).get('client') === 'editorlm' ? '?client=editorlm' : '';
    history.replaceState(null, '', location.pathname + client);
    target = decodeURIComponent(fragment);
    if (!/^(?:vscode:\/\/editorlm\.editorlm\/auth-callback\?windowId=[1-9][0-9]{0,9}&|editorlm:\/\/account\/sign-in\?)state=[a-f0-9]{64}&code=[A-Za-z0-9_-]{43}$/.test(target)) throw Error();
    retry.href = target;
    retry.hidden = false;
    location.href = target;
  } catch { error.hidden = false; }
})();""", media_type="application/javascript")

    @app.post("/api/desktop/start")
    def start(body: DesktopStart, request: Request):
        return {"url": desktop.start(body.state, body.challenge, body.callback_uri, body.locale, source(request))}

    @app.get("/auth/connect")
    def bind(request: Request):
        query = request.query_params
        if set(query) != {"state", "code"} or any(len(query.getlist(k)) != 1 for k in query):
            raise DesktopFault()
        cookie = desktop.bind(query["state"], query["code"], request.cookies.get(CONNECT_COOKIE, ""))
        response = RedirectResponse("/auth/connect/view", 303)
        response.set_cookie(CONNECT_COOKIE, cookie, max_age=900, secure=True, httponly=True, samesite="lax", path="/")
        return response

    @app.get("/auth/connect/view")
    def view(request: Request):
        current = desktop.view(request.cookies.get(CONNECT_COOKIE, ""))
        try:
            context = desktop.sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        except BrowserFault as error:
            if error.code == "browser_sign_in_required":
                # Opening /sign-in creates a new cookie, invalidating any code
                # page the user already has open. Render that page again with
                # this window's explicit confirmation and unchanged limits.
                if current.get("desktop_app") and desktop.website.has_pending_code(request.cookies.get(WEBSITE_COOKIE, "")):
                    return RedirectResponse("/auth/website", 303)
                return RedirectResponse("/sign-in?" + urlencode({"locale": current["locale"]}), 303)
            raise DesktopFault("desktop_sign_in_unavailable") from None
        try:
            preview = desktop.website.trials.preview(context.access_token)
            if preview["state"] != "existing_account":
                return RedirectResponse("/register/trial", 303)
        except TrialFault as error:
            if error.code in {"trial_group_unavailable", "trial_invitation_unavailable", "trial_offer_unavailable"}:
                return RedirectResponse("/register/trial", 303)
            raise DesktopFault("desktop_sign_in_unavailable") from None
        he = current["locale"] == "he"
        label = ("סביבת דפדפן: " if he else "Browser workspace: ") if current.get("workspace") else (
            "חלון EditorLM: " if he else "EditorLM window: ")
        form = '<p><bdi>' + html.escape(context.email) + '</bdi></p><p>' + label + html.escape(current["window"]) + '</p>'
        connect_label = "חיבור החשבון לאפליקציה" if he else "Connect this account to the app"
        button_class = ""
        if current.get("desktop_app") and ocr_consent:
            try:
                policy = ocr_consent.call(context.access_token)
            except AccountFault:
                policy = None
            if policy is None or not policy["accepted"]:
                if policy:
                    proof = hashlib.sha256(request.cookies[CONNECT_COOKIE].encode()).hexdigest()
                    form += ocr_review_form(ocr_consent, policy, context.csrf, he, connection=proof)
                else:
                    form += '<p role="status">' + ("אישור עיבוד OCR אינו זמין כרגע. אפשר להפעיל אותו בהמשך בחשבון שלי."
                        if he else "OCR approval is temporarily unavailable. You can enable it later in My Account.") + '</p>'
                connect_label = "המשך ללא הפעלת OCR" if he else "Continue without enabling OCR"
                button_class = ' class="secondary"' if policy else ""
        form += '<form method="post" action="/auth/connect/confirm"><input type="hidden" name="csrf" value="' + html.escape(context.csrf, quote=True) + '"><button' + button_class + '>' + connect_label + '</button></form>'
        form += '<p><a href="/sign-in?' + urlencode({"locale": current["locale"]}) + '">' + (
            "כניסה בחשבון אחר" if he else "Sign in with another account") + '</a></p>'
        return page("חיבור EditorLM" if he else "Connect EditorLM", "אשר שזה החשבון שברצונך לחבר לאפליקציה." if he else
                    "Confirm that this is the account you want to connect to the app.", locale=current["locale"], form=form)

    @app.post("/auth/connect/confirm")
    async def confirm(request: Request):
        review = {"consent", "connect", "action_id", "revision", "terms", "privacy"}
        values = await form_fields(request, origin, {"csrf"}, optional=review)
        cookie = request.cookies.get(CONNECT_COOKIE, "")
        session_cookie = request.cookies.get(SESSION_COOKIE, "")
        if review.intersection(values):
            current = await run_in_threadpool(desktop.view, cookie)
            context = await run_in_threadpool(desktop.sessions.read, session_cookie)
            if (not review.issubset(values) or values["consent"] != "yes" or not current.get("desktop_app")
                    or not ocr_consent or not desktop.sessions.csrf_matches(context, values["csrf"])
                    or not secrets.compare_digest(hashlib.sha256(cookie.encode()).hexdigest().encode("ascii"), values["connect"].encode())):
                raise BrowserFault("request_not_allowed")
            preview = await run_in_threadpool(desktop.website.trials.preview, context.access_token)
            if preview["state"] != "existing_account":
                raise DesktopFault("desktop_trial_required")
            he = current["locale"] == "he"
            try:
                policy = await run_in_threadpool(ocr_consent.call, context.access_token)
                if not ocr_consent.matches_review(policy, values):
                    return RedirectResponse("/auth/connect/view", 303)
                if not policy["accepted"]:
                    result = await run_in_threadpool(ocr_consent.call, context.access_token, values)
                    if not result["accepted"]:
                        raise AccountFault("ocr_consent_unavailable")
            except ValueError:
                raise BrowserFault("request_not_allowed") from None
            except AccountFault:
                return page("חיבור EditorLM" if he else "Connect EditorLM",
                            "לא הצלחנו לוודא שהאישור נשמר. אפשר לבדוק שוב." if he else "We could not confirm that your approval was saved.",
                            locale=current["locale"], status=503, form='<a class="button" href="/auth/connect/view">' +
                            ("בדיקה חוזרת" if he else "Check again") + '</a>')
        url = await run_in_threadpool(desktop.confirm, cookie, session_cookie, values["csrf"])
        response = desktop_handoff_response(url)
        response.delete_cookie(CONNECT_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
        return response

    @app.post("/api/desktop/redeem")
    def redeem(body: DesktopProof):
        session = desktop.redeem(body.state, body.code, body.verifier)
        return {"accessToken": session.access_token, "refreshToken": session.refresh_token,
                "expiresIn": session.expires_in, "userId": session.user_id, "refreshKind": "account-oauth"}

    @app.post("/api/desktop/refresh")
    def refresh(body: DesktopRefresh):
        try:
            session = desktop.refresh(body.refresh_token, body.user_id)
        except AuthFault as error:
            if error.code == "authentication_session_rejected":
                return JSONResponse({"error_code": "session_expired"}, 401)
            return JSONResponse({"error_code": "account_service_unavailable"}, 503)
        return {"access_token": session.access_token, "refresh_token": session.refresh_token, "expires_in": session.expires_in}
