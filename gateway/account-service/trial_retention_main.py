"""One bounded trial-notification batch; no Paddle or Azure credentials."""
import json
import os
import re
import sys

from account_deployment import AccountDeployment
from payment_job_config import job_environment
from payment_notice import NoticeConfiguration
from trial_retention_worker import TrialRetentionStore, TrialRetentionWorker


def configured_worker(environment):
    match = re.fullmatch(r'https://([a-z]{20})\.supabase\.co', environment.get('SUPABASE_URL', ''))
    if environment.get('EDITORLM_ACCOUNT_DEPLOYMENT') != 'credits-new-azure' or not match:
        raise ValueError('trial_worker_configuration_invalid')
    deployment = AccountDeployment('credits-new-azure', match[1], environment.get('EDITORLM_ACCOUNT_ORIGIN', ''), 'microcredits')
    # This address validates the sender configuration only. It is replaced
    # with the SQL-verified recipient for EVERY notice before route binding.
    sender = environment.get('EDITORLM_TRIAL_NOTICE_FROM', '')
    config = NoticeConfiguration(deployment, environment.get('EDITORLM_PAYMENT_ENVIRONMENT', ''),
        environment.get('EDITORLM_TRIAL_NOTICE_RESEND_KEY', ''), sender, sender,
        environment.get('EDITORLM_TRIAL_NOTICE_REPLY_TO', ''))
    store = TrialRetentionStore(environment.get('EDITORLM_TRIAL_NOTICE_DATABASE_URL', ''), config)
    store.verify_authority()
    return TrialRetentionWorker(store, config)


def main():
    try:
        if len(sys.argv) != 1:
            raise ValueError('trial_worker_arguments_invalid')
        worker = configured_worker(job_environment('trial-notifier', os.environ))
        result = worker.run_monitored()
        print(json.dumps(result))
        return 0 if result['status'] == 'healthy' else 1
    except Exception:
        # No address, DSN, provider response or exception details in logs.
        print(json.dumps({'status': 'unavailable'}))
        return 1


if __name__ == '__main__': sys.exit(main())
