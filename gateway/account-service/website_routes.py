"""Standalone website sign-in and explicit, version-bound trial consent."""
from __future__ import annotations

import hashlib
import secrets
import html
import ipaddress
import logging
from datetime import datetime, timezone
from pathlib import Path

from fastapi import Request
from desktop_policy import public_desktop, unified_trial
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, Response

from browser_sessions import BrowserFault
from browser_routes import SESSION_COOKIE, WEBSITE_COOKIE, form_fields, set_session_cookie
from auth_provider import AuthFault
from account_gateway import AccountFault
from email_signin import SignInFault
from trial_identity import TrialFault
from desktop_routes import CONNECT_COOKIE, desktop_handoff_response
from desktop_signin import DesktopFault
from desktop_downloads import DOWNLOAD_RETURN_COOKIE, download_return, trial_download_action
from cloud_access import CLOUD_RETURN_COOKIE, cloud_return_response
from cloud_onboarding import approve, consent_fields, supports_starter
from credit_values import credit_units, format_credit_units


def source_address(request, trusted_proxies=(), *, mode="proxy-chain"):
    # Trust only explicitly configured peer networks. Walk from the immediate
    # proxy back to the first untrusted hop, never the caller's leftmost value.
    try:
        if mode == "render-edge":
            # Explicitly selected only for Render public web ingress. Render's
            # Cloudflare edge overwrites this header; XFF remains caller-tainted.
            # Same-workspace private-network services are inside this trust
            # boundary. Never enable for a directly public origin or untrusted
            # private-network workloads. Missing/ambiguous values fail closed.
            values = request.headers.getlist("cf-connecting-ip")
            if trusted_proxies or len(values) != 1 or not 1 <= len(values[0]) <= 45 or "%" in values[0]:
                raise ValueError()
            address = ipaddress.ip_address(values[0])
            if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
                address = address.ipv4_mapped
            if not address.is_global or address.is_multicast:
                raise ValueError()
            return str(address)
        if mode != "proxy-chain":
            raise ValueError()
        peer = ipaddress.ip_address(request.client.host)
        networks = tuple(ipaddress.ip_network(item, strict=True) for item in trusted_proxies)
        if not any(peer in network for network in networks):
            return str(peer)
        values = request.headers.getlist("x-forwarded-for")
        if len(values) != 1 or len(values[0]) > 1024:
            raise ValueError()
        chain = [ipaddress.ip_address(item.strip()) for item in values[0].split(",")]
        if not chain or len(chain) > 10:
            raise ValueError()
        for address in reversed(chain):
            peer = address
            if not any(peer in network for network in networks):
                break
        return str(peer)
    except (ValueError, AttributeError):
        raise SignInFault("sign_in_request_invalid") from None


