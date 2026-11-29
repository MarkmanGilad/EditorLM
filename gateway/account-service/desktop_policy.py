"""Explicit desktop rollout policy; no account, balance or provider mutations."""
import os


def unified_trial():
    return os.environ.get('EDITORLM_PUBLIC_TRIAL') == 'true'


def public_desktop():
    # An absent/invalid flag keeps the existing private deployment closed.
    return unified_trial() or os.environ.get("EDITORLM_DESKTOP_PUBLIC_TRIAL") == "true"


def sandbox_trial_email(email):
    if not (unified_trial() and os.environ.get('EDITORLM_PUBLIC_TRIAL_SANDBOX') == 'true'):
        return True
    allowed = {value.strip().casefold() for value in
               os.environ.get('EDITORLM_PUBLIC_TRIAL_TEST_EMAILS', '').split(',') if value.strip()}
    return isinstance(email, str) and email.casefold() in allowed


def public_trial_origin(origin, deployment):
    if origin == 'https://editorlm.com':
        return True
    if (public_desktop() and not unified_trial() and origin in {
            'https://account.editorlm.com', 'https://test-account.editorlm.com'}):
        return (getattr(deployment, 'name', None) == 'credits-new-azure'
                and getattr(deployment, 'web_origin', None) == origin)
    return (unified_trial() and os.environ.get('EDITORLM_PUBLIC_TRIAL_SANDBOX') == 'true'
            and origin == 'https://test-account.editorlm.com'
            and getattr(deployment, 'name', None) == 'credits-new-azure'
            and getattr(deployment, 'web_origin', None) == origin)


def desktop_member(identity):
    if public_desktop():
        return True  # Auth verification and server entitlement checks still follow.
    allowed = {email.strip().casefold() for email in
               os.environ.get("EDITORLM_DESKTOP_PILOT_EMAILS", "").split(",") if email.strip()}
    return identity["email"].casefold() in allowed


def diagnostics_enabled():
    value = os.environ.get("EDITORLM_DESKTOP_DIAGNOSTICS_ENABLED")
    if value is not None:
        return value == "true"
    # Preserve current private installations until the explicit flag is supplied.
    return public_desktop() or bool(os.environ.get("EDITORLM_DESKTOP_PILOT_EMAILS"))
