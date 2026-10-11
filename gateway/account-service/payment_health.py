"""Public, bounded freshness probe; no credentials, customer data or writes."""
import threading
import time

from account_deployment import AccountDeployment


class PaymentHealth:
    def __init__(self, store, deployment, environment, *, monotonic=time.monotonic):
        if (not isinstance(deployment, AccountDeployment) or deployment.name != 'credits-new-azure'
                or environment not in {'sandbox', 'live'} or store.ledger_unit != 'microcredits'):
            raise ValueError('payment_health_configuration_invalid')
        self.store, self.deployment = store, deployment
        self.target = {'environment': environment, 'project_ref': deployment.project_ref,
                       'account_origin': deployment.web_origin}
        self.monotonic = monotonic
        self.lock = threading.Lock()
        self.checked_at = None
        self.healthy = False

    def check(self):
        with self.lock:
            now = self.monotonic()
            if self.checked_at is not None and 0 <= now - self.checked_at < 10:
                return self.healthy
            self.healthy = False
            try:
                result = self.read()
                self.healthy = type(result) is dict and set(result) == {'healthy'} and result['healthy'] is True
            except Exception:
                pass  # Public responses and logs must not reveal database errors.
            # Cache from request start so a slow query cannot extend freshness.
            self.checked_at = now
            return self.healthy

    def read(self):
        return self.store.payment_monitor_health(self.target)


class TrialHealth(PaymentHealth):
    def read(self):
        return self.store.trial_notifier_health(self.target)


def configured_health(store, deployment, environment):
    value = environment.get('EDITORLM_PAYMENT_HEALTH_ENVIRONMENT')
    return PaymentHealth(store, deployment, value) if value else None


def configured_trial_health(store, deployment, environment):
    value = environment.get('EDITORLM_TRIAL_HEALTH_ENVIRONMENT')
    return TrialHealth(store, deployment, value) if value else None
