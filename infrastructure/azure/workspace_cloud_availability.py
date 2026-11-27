"""Live product policy gates new cloud work; financial recovery remains separate."""
from workspace_billing import BillingDenied, BillingUnavailable


def enabled(control):
    # Existing controllers remain compatible until the matched service/schema
    # update and this explicit operator configuration are installed together.
    if control.configuration.get('cloudAvailability') is not True:
        return True
    value = control.billing_client.availability(control.configuration['billingControllerId'])
    if not isinstance(value, dict) or type(value.get('enabled')) is not bool:
        raise BillingUnavailable('cloud_availability_invalid')
    return value['enabled']


def require_available(control):
    if not enabled(control):
        raise BillingDenied('cloud_service_disabled')
