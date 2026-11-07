"""Explicit cloud/usage approval in the existing encrypted account-owned store."""
from datetime import datetime, timezone
from secret_records import record_id
from browser_sessions import BrowserFault

DISCLOSURE_VERSION = "cloud-onboarding-2026-10-11"
# The existing store requires expiry on every non-session record. Keep the
# version-bound consent durable without changing its purpose or database schema.
APPROVAL_EXPIRY = datetime(9999, 12, 31, tzinfo=timezone.utc).timestamp()


def approval_value(context, configuration):
    return {"kind": "cloud-onboarding", "version": DISCLOSURE_VERSION,
            "user_id": context.user_id, "client_id": configuration.client_id,
            "callback": configuration.callback, "scopes": ["email", "openid", "profile"],
            "localToolsAccepted": True, "editorLmTokenCostsAccepted": True}


def has_approval(sessions, context, configuration):
    if configuration is None:
        return False
    with sessions.store.transaction() as tx:
        value = tx.get("website_trial", record_id("cloud-onboarding:" + context.user_id))
    return value == approval_value(context, configuration)


def supports_starter(configuration):
    deployment = getattr(configuration, "deployment", None)
    return deployment is not None and deployment.name == "credits-new-azure"


def starter_value(context, configuration):
    return {"version": 1, "userId": context.user_id, "client": configuration.client_id,
            "callback": configuration.callback, "project": "project1", "hosts": ["codex", "claude-code"]}


def approved_starter(sessions, context, configuration):
    if supports_starter(configuration):
        with sessions.store.transaction() as tx:
            grant = tx.get("website_trial", record_id("cloud-first-project:" + context.user_id))
        if grant == starter_value(context, configuration):
            return grant
    return None


def approve(sessions, context, configuration, csrf, tools, costs, starter=None):
    if configuration is None or not sessions.csrf_matches(context, csrf) or tools != "yes" or costs != "yes":
        raise BrowserFault("request_not_allowed")
    if starter is not None and (starter != "yes" or not supports_starter(configuration)):
        raise BrowserFault("request_not_allowed")
    with sessions.store.transaction() as tx:
        tx.put("website_trial", record_id("cloud-onboarding:" + context.user_id),
               approval_value(context, configuration), APPROVAL_EXPIRY, account_id=context.user_id)
        if starter == "yes":
            tx.put("website_trial", record_id("cloud-first-project:" + context.user_id),
                   starter_value(context, configuration), APPROVAL_EXPIRY, account_id=context.user_id)


def consent_fields(he=False, *, starter=False):
    text = lambda en, hebrew: hebrew if he else en
    return ('<label><input type="checkbox" name="tools_consent" value="yes" required> ' + text(
        "Allow EditorLM tools, including embedding and semantic search, in my projects.",
        "אני מאשר שימוש בכלי EditorLM, כולל הטמעה וחיפוש סמנטי, בפרויקטים שלי.") + '</label>'
        '<label><input type="checkbox" name="costs_consent" value="yes" required> ' + text(
        "I understand that embedding and semantic search use my EditorLM allowance. Agent subscriptions are separate.",
        "ברור לי שהטמעה וחיפוש סמנטי משתמשים במכסת EditorLM. המנויים לסוכנים נפרדים.") + '</label>'
        '<p class="hint">' + text(
        "By activating your environment, you also connect EditorLM Cloud using your account identifier, verified email and profile. Your documents and agent credentials are not included. Folder trust remains a separate choice inside the editor.",
        "בהפעלת הסביבה אתה מאשר גם את חיבור EditorLM Cloud באמצעות מזהה החשבון, הדוא״ל המאומת והפרופיל. החיבור אינו כולל מסמכים או פרטי כניסה לסוכנים. אמון בתיקיות יאושר בנפרד בעורך.") + '</p>'
        + ('<label><input type="checkbox" name="starter" value="yes"> ' + text(
            "Set up EditorLM tools in my new project1 for Codex and Claude Code. Each assistant uses my provider account and plan. Content it reads may be sent to its provider. I can sign in to an assistant when I choose to use it.",
            "הגדר בפרויקט החדש שלי project1 את כלי EditorLM עבור Codex ו־Claude Code. כל סוכן משתמש בחשבון ובמנוי שלי אצל הספק. תוכן שהסוכן קורא עשוי להישלח לספק שלו. אפשר להתחבר לסוכן כשאבחר להשתמש בו.") + '</label>' if starter else ''))
