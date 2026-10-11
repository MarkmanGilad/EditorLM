"""Read one systemd credential without borrowing another service's settings."""
import json
from pathlib import Path

COMMON = {'EDITORLM_ACCOUNT_DEPLOYMENT', 'SUPABASE_URL', 'EDITORLM_ACCOUNT_ORIGIN'}
FIELDS = {
    'worker': COMMON | {'EDITORLM_PAYMENT_DATABASE_URL', 'EDITORLM_PADDLE_CONFIGURATION'},
    'monitor': COMMON | {'EDITORLM_MONITOR_DATABASE_URL', 'EDITORLM_PAYMENT_ENVIRONMENT',
        'EDITORLM_ALERT_RESEND_KEY', 'EDITORLM_ALERT_FROM', 'EDITORLM_ALERT_RECIPIENT', 'EDITORLM_ALERT_REPLY_TO'},
    'trial-notifier': COMMON | {'EDITORLM_TRIAL_NOTICE_DATABASE_URL', 'EDITORLM_PAYMENT_ENVIRONMENT',
        'EDITORLM_TRIAL_NOTICE_RESEND_KEY', 'EDITORLM_TRIAL_NOTICE_FROM', 'EDITORLM_TRIAL_NOTICE_REPLY_TO'},
}


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('payment_job_configuration_invalid')
        result[key] = value
    return result


def job_environment(role, environment):
    if role not in FIELDS:
        raise ValueError('payment_job_configuration_invalid')
    mode = environment.get('EDITORLM_PAYMENT_CONFIG')
    if mode is None and 'CREDENTIALS_DIRECTORY' not in environment:
        # Existing direct CLI callers keep their explicit environment contract.
        return environment
    try:
        directory = Path(environment.get('CREDENTIALS_DIRECTORY', ''))
        if mode != 'credential' or not directory.is_absolute():
            raise ValueError()
        source = directory / 'settings.json'
        if source.is_symlink() or not source.is_file():
            raise ValueError()
        with source.open('rb') as stream:
            data = stream.read(16385)
        if len(data) > 16384:
            raise ValueError()
        result = json.loads(data, object_pairs_hook=unique)
        if (not isinstance(result, dict) or set(result) != FIELDS[role]
                or any(not isinstance(value, str) or not value or '\x00' in value for value in result.values())):
            raise ValueError()
        return result
    except (OSError, ValueError, TypeError, RecursionError):
        # Never include a filename, credential value or decoder excerpt.
        raise ValueError('payment_job_configuration_invalid') from None