def register_website_routes(app, website, origin, page, *, trusted_proxies=(), client_ip_mode="proxy-chain", desktop=None, cloud_enabled=False, cloud_configuration=None, gateway=None, ocr_consent=None):
    credit_mode = getattr(website.trials, "ledger_unit", "tokens") == "microcredits"
    desktop_registration = credit_mode and public_desktop()
    workspace_configuration = cloud_configuration
    if desktop_registration:
        # The cloud router remains available to existing cloud subscribers;
        # accepting a desktop trial never submits cloud provisioning consent.
        cloud_configuration = None
    def connection(request, locale="en"):
        cookie = request.cookies.get(CONNECT_COOKIE, "")
        if not cookie or desktop is None:
            return "", ""
        try:
            current = desktop.view(cookie)
        except DesktopFault:
            request.state.discard_connection = True
            return "", ""
        proof = hashlib.sha256(cookie.encode()).hexdigest()
        message = "חיבור חשבון זה ל־EditorLM בחלון VS Code מספר " if locale == "he" else "Connect this account to EditorLM in VS Code window "
        if current.get("workspace"):
            message = "חיבור חשבון זה לסביבת EditorLM בדפדפן: " if locale == "he" else "Connect this account to EditorLM in browser workspace "
        elif current.get("desktop_app"):
            message = "חיבור החשבון לחלון EditorLM Desktop מספר " if locale == "he" else "Connect this account to EditorLM Desktop window "
        return ('<p>' + message +
                html.escape(current["window"]) + '.</p><input type="hidden" name="connect" value="' + proof + '">'), proof

    def check_connection(request, fields):
        _, proof = connection(request)
        if proof and not secrets.compare_digest(fields.get("connect", ""), proof):
            raise DesktopFault("desktop_sign_in_invalid")
        return bool(proof)

    def clear_connection(response, request):
        if getattr(request.state, "discard_connection", False):
            response.delete_cookie(CONNECT_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
        return response

    def connected_response(request, session_cookie, csrf):
        try:
            if ocr_consent and desktop.view(request.cookies[CONNECT_COOKIE]).get("desktop_app"):
                context = website.sessions.read(session_cookie)
                try:
                    approved = ocr_consent.call(context.access_token)["accepted"]
                except AccountFault:
                    approved = False
                if not approved:
                    return RedirectResponse("/auth/connect/view", 303)
            target = desktop.confirm(request.cookies[CONNECT_COOKIE], session_cookie, csrf)
        except (DesktopFault, AuthFault, BrowserFault, TrialFault):
            target = "/register/trial"  # Keep successful browser sign-in or trial activation.
        request.state.discard_connection = True
        return clear_connection(desktop_handoff_response(target) if target.startswith(("vscode://", "editorlm://")) else RedirectResponse(target, 303), request)

    def hidden(csrf):
        return f'<input type="hidden" name="csrf" value="{html.escape(csrf, quote=True)}">'

    def website_error(code, locale="en", status=410, *, retry_after=None):
        he = locale == "he"
        reasons = {
            "sign_in_rate_limited": ("בוצעו יותר מדי בקשות. המתן דקה ונסה שוב.", "Too many requests. Wait a minute and try again."),
            "sign_in_human_required": ("בדיקת האדם לא הושלמה או פגה. התחל שוב.", "Human verification failed or expired. Start again."),
            "sign_in_unavailable": ("הכניסה לאתר אינה זמינה כרגע. נסה שוב מאוחר יותר.", "Website sign-in is temporarily unavailable. Try again later."),
        }
        reasons["sign_in_completion_failed"] = (
            "לא הצלחנו להשלים את הכניסה לאחר בדיקת הקוד. התחל כניסה מחדש כדי לקבל קוד חדש.",
            "We could not finish signing you in after checking the code. Start again to request a new code.")
        expired = (("ניסיון הכניסה פג או שמסך הכניסה הוחלף. התחל מחדש ובקש קוד חדש.",
                    "This sign-in attempt expired or the sign-in screen was replaced. Start again to request a new code.")
                   if website.code_entry else
                   ("הקישור פג או נפתח בדפדפן אחר. התחל כניסה מחדש בדפדפן זה.",
                    "This link expired or was opened in another browser. Start sign-in again in this browser."))
        message = reasons.get(code, expired)[0 if he else 1]
        wait = max(1, min(3600, int(retry_after or 60)))
        if code == "sign_in_rate_limited":
            message = "בקשת מייל נוספת עדיין אינה זמינה. אפשר לחזור למסך הכניסה ולהשתמש בקוד שכבר התקבל." if he else "Another sign-in email is not available yet. Return to sign-in to use a code you already received, or wait before requesting another email."
            template = "אפשר לבקש מייל נוסף בעוד {seconds} שניות." if he else "You can request another email in {seconds} seconds."
            form = '<p data-signin-countdown="' + str(wait) + '" data-countdown-template="' + html.escape(template, quote=True) + '">' + html.escape(template.replace("{seconds}", str(wait))) + '</p><p><a class="button" href="/auth/website">' + ("חזרה לכניסה" if he else "Return to sign-in") + '</a></p><p><a href="/sign-in">' + ("חשבון אחר" if he else "Use another account") + '</a></p><script src="/assets/email-code.js" defer></script>'
        else:
            form = '<p><a href="/sign-in">' + ("כניסה מחדש" if he else "Start again") + '</a></p>'
        response = page("כניסה לחשבון" if he else "Account sign-in", message, locale=locale, status=status, form=form)
        if status in {429, 503}:
            response.headers["Retry-After"] = str(wait)
        return response

    def code_page(request, current, title):
        he = current["locale"] == "he"
        notices = {
            "code_invalid": ("לא הצלחנו להיכנס. הקוד שגוי או שפג תוקפו, או שכתובת המייל אינה רשומה. בדוק את המייל האחרון. אפשר לבקש קוד חדש לכניסה או להרשמה.",
                             "We could not sign you in. The code is incorrect or expired, or this email address is not registered. Check the latest email. Request a new code to sign in or register."),
            "code_locked": ("יותר מדי קודים שגויים. התחל מחדש ובקש קוד חדש.",
                            "Too many incorrect codes. Start again to request a new code."),
            "resent": ("אם ניתן לשלוח לכתובת הזו, נשלח מייל חדש. השתמש רק במייל האחרון.",
                       "If an email can be sent to this address, a new one is on its way. Use only the latest email."),
            "rate_limited": ("יותר מדי ניסיונות כרגע. המתן כמה דקות ונסה שוב.",
                             "Too many attempts right now. Wait a few minutes and try again."),
            "code_uncertain": ("לא ניתן היה לאמת את הקוד כרגע. בקש מייל חדש והזן את הקוד החדש.",
                               "The code could not be checked right now. Send a new email and enter its new code."),
        }
        restart = ('<p><a href="/sign-in' + ('?locale=he' if he else '') + '">' +
                   ("התחלה מחדש" if he else "Start again") + '</a></p>')
        # A reload or an old notice in the URL cannot change what the server
        # will accept. A resend can reopen uncertain verification, never a lock.
        problem = current.get("code_problem")
        if problem == "code_locked":
            return page(title, notices[problem][0 if he else 1], locale=current["locale"], form=restart)
        notice = request.query_params.get("notice", "")
        if notice in ("code_locked", "code_uncertain"):
            notice = ""
        notice = problem or notice
        message = ("אם ניתן לשלוח לכתובת הזו, יישלח אליה מייל עם קוד בן 8 ספרות. "
                   "אפשר לקרוא אותו בכל מכשיר. הזן כאן את הקוד מהמייל האחרון."
                   if he else
                   "If an email can be sent to this address, you will receive an 8-digit code, displayed in two groups of four (1234-5678). "
                   "You can read it on any device. Enter the code from the latest email here.")
        feedback = ""
        if notice in notices:
            is_error = notice != "resent"
            feedback = ('<div class="signin-feedback' + (' signin-error' if is_error else '') + '" role="' +
                        ('alert' if is_error else 'status') + '" id="signin-feedback" tabindex="-1">' +
                        html.escape(notices[notice][0 if he else 1]) + '</div>')
        message = ("כניסה עם: " if he else "Signing in as: ") + current["email"] + ("" if problem else ". " + message)
        connect_form, connect_proof = connection(request, current["locale"])
        expired = ("הזמן להשלמת הכניסה הסתיים. אפשר להתחיל מחדש ולבקש קוד חדש." if he else
                   "This sign-in has expired. Start again to request a new code.")
        code_form = ('<form method="post" action="/auth/website/code">' + hidden(current["csrf"]) + connect_form +
                '<label>' + ("קוד מהמייל" if he else "Code from the email") +
                '<input name="code" inputmode="numeric" pattern="[0-9]{4}-?[0-9]{4}" minlength="8" maxlength="9" placeholder="1234-5678" '
                'id="email-code"' + (' aria-describedby="signin-feedback" aria-invalid="true"' if notice in notices and notice != "resent" else ' autofocus') +
                ' autocomplete="one-time-code" autocapitalize="off" spellcheck="false" dir="ltr" required></label>' +
                '<button type="submit">' + (("כניסה וחיבור EditorLM" if he else "Sign in and connect EditorLM") if connect_proof
                                            else ("כניסה" if he else "Sign in")) + '</button></form>')
        form = (f'<div id="signin-pending" data-flow-seconds="{current["flow_seconds"]}">' +
                '<p class="lead">' + html.escape(message) + '</p>' + feedback + ("" if problem else code_form) +
                '<form method="post" action="/auth/website/resend" data-email-request data-email-cooldown="' + str(current.get("resend_after", 0)) + '">' + hidden(current["csrf"]) +
                f'<div class="cf-turnstile" data-sitekey="{html.escape(website.site_key or "", quote=True)}" data-size="compact" data-action="editorlm_signin" data-language="{current["locale"]}"></div>' +
                '<button type="submit">' + ("שליחת מייל חדש" if he else "Send a new email") + '</button></form>' +
                '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script></div>' +
                '<p id="signin-expired" role="alert" hidden>' + expired + '</p>' + restart)
        form += '<script src="/assets/email-code.js" defer></script>'
        return clear_connection(page(title, "", locale=current["locale"], form=form), request)

    def signed_in_response(request, cookie, connect):
        response = RedirectResponse("/register/trial", 303)
        if connect:
            try:
                context = website.sessions.read(cookie)
                ready = website.trials.preview(context.access_token)["state"] == "existing_account"
            except (DesktopFault, AuthFault, BrowserFault, TrialFault):
                request.state.discard_connection = True
                ready = False  # Preserve successful browser sign-in.
            if ready:
                response = connected_response(request, cookie, context.csrf)
        destination = download_return(request)
        if destination and not connect:
            response = RedirectResponse(destination, 303, headers={"Cache-Control": "no-store"})
        if request.cookies.get(DOWNLOAD_RETURN_COOKIE):
            response.delete_cookie(DOWNLOAD_RETURN_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
        clear_connection(response, request)
        set_session_cookie(response, cookie)
        response.delete_cookie(WEBSITE_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
        return response

    @app.get("/assets/email-code.js")
    def email_code_script():
        return Response(Path(__file__).with_name("email-code.js").read_text(encoding="utf-8"),
                        media_type="application/javascript")

    @app.get("/sign-in")
    @app.get("/register")
    def start_page(request: Request):
        query = request.query_params
        if set(query) - {"locale", "group", "lang"} or ("locale" in query and "lang" in query) or any(len(query.getlist(k)) != 1 for k in query):
            raise SignInFault("sign_in_request_invalid")
        locale = query.get("locale", query.get("lang", "en"))
        try:
            cookie = website.open(locale, query.get("group"), registration=True)
        except SignInFault as error:
            return website_error(error.code, locale, 503)
        response = RedirectResponse("/auth/website", 303)
        response.set_cookie(WEBSITE_COOKIE, cookie, max_age=900, secure=True, httponly=True, samesite="lax", path="/")
        return response

    @app.get("/auth/website")
    def form_page(request: Request):
        try:
            current = website.view(request.cookies.get(WEBSITE_COOKIE, ""))
        except SignInFault as error:
            if error.code == "sign_in_expired":
                # A private Auth invitation can land here without a website
                # flow. Open the normal form; never accept invitation tokens
                # as a browser session or carry their URL fragment forward.
                response = RedirectResponse("/sign-in#", 303)
                response.delete_cookie(WEBSITE_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
                return response
            return website_error(error.code, status=503 if error.code == "sign_in_unavailable" else 410)
        he = current["locale"] == "he"
        registration = current.get("registration", False)
        title = "כניסה או הרשמה ל־EditorLM" if he else "Log in or sign up to EditorLM"
        if current["phase"] == "sent" and website.code_entry:
            return code_page(request, current, title)
        if current["phase"] in {"sending", "verifying"}:
            return page(title, "נשלח מייל חדש או שהקוד נבדק. רענן את הדף בעוד רגע והשתמש רק במייל האחרון."
                        if he else "A new email is being sent or your code is being checked. Reload this page in a moment and use only the latest email.",
                        locale=current["locale"], form='<p><a href="/auth/website">' + ("רענון" if he else "Reload") + '</a> · <a href="/sign-in">' + ("התחלה מחדש" if he else "Start again") + '</a></p>')
        if current["phase"] == "sent":
            return page(title, "אם ניתן לשלוח קישור לכתובת הזו, יישלח אליה דואר. פתח את הקישור באותו דפדפן."
                        if he else "If a sign-in link can be sent to this address, you will receive an email. Open it in this same browser.",
                        locale=current["locale"], form='<p><a href="/sign-in">' + ("התחלה מחדש" if he else "Start again") + '</a></p>')
        if current["phase"] == "confirm":
            connect_form, connect_proof = connection(request, current["locale"])
            return clear_connection(page(title, ("אישור כניסה לחשבון: " if he else "Confirm sign-in to: ") + current["email"],
                locale=current["locale"], form='<form method="post" action="/auth/website/finish">' + hidden(current["csrf"]) + connect_form +
                '<button type="submit">' + (("אישור כניסה וחיבור EditorLM" if he else "Confirm sign-in and connect EditorLM") if connect_proof else ("אישור כניסה" if he else "Confirm sign-in")) + '</button></form>'), request)
        if current["phase"] != "form":
            return website_error("sign_in_expired", current["locale"])
        privacy = website.privacy_document()
        privacy_footer = ('<footer id="signin-privacy-notice"><p><a href="' +
            html.escape(privacy["url"], quote=True) + '" target="_blank" rel="noopener noreferrer">' +
            ("מדיניות הפרטיות" if he else "Privacy Policy") + '</a></p></footer>')
        send_wait = current.get("send_after", 0)
        send_attributes = ' data-email-request data-email-cooldown="' + str(send_wait) + '" data-cooldown-email="' + html.escape(current.get("send_retry_email", ""), quote=True) + '"'
        form = ('<form method="post" action="/auth/website/send"' + send_attributes + '>' + hidden(current["csrf"]) +
            '<label>' + ("כתובת דואר" if he else "Email address") + '<input type="email" name="email" autocomplete="email" maxlength="254" required value="' + html.escape(current["email"], quote=True) + '"></label>' +
            '<details><summary>' + ("יש לך קוד קבוצה?" if he else "Have a group code?") + '</summary><label>' + ("קוד קבוצה (לא חובה)" if he else "Group code (optional)") + '<input name="group" maxlength="100" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="AB2JK9" dir="ltr"></label></details>' +
            f'<div class="cf-turnstile" data-sitekey="{html.escape(website.site_key, quote=True)}" data-size="compact" data-action="editorlm_signin" data-language="{current["locale"]}"></div>' +
            '<button type="submit">' + (("שליחת קוד כניסה" if he else "Send sign-in code") if website.code_entry else ("שליחת קישור כניסה" if he else "Email a sign-in link")) + '</button></form>' +
            '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>')

        form += privacy_footer + '<script src="/assets/email-code.js" defer></script>'
        if desktop_registration and download_return(request):
            return page("הורדת EditorLM" if he else "Download EditorLM",
                        ("הזינו דוא״ל כדי להמשיך להורדה. בהרשמה ראשונה נבקש גם אישור לתנאי הניסיון החינמי."
                         if he else "Enter your email to continue to the download. If this is your first visit, you’ll also be asked to accept the free trial terms."),
                        locale=current["locale"], form=form)
        return page(title, "הזן את כתובת הדואר שלך. נשלח אליה קוד כניסה. אין לך חשבון? לאחר אימות הדוא״ל ניצור עבורך חשבון ללא עלות."
                    if he else "Enter your email address. We will send you a sign-in code. New here? After verifying your email, we will create an account for you at no cost.", locale=current["locale"], form=form)

    @app.post("/auth/website/send")
    async def send(request: Request):
        fields = await form_fields(request, origin, {"csrf", "email", "group", "cf-turnstile-response"})
        try:
            await run_in_threadpool(website.start, request.cookies.get(WEBSITE_COOKIE, ""), fields["csrf"], fields["email"],
                                   fields["group"], fields["cf-turnstile-response"],
                                   source_address(request, trusted_proxies, mode=client_ip_mode))
        except SignInFault as error:
            return website_error(error.code, status=429 if error.code == "sign_in_rate_limited" else 503 if error.code == "sign_in_unavailable" else 400,
                                 retry_after=error.retry_after)
        response = RedirectResponse("/auth/website", 303)
        if website.code_entry:
            # The flow now lasts from the send; keep the browser cookie as long.
            response.set_cookie(WEBSITE_COOKIE, request.cookies.get(WEBSITE_COOKIE, ""), max_age=900,
                                secure=True, httponly=True, samesite="lax", path="/")
        return response

    @app.post("/auth/website/code")
    async def code(request: Request):
        if not website.code_entry:
            return website_error("sign_in_unavailable", status=404)
        fields = await form_fields(request, origin, {"csrf", "code"}, optional={"connect"})
        connect = check_connection(request, fields)
        try:
            cookie = await run_in_threadpool(website.verify_code, request.cookies.get(WEBSITE_COOKIE, ""), fields["csrf"],
                                             fields["code"].strip(), source_address(request, trusted_proxies, mode=client_ip_mode))
        except SignInFault as error:
            if error.code in {"sign_in_code_invalid", "sign_in_code_locked", "sign_in_rate_limited", "sign_in_code_uncertain"}:
                # Stay on the waiting page: the email link in this browser keeps working.
                return RedirectResponse("/auth/website?notice=" + error.code.removeprefix("sign_in_"), 303)
            if error.code == "sign_in_code_unavailable":
                return RedirectResponse("/auth/website", 303)  # Shows a link-completed flow, or why it ended.
            return website_error("sign_in_expired")
        except AuthFault as error:
            # Fixed diagnostic codes only: never record email, cookies, OTPs or tokens.
            reason = error.code if error.code in {"authentication_unavailable", "authentication_rejected", "authentication_response_invalid", "authentication_session_rejected", "authentication_rate_limited"} else "authentication_failed"
            logging.getLogger(__name__).warning("website_code_completion_failed:%s", reason)
            return website_error("sign_in_completion_failed", status=503)
        return signed_in_response(request, cookie, connect)

    @app.post("/auth/website/resend")
    async def resend(request: Request):
        if not website.code_entry:
            return website_error("sign_in_unavailable", status=404)
        fields = await form_fields(request, origin, {"csrf", "cf-turnstile-response"})
        try:
            await run_in_threadpool(website.resend, request.cookies.get(WEBSITE_COOKIE, ""), fields["csrf"],
                                   fields["cf-turnstile-response"], source_address(request, trusted_proxies, mode=client_ip_mode))
        except SignInFault as error:
            return website_error(error.code, status=429 if error.code == "sign_in_rate_limited" else 503 if error.code == "sign_in_unavailable" else 400,
                                 retry_after=error.retry_after)
        response = RedirectResponse("/auth/website?notice=resent", 303)
        response.set_cookie(WEBSITE_COOKIE, request.cookies.get(WEBSITE_COOKIE, ""), max_age=900,
                            secure=True, httponly=True, samesite="lax", path="/")
        return response

    @app.get("/auth/website-complete")
    def complete(request: Request):
        query = request.query_params
        try:
            if set(query) != {"state", "code"} or any(len(query.getlist(k)) != 1 for k in query):
                raise SignInFault()
            website.callback(request.cookies.get(WEBSITE_COOKIE, ""), query["state"], query["code"])
        except SignInFault as error:
            if error.code == "sign_in_busy":
                return RedirectResponse("/auth/website", 303)  # A new email is being sent; use it.
            return website_error(error.code)
        return RedirectResponse("/auth/website", 303)

    @app.post("/auth/website/finish")
    async def finish(request: Request):
        fields = await form_fields(request, origin, {"csrf"}, optional={"connect"})
        connect = check_connection(request, fields)
        try:
            cookie = await run_in_threadpool(website.finish, request.cookies.get(WEBSITE_COOKIE, ""), fields["csrf"])
        except (SignInFault, AuthFault):
            return website_error("sign_in_expired")
        return signed_in_response(request, cookie, connect)

    def group_rate_problem(context, error, form=""):
        he = context.locale == "he"
        wait = max(1, int(getattr(error, "retry_after", 900)))
        minutes = (wait + 59) // 60
        network = getattr(error, "rate_scope", "") == "network"
        message = (f"Too many incorrect group codes. Try again in {minutes} minutes." +
                   (" This limit applies to your shared network address." if network else ""))
        if he:
            message = f"בוצעו יותר מדי ניסיונות עם קוד קבוצה שגוי. אפשר לנסות שוב בעוד {minutes} דקות."
            if network:
                message += " המגבלה חלה על כתובת הרשת המשותפת שלך."
        if getattr(error, "rate_scope", "") == "emergency":
            message = (f"Group-code checks are temporarily paused due to unusual activity. Try again in {minutes} minutes."
                       if not he else f"בדיקת קודי הקבוצה הושהתה זמנית עקב פעילות חריגה. אפשר לנסות שוב בעוד {minutes} דקות.")
        response = page("בדיקת קודי קבוצה הושהתה" if he else "Group code checks paused", message,
                        locale=context.locale, form=form, status=429)
        response.headers["Retry-After"] = str(wait)
        return response

    def trial_problem(request, error, context=None):
        context = context or website.sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        he = context.locale == "he"
        offers = {"trial_group_unavailable", "trial_invitation_unavailable", "trial_offer_unavailable", "plan_revision_conflict", "plan_unavailable", "trial_transfer_conflict"}
        choice = error.code in offers
        message = (("ההזמנה או קוד הקבוצה אינם זמינים. אפשר לבחור במפורש בהרשמה הכללית." if he else
                    "This invitation or group is unavailable. You may explicitly choose general registration.") if choice else
                   ("לא ניתן לאשר את הפעלת הניסיון כרגע. החשבון מחובר. בדוק שוב מאוחר יותר." if he else
                    "The trial cannot be activated right now. You are signed in; a new trial has not been confirmed. Try again later."))
        form = '<p><a href="/register/trial">' + ("בדיקה מחדש" if he else "Check again") + '</a> · <a href="/account">' + (
            "פרטי החשבון" if he else "Account details") + '</a></p>'
        if getattr(error, "review_allowed", False):
            form += '<form method="post" action="/register/review">' + hidden(context.csrf) + '<button>' + (
                "בדיקת התנאים מחדש" if he else "Review current terms") + '</button></form>'
        if choice:
            form += '<form method="post" action="/register/general">' + hidden(context.csrf) + '<button>' + (
                "בחירה בהרשמה כללית" if he else "Choose general registration") + '</button></form>'
        if error.code == "trial_group_rate_limited":
            return group_rate_problem(context, error, form)
        if error.code == "trial_transfer_conflict":
            message = "תנאי הניסיון השתנו מאז שהוצגו. הבקשה הזו לא שינתה את התוכנית. בדוק ואשר מחדש את התנאים העדכניים." if he else "The trial terms changed after this page was shown. This request did not change the plan. Review and approve the current terms."
        consent_problem = credit_mode and error.code == "trial_terms_required"
        if consent_problem:
            message = "נדרשת הסכמה להצעה העדכנית. פתח את ההצעה ובדוק אותה לפני אישור." if he else "Consent to the current offer is required. Open and review the offer before confirming."
        return page("הפעלת ניסיון" if he else "Activate a trial", message, locale=context.locale, form=form, status=409 if choice or consent_problem else 503)

    def trial_view(request, context, result, *, plan_change=False):
        he = context.locale == "he"
        download = download_return(request) if desktop_registration and not plan_change else None
        if result["state"] == "existing_account":
            if request.cookies.get(CONNECT_COOKIE) and not getattr(request.state, "discard_connection", False):
                return RedirectResponse("/auth/connect/view", 303)
            return cloud_return_response(request, cloud_enabled=cloud_enabled and (not desktop_registration or bool(request.cookies.get(CLOUD_RETURN_COOKIE))))
        if result["state"] not in {"trial_available", "trial_transfer_available"}:
            transferred = result["state"] == "trial_transferred"
            success = result["state"] in {"trial_activated", "trial_transferred"}
            if success and not plan_change and cloud_enabled and not desktop_registration and not request.cookies.get(CONNECT_COOKIE):
                return cloud_return_response(request, cloud_enabled=cloud_enabled)
            message = (("הניסיון הופעל. החשבון כבר מחובר; אפשר להמשיך ל־EditorLM מכאן." if he else "Your trial is active. You are already signed in; continue to EditorLM below.") if success else
                       ("החשבון נוצר ללא ניסיון פעיל, משום שהניסיון כבר נוצל או אינו זמין לכתובת זו. אפשר לפנות לבקשת גישה." if he else
                        "Your account is ready without an active trial because a trial was already used or is unavailable for this address. Contact support to request access."))
            if transferred:
                message = "התוכנית שונתה. תקופת הניסיון והיתרה נשמרו; לא הוענקו טוקנים נוספים." if he else "Your plan changed. The trial period and balance are preserved; no additional tokens were granted."
                if credit_mode:
                    message = "התוכנית שונתה. תקופת הניסיון והיתרה נשמרו; לא הוענקו קרדיטים נוספים." if he else "Your plan changed. The trial period and balance are preserved; no additional credits were granted."
            detail = ''
            if success:
                if transferred:
                    detail = '<p>' + html.escape(result["plan_name"]) + '</p>'
                else:
                    amount = format_credit_units(credit_units(result["credit_units"])) if credit_mode else f'{result["tokens"]:,}'
                    unit = ("קרדיטים הוענקו." if he else "credits granted.") if credit_mode else ("טוקנים הוענקו." if he else "tokens granted.")
                    detail = '<p>' + html.escape(result["plan_name"]) + ' — ' + amount + ' ' + unit + '</p>'
                if result.get("ends_at"):
                    end = result["ends_at"]
                    if desktop_registration and not unified_trial():
                        try:
                            instant = datetime.fromisoformat(end.replace("Z", "+00:00"))
                            if instant.tzinfo is not None:
                                end = instant.astimezone(timezone.utc).strftime("%d %b %Y, %H:%M")
                        except ValueError:
                            pass
                    detail += '<p>' + ("סיום הניסיון (UTC): " if he else "Trial ends (UTC): ") + '<bdi>' + html.escape(end) + '</bdi></p>'
            if request.cookies.get(CONNECT_COOKIE) and not getattr(request.state, "discard_connection", False):
                detail += '<p><a class="button" href="/auth/connect/view">' + ("המשך לחיבור האפליקציה" if he else "Continue connecting the app") + '</a></p>'
            elif success and (download or desktop_registration and not unified_trial() and not plan_change):
                if not transferred:
                    message = "הניסיון פעיל. אחרי ההורדה יש לפתוח את המתקין במחשב." if he else "Your trial is active. After downloading, open the installer on your computer."
                detail += trial_download_action(request, download, he)
            elif unified_trial() and success:
                from cloud_availability import work_choices
                detail += work_choices(gateway, context, cloud_enabled=cloud_enabled, configuration=workspace_configuration)
            else:
                # Reuse the authenticated browser session. The cloud entry still
                # checks access; registration does not bypass the active-account requirement.
                target = "/download" if desktop_registration and success else "/cloud/workspaces" if cloud_enabled and not desktop_registration else "/account"
                detail += '<p><a class="button" href="' + target + '">' + ("היכנס ל־EditorLM" if he else "Enter EditorLM") + '</a></p>'
            return page("החשבון מוכן" if he else "Your account is ready", message, locale=context.locale,
                        form=detail + '<p><a href="/account">' + ("פרטי החשבון" if he else "Account details") + '</a></p>')
        transfer = result["state"] == "trial_transfer_available"
        form = ''
        if transfer:
            current = result["current"]
            form += '<p>' + ("התוכנית הנוכחית: " if he else "Current plan: ") + html.escape(current["name"]) + '</p>'
            form += '<p>' + ("חבילות נוכחיות: " if he else "Current packages: ") + html.escape(', '.join(current["capability_ids"])) + '</p>'
            form += '<p>' + ("תקופת הניסיון נשמרת (UTC): " if he else "The trial period is preserved (UTC): ") + '<bdi>' + html.escape(current["starts_at"]) + ' — ' + html.escape(current["ends_at"]) + '</bdi></p>'
            form += '<p>' + ("המעבר יחול מיד אחרי האישור וללא תשלום או חידוש בתשלום. היתרה הקיימת נשמרת לפי תוקפה, בכפוף לשימוש רגיל; לא ניתן מענק נוסף. חבילות התוכנית יוחלפו כמפורט להלן; מתנות חבילה נפרדות נשמרות." if he else
                "The change takes effect immediately after approval, with no payment or paid renewal. Existing credit keeps its expiry and remains subject to normal usage; no new grant is added. Plan packages will change as shown below; separate package gifts remain.") + '</p>'
        elif credit_mode and unified_trial():
            form += '<p>' + ('חשבון אחד וניסיון אחד לעבודה במחשב ובענן, עם התקופה והקרדיטים המוצגים להלן. הטמעה, OCR ומחשוב ענן צורכים אותה יתרה. אין תשלום או חידוש אוטומטי. חודש הניסיון אינו חודש של מכונה פועלת ברציפות. באפס יתרה העריכה המקומית נשארת זמינה עד סוף התקופה; עיבוד בתשלום ומחשוב ענן חדשים נעצרים. קבצים מקומיים נשמרים אצלך וקובצי ענן כפופים למדיניות השימור. אפשר לבקש הארכה או קרדיטים. מנויי הסוכנים אינם כלולים.' if he else
                'One account and one trial for desktop and cloud, with the duration and shared credits shown below. Embedding, OCR and cloud computing spend the same balance. No payment or automatic renewal. A trial month is not a continuously running machine month. With no credits, local editing remains available until expiry; new metered processing and cloud computing stop. Local files remain on your computer; cloud files follow the retention policy. You may request an extension or credits. Agent subscriptions are separate.') + '</p>'
        elif credit_mode and public_desktop():
            form += '<p>' + ('הניסיון מתחיל לאחר ההפעלה ומוגבל בתקופה ובקרדיטים המוצגים להלן. הטמעה ו־OCR צורכים אותה יתרה. אין תשלום או חידוש אוטומטי. כאשר המכסה נגמרת העורך נשאר פתוח עד סוף התקופה, ושירותים הדורשים מכסה נעצרים. בתום התקופה הגישה לעורך ננעלת לאחר שמירה; הקבצים נשארים במחשב שלך. אפשר לבקש מהמנהל הארכה או תוספת. מנויי Codex ו־Claude הם בחשבונך אצל הספק ואינם כלולים.' if he else
                'The trial starts after successful activation with the duration and credits shown below. Embedding and OCR share one balance. There is no payment or automatic renewal. When credits run out, the desktop editor stays open until the period ends; metered services stop. At expiry the editor saves and locks; your files remain on your computer. You can request an extension or more credits. Codex and Claude subscriptions use your own provider account and are not included.') + '</p>'
        elif credit_mode:
            form += '<p>' + ("הניסיון מתחיל לאחר האישור וההפעלה המוצלחת, בכמות הקרדיטים ולמשך הזמן המוצגים להלן. שעות מכונה והטמעה צורכות מאותה יתרה; אין הבטחה למספר שעות. אין חיוב אוטומטי בסיום הניסיון. הקרדיטים שלא נוצלו פוקעים. גישה רגילה לסביבת הענן ולקבצים דורשת זכאות בתוקף ויתרה זמינה. אפשר לבקש הארכה דרך החשבון; אישורה אינו מובטח." if he else
                "The trial starts after approval and successful activation with the credits and duration shown below. Machine time and embedding use the same balance; no number of hours is promised. There is no automatic charge when the trial ends. Unused trial credits expire. Ordinary cloud workspace and file access require an active entitlement and an available balance. You may request an extension through My Account; approval is not guaranteed.") + '</p>'
        else:
            form += '<p>' + ("הניסיון מתחיל לאחר האישור וההפעלה המוצלחת, ומוגבל בזמן ובטוקנים כמפורט להלן. אין חיוב אוטומטי בסיומו. טוקני הניסיון שלא נוצלו פוקעים, וגישה חדשה להטמעה, לחיפוש המחייב הטמעת שאילתה ולכישורים המנוהלים נעצרת. הקבצים, העריכה וחיפוש הטקסט המקומיים נשארים זמינים. אפשר לבקש הארכה דרך החשבון; אישורה אינו מובטח." if he else
                "The trial starts after approval and successful activation, with the time and token limits shown below. There is no automatic charge when it ends. Unused trial tokens expire, and new embedding, searches requiring a new query embedding and managed skills stop. Local files, editing and text search remain available. You may request an extension through My Account; approval is not guaranteed.") + '</p>'
        form_action = "/account/change-plan/confirm" if plan_change else "/register/trial"
        if result.get('usage_rates'):
            form += '<ul>'
            for rate in result['usage_rates']:
                label = {'embedding': ('Embedding per million tokens','הטמעה למיליון טוקנים'),
                         'ocr': ('OCR per thousand pages','OCR לאלף עמודים'), 'machine': ('Cloud computing per hour','מחשוב ענן לשעה')}[rate['kind']][1 if he else 0]
                form += '<li>' + label + ': ' + html.escape(str(rate['credits'])) + (' קרדיטים' if he else ' credits') + '</li>'
            form += '</ul>'
        simple_trial = desktop_registration and not unified_trial() and not transfer and not plan_change
        usage_details = ""
        if simple_trial:
            usage_details = '<details><summary>' + ("איך משתמשים בקרדיטים?" if he else "How do the credits work?") + '</summary>' + form + '</details>'
            form = ''
        form += '<form method="post" action="' + form_action + '">' + hidden(context.csrf) + '<input type="hidden" name="review_id" value="' + html.escape(result["review_id"], quote=True) + '">'
        single_offer = simple_trial and len(result["offers"]) == 1
        form += '<fieldset class="onboarding-plans"><legend>' + ("התוכנית שלך" if he else "Your plan") + '</legend>'
        form += '<div>' if single_offer else '<div class="plan-strip" tabindex="0" role="region" aria-label="' + ("תוכניות זמינות; אפשר לגלול הצידה" if he else "Available plans; scroll sideways") + '">'
        for offer in result["offers"]:
            name = html.escape(offer["name"])
            unit = ("ימים" if offer["duration_unit"] == "day" else "חודשים") if he else ("days" if offer["duration_unit"] == "day" else "months")
            if offer["duration_count"] == 1:
                unit = ("יום" if offer["duration_unit"] == "day" else "חודש") if he else ("day" if offer["duration_unit"] == "day" else "month")
            checked = ' checked' if len(result["offers"]) == 1 else ''
            selection = html.escape(offer["selection"], quote=True)
            if single_offer:
                form += f'<div class="plan-option"><p><input type="hidden" name="selection" value="{selection}"><strong>{name}</strong>'
            else:
                form += f'<div class="plan-option"><label><input type="radio" name="selection" value="{selection}" required{checked}> {name}'
            if not transfer:
                amount = format_credit_units(credit_units(offer["credit_units"])) if credit_mode else f'{offer["tokens"]:,}'
                balance_unit = ("קרדיטים" if he else "credits") if credit_mode else ("טוקנים" if he else "tokens")
                form += ' — ' + amount + ' ' + balance_unit + f'; {offer["duration_count"]} {unit}'
            form += '</p>' if single_offer else '</label>'
            if offer["capability_ids"]:
                form += '<p>' + ("חבילות מקצועיות: " if he else "Professional packages: ") + html.escape(', '.join(offer["capability_ids"])) + '</p>'
            form += '</div>'
        form += '</div></fieldset>'
        terms = html.escape(result["legal"]["terms"]["url"], quote=True)
        privacy = html.escape(result["legal"]["privacy"]["url"], quote=True)
        form += '<label><input type="checkbox" name="consent" value="yes" required> ' + ("אני מאשר את " if he else "I accept the ") + \
                f'<a href="{terms}" target="_blank" rel="noopener noreferrer">' + ("תנאי השימוש" if he else "Terms") + '</a> ' + \
                ("ואת " if he else "and ") + f'<a href="{privacy}" target="_blank" rel="noopener noreferrer">' + ("מדיניות הפרטיות" if he else "Privacy Policy") + '</a>.</label>'
        connect_form, connect_proof = connection(request, context.locale) if not plan_change else ("", "")
        form += connect_form
        if cloud_configuration is not None and not plan_change:
            form += consent_fields(he, starter=supports_starter(cloud_configuration))
        form += '<button type="submit">'  + (("אישור שינוי התוכנית" if he else "Approve plan change") if transfer else ("אישור והפעלת הסביבה" if he else "Accept and activate environment") if cloud_configuration is not None else ("הפעלת הניסיון ללא תשלום" if he else "Activate the free trial")) + ((" וחיבור EditorLM" if he else " and connect EditorLM") if connect_proof else "") + '</button></form>'
        form += usage_details
        if simple_trial:
            form += '<script src="/assets/email-code.js?desktop-trial=1" defer></script>'
        if transfer:
            form += '<p><a href="/account">' + ("שמירת התוכנית הנוכחית" if he else "Keep my current plan") + '</a></p>'
        if (download or simple_trial) and not transfer:
            return page("הפעלת הניסיון החינמי" if he else "Activate your free trial",
                        context.email + (" — כתובת הדוא״ל אומתה. אשרו את התנאים להפעלת הניסיון. אין צורך בכרטיס אשראי."
                                         if he else " — Email verified. Accept the terms to activate your trial. No payment card required."),
                        locale=context.locale, form=form)
        return page(("שינוי תוכנית" if he else "Change plan") if plan_change else ("שינוי תוכנית הניסיון" if he else "Change trial plan") if transfer else ("הפעלת הסביבה" if he else "Activate your environment"), context.email, locale=context.locale, form=form)

    @app.get("/register/trial")
    def trial(request: Request):
        cookie = request.cookies.get(SESSION_COOKIE, "")
        try:
            context, result = website.preview(cookie, source=source_address(request, trusted_proxies, mode=client_ip_mode))
        except TrialFault as error:
            return trial_problem(request, error)
        connection(request, context.locale)
        return clear_connection(trial_view(request, context, result), request)

    def plan_text(context, en, he):
        if credit_mode and en.endswith("It does not start a new trial or add tokens."):
            en = en.removesuffix("tokens.") + "credits."
            he = he.removesuffix("טוקנים.") + "קרדיטים."
        return he if context.locale == "he" else en

    def plan_change_form(context, message="", status=200, *, pending=False):
        form = '<p><bdi>' + html.escape(context.email) + '</bdi></p>'
        if message:
            form += '<p role="status">' + html.escape(message) + '</p>'
        if pending:
            form += '<p><a class="button" href="/account/change-plan/review">' + plan_text(context, "Review pending change", "בדיקת השינוי הממתין") + '</a></p>'
        form += '<form method="post" action="/account/change-plan">' + hidden(context.csrf)
        form += '<label>' + plan_text(context, "Group code", "קוד קבוצה") + '<input name="group" required maxlength="100" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="AB2JK9" dir="ltr"></label>'
        form += '<button>' + plan_text(context, "Review plan change", "בדיקת שינוי התוכנית") + '</button></form><p><a href="/account">' + plan_text(context, "Back to My Account", "חזרה לחשבון שלי") + '</a></p>'
        return page(plan_text(context, "Change plan", "שינוי תוכנית"), plan_text(context,
                    "This option is for an active trial eligible for transfer. Enter your group code to review the proposed plan before approving the change. It does not start a new trial or add tokens.",
                    "אפשרות זו מיועדת לניסיון פעיל שניתן להעביר לתוכנית אחרת. הזן קוד קבוצה כדי לבדוק את התוכנית המוצעת לפני אישור השינוי. הפעולה אינה מתחילה ניסיון חדש ואינה מוסיפה טוקנים."),
                    locale=context.locale, form=form, status=status)

    def plan_change_problem(request, error):
        context = website.sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if error.code == "trial_group_rate_limited":
            return group_rate_problem(context, error)
        if error.code in {"trial_group_unavailable", "trial_plan_change_unavailable", "trial_offer_unavailable", "plan_unavailable", "trial_signup_closed"}:
            return plan_change_form(context, plan_text(context,
                "This code does not offer an available change for your current trial. Your plan has not changed.",
                "קוד זה אינו מאפשר שינוי זמין לניסיון הנוכחי שלך. התוכנית שלך לא השתנתה."), 409)
        if error.code in {"trial_transfer_conflict", "plan_revision_conflict", "trial_terms_required"}:
            return plan_change_form(context, plan_text(context,
                "The review could not be applied. If a change is awaiting confirmation, open its review before entering another code.",
                "לא ניתן היה לבצע את השינוי שנבדק. אם שינוי ממתין לאישור, פתח את הבדיקה שלו לפני הזנת קוד אחר."), 409, pending=True)
        form = '<p><a class="button" href="/account/change-plan/review">' + plan_text(context, "Review or retry this change", "בדיקה או ניסיון חוזר של שינוי זה") + '</a></p><p><a href="/account">' + plan_text(context, "Back to My Account", "חזרה לחשבון שלי") + '</a></p>'
        return page(plan_text(context, "Plan change not confirmed", "שינוי התוכנית לא אושר"), plan_text(context,
                    "We could not confirm the result. Review or retry the same change before starting another.",
                    "לא ניתן לאשר את תוצאת הפעולה. בדוק או נסה שוב את אותו שינוי לפני התחלת שינוי אחר."),
                    locale=context.locale, form=form, status=503)

    @app.get("/account/change-plan")
    def change_plan(request: Request):
        context = website.sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        return plan_change_form(context)

    @app.post("/account/change-plan")
    async def review_plan_change(request: Request):
        fields = await form_fields(request, origin, {"csrf", "group"})
        try:
            await run_in_threadpool(website.start_plan_change, request.cookies.get(SESSION_COOKIE, ""), fields["csrf"], fields["group"])
        except TrialFault as error:
            return plan_change_problem(request, error)
        return RedirectResponse("/account/change-plan/review", 303)

    @app.get("/account/change-plan/review")
    def plan_change_review(request: Request):
        try:
            context, result = website.preview(request.cookies.get(SESSION_COOKIE, ""), plan_change=True, source=source_address(request, trusted_proxies, mode=client_ip_mode))
        except TrialFault as error:
            return plan_change_problem(request, error)
        if result["state"] == "existing_account":
            return plan_change_form(context, plan_text(context, "This code does not offer a different plan for an active trial. Your plan has not changed.", "קוד זה אינו מציע תוכנית אחרת לניסיון פעיל. התוכנית שלך לא השתנתה."), 409)
        return trial_view(request, context, result, plan_change=True)

    @app.post("/account/change-plan/confirm")
    async def confirm_plan_change(request: Request):
        fields = await form_fields(request, origin, {"csrf", "selection", "consent", "review_id"})
        try:
            await run_in_threadpool(website.activate, request.cookies.get(SESSION_COOKIE, ""), fields["csrf"], fields["selection"], fields["consent"], fields["review_id"], plan_change=True, source=source_address(request, trusted_proxies, mode=client_ip_mode))
        except TrialFault as error:
            return plan_change_problem(request, error)
        return RedirectResponse("/account/change-plan/review", 303)

    @app.post("/register/general")
    async def general(request: Request):
        fields = await form_fields(request, origin, {"csrf"})
        await run_in_threadpool(website.general, request.cookies.get(SESSION_COOKIE, ""), fields["csrf"])
        return RedirectResponse("/register/trial", 303)

    @app.post("/register/review")
    async def review_again(request: Request):
        fields = await form_fields(request, origin, {"csrf"})
        await run_in_threadpool(website.review_again, request.cookies.get(SESSION_COOKIE, ""), fields["csrf"])
        return RedirectResponse("/register/trial", 303)

    @app.post("/register/trial")
    async def activate(request: Request):
        expected = {"csrf", "selection", "consent", "review_id"}
        optional = {"connect", "tools_consent", "costs_consent"}
        if supports_starter(cloud_configuration):
            optional.add("starter")
        fields = await form_fields(request, origin, expected, optional=optional)
        connect = check_connection(request, fields)
        try:
            if cloud_configuration is not None:
                context = await run_in_threadpool(website.sessions.read, request.cookies.get(SESSION_COOKIE, ""))
                if not website.sessions.csrf_matches(context, fields["csrf"]) or fields.get("tools_consent") != "yes" or fields.get("costs_consent") != "yes" or fields.get("starter") not in (None, "yes"):
                    raise BrowserFault("request_not_allowed")
            await run_in_threadpool(website.activate, request.cookies.get(SESSION_COOKIE, ""), fields["csrf"], fields["selection"], fields["consent"], fields["review_id"], source=source_address(request, trusted_proxies, mode=client_ip_mode))
            if cloud_configuration is not None:
                await run_in_threadpool(approve, website.sessions, context, cloud_configuration, fields["csrf"], fields["tools_consent"], fields["costs_consent"], fields.get("starter"))
        except TrialFault as error:
            return trial_problem(request, error)
        if connect:
            return connected_response(request, request.cookies[SESSION_COOKIE], fields["csrf"])
        return clear_connection(RedirectResponse("/register/trial", 303), request)
