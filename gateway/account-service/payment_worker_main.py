"""Run one bounded worker batch; scheduling belongs to the isolated Azure service."""
import json
import os
import sys

from account_deployment import AccountDeployment
from paddle_api import PaddleAPI, paddle_configuration
from payment_store import PaymentStore
from payment_worker import PaymentWorker
from payment_job_config import job_environment


def configured_worker(environment):
    # The worker does not load the website database password, OAuth secrets,
    # browser encryption keys, legal pages or a Paddle.js client token.
    if environment.get('EDITORLM_ACCOUNT_DEPLOYMENT') != 'credits-new-azure':
        raise ValueError('payment_worker_configuration_invalid')
    origin = environment.get('SUPABASE_URL', '')
    import re
    match = re.fullmatch(r'https://([a-z]{20})\.supabase\.co', origin)
    if not match:
        raise ValueError('payment_worker_configuration_invalid')
    deployment = AccountDeployment('credits-new-azure', match[1], environment.get('EDITORLM_ACCOUNT_ORIGIN', ''), 'microcredits')
    configuration = paddle_configuration(environment, deployment)
    if configuration is None:
        raise ValueError('payment_worker_configuration_invalid')
    store = PaymentStore(environment.get('EDITORLM_PAYMENT_DATABASE_URL', ''), configuration)
    store.verify_authority()
    return PaymentWorker(store, PaddleAPI(configuration))


def main():
    worker = None
    try:
        if len(sys.argv) != 1:
            raise ValueError('payment_worker_arguments_invalid')
        worker = configured_worker(job_environment('worker', os.environ))
        print(json.dumps({'status': 'completed', 'events': worker.run_once()}))
        return 0
    except Exception:
        # No traceback or provider/database response: both may contain secrets.
        print(json.dumps({'status': 'unavailable'}))
        return 1
    finally:
        if worker is not None:
            try:
                worker.api.close()
            except Exception:
                pass


if __name__ == '__main__':
    sys.exit(main())
