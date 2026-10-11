"""Read-only planning estimates from pinned offers and explicit supplier evidence.

These are prospective contribution estimates, not supplier invoices or net profit.
Fixed operating overhead and unpaid retention are outside the selected period.
"""
import calendar
from datetime import date, datetime
from fractions import Fraction

from account_gateway import AccountFault, AccountGateway, credit_amount, identifier, timestamp, validate_plan_infrastructure
from cost_catalog import row as cost_row
from cost_estimates import MeterQuote, full_allocation_cost, measured_cost
from sales_catalog import snapshot as sales_snapshot


class EstimateUnavailable(ValueError):
    def __init__(self, *missing):
        super().__init__('cost_estimate_unavailable')
        self.missing = tuple(missing)


def snapshot(value):
    try:
        if (not isinstance(value, dict) or set(value) != {'as_of', 'sale', 'plan', 'credit_rates', 'cost_quotes', 'complete'}
                or type(value['complete']) is not bool
                or any(not isinstance(value[k], list) or len(value[k]) > 1000 for k in ('credit_rates', 'cost_quotes'))):
            raise AccountFault()
        timestamp(value['as_of'])
        sale = sales_snapshot(value['sale'])
        plan = value['plan']
        if sale['kind'] == 'base':
            if (not isinstance(plan, dict) or set(plan) != {'id', 'revision', 'deployment', 'machine_resource', 'disk_gib'}
                    or type(plan['revision']) is not int or (plan['id'], plan['revision']) != (sale['plan_id'], sale['plan_revision'])):
                raise AccountFault()
            validate_plan_infrastructure(plan)
        elif plan is not None: raise AccountFault()
        rates = [AccountGateway._credit_rate(r) for r in value['credit_rates']]
        quotes = [cost_row(q) for q in value['cost_quotes']]
        if (len({(r['kind'], r['resource']) for r in rates}) != len(rates)
                or len({q['quote_id'] for q in quotes}) != len(quotes)
                or len({tuple(q['definition'][k] for k in ('kind', 'resource', 'region')) for q in quotes}) != len(quotes)
                or any(datetime.fromisoformat(q['effective_at'].replace('Z', '+00:00')) >
                       datetime.fromisoformat(value['as_of'].replace('Z', '+00:00')) for q in quotes)):
            raise AccountFault()
        if any(date.fromisoformat(q['definition']['source_date']) > datetime.fromisoformat(value['as_of'].replace('Z', '+00:00')).date() for q in quotes):
            raise AccountFault()
    except (AccountFault, ValueError, TypeError): raise AccountFault('account_response_invalid') from None
    return value | {'sale': sale, 'credit_rates': rates, 'cost_quotes': quotes}


def read_inputs(gateway, token, price_id, revision):
    identifier(price_id)
    if type(revision) is not int or not 1 <= revision <= 2147483647: raise AccountFault('request_not_allowed')
    result = snapshot(gateway._rpc('admin_get_editorlm_cost_estimate_inputs', token,
                                 {'p_price_id': price_id, 'p_revision': revision}))
    if (result['sale']['id'], result['sale']['revision']) != (price_id, revision):
        raise AccountFault('account_response_invalid')
    return result


def addon_snapshot(value):
    if not isinstance(value, dict) or set(value) != {'addon', 'base'}: raise AccountFault('account_response_invalid')
    addon, base = snapshot(value['addon']), snapshot(value['base'])
    if (addon['sale']['kind'] not in ('compute', 'storage', 'capability') or base['sale']['kind'] != 'base'
            or addon['sale']['environment'] != base['sale']['environment']
            or any(addon[k] != base[k] for k in ('as_of', 'credit_rates', 'cost_quotes', 'complete'))):
        raise AccountFault('account_response_invalid')
    return {'addon': addon, 'base': base}


def read_addon_inputs(gateway, token, price_id, revision, base_id, base_revision):
    identifier(price_id); identifier(base_id)
    if any(type(v) is not int or not 1 <= v <= 2147483647 for v in (revision, base_revision)):
        raise AccountFault('request_not_allowed')
    result = addon_snapshot(gateway._rpc('admin_get_editorlm_addon_estimate_inputs', token,
        dict(p_price_id=price_id, p_revision=revision, p_base_id=base_id, p_base_revision=base_revision)))
    if any((result[k]['sale']['id'], result[k]['sale']['revision']) != expected
           for k, expected in [('addon', (price_id, revision)), ('base', (base_id, base_revision))]):
        raise AccountFault('account_response_invalid')
    return result


def periods(start, count):
    """Monthly anniversaries remain anchored to the original day, including leap years."""
    if type(start) is not date or type(count) is not int or count not in (1, 12): raise ValueError('cost_period_invalid')
    boundaries = []
    for n in range(count + 1):
        year, month = divmod(start.year * 12 + start.month - 1 + n, 12)
        boundaries.append(date(year, month + 1, min(start.day, calendar.monthrange(year, month + 1)[1])))
    return tuple((b - a).days * 86400_000000 for a, b in zip(boundaries, boundaries[1:]))


def estimate(inputs, **scenario):
    inputs = snapshot(inputs)
    return _estimate(inputs, inputs['sale'], inputs['plan'], **scenario)


