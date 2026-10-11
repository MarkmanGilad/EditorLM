"""One bounded independent monitor batch; no Paddle or website credentials."""
import json
import os
import re
import sys

from account_deployment import AccountDeployment
from payment_monitor import MonitorStore, PaymentMonitor
from payment_notice import NoticeConfiguration, NoticeSender
from payment_job_config import job_environment


def configured_monitor(environment):
    match = re.fullmatch(r'https://([a-z]{20})\.supabase\.co', environment.get('SUPABASE_URL', ''))
    if environment.get('EDITORLM_ACCOUNT_DEPLOYMENT') != 'credits-new-azure' or not match:
        raise ValueError('payment_monitor_configuration_invalid')
    deployment = AccountDeployment('credits-new-azure', match[1], environment.get('EDITORLM_ACCOUNT_ORIGIN', ''), 'microcredits')
    config = NoticeConfiguration(deployment, environment.get('EDITORLM_PAYMENT_ENVIRONMENT', ''),
        environment.get('EDITORLM_ALERT_RESEND_KEY', ''), environment.get('EDITORLM_ALERT_FROM', ''),
        environment.get('EDITORLM_ALERT_RECIPIENT', ''), environment.get('EDITORLM_ALERT_REPLY_TO', ''))
    store = MonitorStore(environment.get('EDITORLM_MONITOR_DATABASE_URL', ''), config)
    store.verify_authority()
    return PaymentMonitor(store, NoticeSender(config))


def main():
    monitor = None
    try:
        if len(sys.argv) != 1:
            raise ValueError('payment_monitor_arguments_invalid')
        monitor = configured_monitor(job_environment('monitor', os.environ))
        result = monitor.run_once()
        healthy = result['health']['healthy'] and not any(result['notices'].get(key, 0)
            for key in ('blocked', 'expired', 'uncertain', 'rejected', 'unknown'))
        print(json.dumps({'status': 'healthy' if healthy else 'attention', **result}))
        return 0 if healthy else 1
    except Exception:
        print(json.dumps({'status': 'unavailable'}))
        return 1
    finally:
        if monitor is not None:
            try:
                monitor.sender.close()
            except Exception:
                pass


if __name__ == '__main__':
    sys.exit(main())
