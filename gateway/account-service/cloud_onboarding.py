"""Explicit cloud/usage approval in the existing encrypted account-owned store."""
from datetime import datetime, timezone
from secret_records import record_id
from browser_sessions import BrowserFault

DISCLOSURE_VERSION = "cloud-onboarding-ocr-tokens-2026-10-11"
OCR_PRICE_VERSION = "ocr-tokens-50-2026-10-11"
# The existing store requires expiry on every non-session record. Keep the
# version-bound consent durable without changing its purpose or database schema.
APPROVAL_EXPIRY = datetime(9999, 12, 31, tzinfo=timezone.utc).timestamp()


def approval_value(context, configuration):
    return {"kind": "cloud-onboarding", "version": DISCLOSURE_VERSION,
            "user_id": context.user_id, "client_id": configuration.client_id,
            "callback": configuration.callback, "scopes": ["email", "openid", "profile"],
            "localToolsAccepted": True, "editorLmTokenCostsAccepted": True,
            "azureOcrAccepted": True, "ocrRegion": "northeurope",
            "ocrPriceVersion": OCR_PRICE_VERSION, "ocrTokensPerPage": 50}


def has_approval(sessions, context, configuration):
    if configuration is None:
        return False
    with sessions.store.transaction() as tx:
        value = tx.get("website_trial", record_id("cloud-onboarding:" + context.user_id))
    return value == approval_value(context, configuration)


def approve(sessions, context, configuration, csrf, tools, costs):
    if configuration is None or not sessions.csrf_matches(context, csrf) or tools != "yes" or costs != "yes":
        raise BrowserFault("request_not_allowed")
    with sessions.store.transaction() as tx:
        tx.put("website_trial", record_id("cloud-onboarding:" + context.user_id),
               approval_value(context, configuration), APPROVAL_EXPIRY, account_id=context.user_id)


def consent_fields(he=False):
    text = lambda en, hebrew: hebrew if he else en
    return ('<label><input type="checkbox" name="tools_consent" value="yes" required> ' + text(
        "Allow EditorLM tools, including recognition of scanned pages (OCR), embedding and semantic search, in my projects.",
        "אני מאשר שימוש בכלי EditorLM, כולל זיהוי טקסט בעמודים סרוקים (OCR), הטמעה וחיפוש סמנטי, בפרויקטים שלי.") + '</label>'
        '<label><input type="checkbox" name="costs_consent" value="yes" required> ' + text(
        "OCR uses 50 tokens per successfully processed page from the same EditorLM balance used for embedding and semantic search. A new trial includes 500,000 tokens. Agent subscriptions are separate.",
        "OCR צורך 50 טוקנים לכל עמוד שעובד בהצלחה, מאותה יתרת EditorLM המשמשת להטמעה ולחיפוש סמנטי. תוכנית ניסיון חדשה כוללת 500,000 טוקנים. המנויים לסוכנים נפרדים.") + '</label>'
        '<p class="hint">' + text(
        "Pages that need OCR are sent to Microsoft Azure Document Intelligence in North Europe. Azure may retain analysis data for up to 24 hours; EditorLM requests early deletion after saving the result in your workspace. Saved results and technical retries are not charged again.",
        "עמודים הדורשים OCR נשלחים ל־Microsoft Azure Document Intelligence בצפון אירופה. Azure עשויה לשמור את נתוני הניתוח עד 24 שעות; EditorLM מבקש למחוק את התוצאה לאחר שמירתה בסביבת העבודה שלך. שימוש בתוצאות שמורות וניסיונות טכניים חוזרים אינם מחויבים שוב.") + '</p>'
        '<p class="hint">' + text(
        "By activating your environment, you also connect EditorLM Cloud using your account identifier, verified email and profile. Your documents and agent credentials are not included. Folder trust remains a separate choice inside the editor.",
        "בהפעלת הסביבה אתה מאשר גם את חיבור EditorLM Cloud באמצעות מזהה החשבון, הדוא״ל המאומת והפרופיל. החיבור אינו כולל מסמכים או פרטי כניסה לסוכנים. אמון בתיקיות יאושר בנפרד בעורך.") + '</p>')