def estimate_addon(inputs, **scenario):
    """Base plus one addon for a full aligned renewal, not a prorated purchase.

    Compare complete cost scenarios, not the difference between two maxima:
    maximizing different usage mixes and subtracting their totals would not
    bound the incremental cost of a compute change.
    """
    inputs = addon_snapshot(inputs)
    addon, base = inputs['addon']['sale'], inputs['base']['sale']
    if addon['billing_cycle'] != base['billing_cycle']: raise EstimateUnavailable('renewal_cycles_differ')
    plan = dict(inputs['base']['plan'])
    if addon['kind'] in ('compute', 'storage') and plan['deployment'] != 'cloud':
        raise EstimateUnavailable('cloud_addon_requires_cloud_base')
    if addon['kind'] == 'compute': plan['machine_resource'] = addon['machine_resource']
    if addon['kind'] == 'storage':
        plan['disk_gib'] += addon['storage_gib']
        if plan['disk_gib'] > 2147483647: raise EstimateUnavailable('data_disk_capacity')
    # Derived calculation inputs are never returned as a stored sales snapshot.
    sale = dict(base, amount_minor=str(int(base['amount_minor']) + int(addon['amount_minor'])))
    result = _estimate(inputs['base'], sale, plan, **scenario)
    return result | {'source_offers': (base, addon), 'combined_renewal': True,
                     'machine_resource': plan['machine_resource'], 'disk_gib': plan['disk_gib']}


def _estimate(inputs, sale, plan, *, start, tax_basis_points, azure_region, ocr_region, os_disk, data_disk, payment_fee,
             topup_deployment='', topup_machine=''):
    """Full base allocation or incremental top-up at today's versioned rates.

    Cloud base disks are conservatively retained for the whole paid period,
    independent of credit use. Top-ups add no disk entitlement and never expire;
    their usage bound has no invented one-month machine cap. Repeated annual
    allocations are bounded separately for each actual calendar month.
    """
    if not inputs['complete']: raise EstimateUnavailable('catalog_incomplete')
    if type(tax_basis_points) is not int or not 0 <= tax_basis_points <= 10000: raise ValueError('cost_tax_invalid')
    if sale['kind'] not in ('base', 'topup'): raise EstimateUnavailable('addon_base_scenario_required')
    if sale['kind'] == 'base':
        deployment, machine, disk_gib = (plan[k] for k in ('deployment', 'machine_resource', 'disk_gib'))
        durations = periods(start, 12 if sale['billing_cycle'] == 'year' else 1)
    else:
        deployment, machine, disk_gib = topup_deployment, topup_machine, 0
        durations = (None,)
    if deployment not in ('cloud', 'customer'): raise EstimateUnavailable('deployment_required')
    if deployment == 'customer' and (machine or os_disk or data_disk): raise ValueError('cost_customer_infrastructure_invalid')
    used = {}
    def price(kind, resource, region):
        found = next((q for q in inputs['cost_quotes'] if (q['definition']['kind'], q['definition']['resource'], q['definition']['region']) == (kind, resource, region)), None)
        if found is None or not found['definition']['enabled']: raise EstimateUnavailable(kind + ':' + resource + ':' + region)
        used[found['quote_id']] = found
        return found
    def definition(kind, resource, region): return price(kind, resource, region)['definition']

    enabled = [r for r in inputs['credit_rates'] if r['enabled'] and
               (r['kind'] != 'machine' or deployment == 'cloud' and r['resource'] == machine)]
    if deployment == 'cloud' and not any(r['kind'] == 'machine' for r in enabled): raise EstimateUnavailable('machine_rate:' + machine)
    # Embedding is mandatory for both deployments; OCR is included when enabled.
    if not any(r['kind'] == 'embedding' for r in enabled): raise EstimateUnavailable('embedding_rate')
    allocations = []
    for duration in durations:
        meters = []
        for rate in enabled:
            kind = rate['kind']; region = azure_region if kind == 'machine' else ocr_region if kind == 'ocr' else 'global'
            quote = price(kind, rate['resource'], region); value = quote['definition']
            meters.append(MeterQuote(kind, rate['resource'], rate['revision'], quote['revision'],
                credit_amount(rate['credits']), {'machine': 3600_000000, 'embedding': 1_000000, 'ocr': 1000}[kind],
                int(value['cost_microusd']), int(value['basis_quantity']), duration if kind == 'machine' else None))
        allocations.append(full_allocation_cost(int(sale['credit_units']), meters))
    usage = sum((a.exact_microusd for a in allocations), Fraction(0))
    disks = []
    if sale['kind'] == 'base' and deployment == 'cloud':
        for role, resource in (('os', os_disk), ('data', data_disk)):
            value = definition('disk', resource, azure_region)
            if role == 'data' and value['capacity_gib'] < disk_gib: raise EstimateUnavailable('data_disk_capacity')
            disks.append((role, measured_cost(sum(durations), int(value['cost_microusd']), int(value['basis_quantity']))))
    elif os_disk or data_disk: raise ValueError('cost_unrelated_disks')
    fee = definition('paddle', payment_fee, 'global')
    gross = Fraction(int(sale['amount_minor']) * 10000)
    net = gross * 10000 / (10000 + tax_basis_points)
    payment = Fraction(int(fee['cost_microusd'])) + (gross if fee['fee_base'] == 'gross' else net) * fee['fee_basis_points'] / 10000
    total = usage + sum((cost for _, cost in disks), Fraction(0)) + payment
    return dict(gross_microusd=gross, net_microusd=net, tax_microusd=gross-net,
                usage_microusd=usage, disks=tuple(disks), fee_microusd=payment,
                total_microusd=total, contribution_microusd=net-total, allocations=tuple(allocations),
                durations=durations, evidence=tuple(used.values()), deployment=deployment,
                incremental=sale['kind'] == 'topup', as_of=inputs['as_of'])
