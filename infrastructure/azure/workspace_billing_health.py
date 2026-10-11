"""Redacted controller telemetry for the existing service journal/monitor."""


def event(records, errors=0):
    if type(errors) is not int or errors < 0:
        raise ValueError('billing_health_invalid')
    outages = 0
    for record in records:
        if not isinstance(record, dict):
            raise ValueError('billing_health_invalid')
        billing = record.get('billing')
        if billing is None:
            continue
        if (not isinstance(billing, dict) or not isinstance(billing.get('outages'), list)
                or billing.get('drain_reason') not in (None, 'funding_denied', 'account_service_unavailable')):
            raise ValueError('billing_health_invalid')
        gaps = billing['outages']
        for index, gap in enumerate(gaps):
            if (not isinstance(gap, dict) or 'end' not in gap
                    or type(gap.get('start')) is not int or gap['start'] < 0
                    or gap['end'] is not None and (type(gap['end']) is not int or gap['end'] < gap['start'])
                    or gap['end'] is None and index != len(gaps) - 1):
                raise ValueError('billing_health_invalid')
        # Unfunded time can also follow a verified balance denial. That is
        # distinct from our account-service outage, even though both are free.
        if gaps and gaps[-1]['end'] is None and billing.get('drain_reason') != 'funding_denied':
            outages += 1
    return {'schemaVersion': 1, 'event': 'editorlm.workspace_billing_health',
            'state': 'unknown' if errors else 'attention' if outages else 'healthy',
            'accountServiceOutages': outages, 'reconciliationErrors': errors}
