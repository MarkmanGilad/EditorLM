"""Time-weighted resource cost estimates from samples and immutable quote history.

This is sampled operating-cost evidence, not an Azure invoice or credit charge.
Only adjacent, stable observations bound an estimated interval. Missing coverage
is explicit; no extrapolation precedes the first or follows the last sample.
"""
from bisect import bisect_right
from collections import defaultdict
from datetime import datetime, timezone
from fractions import Fraction
import re

from account_gateway import AccountFault, identifier, timestamp
from cost_catalog import row as cost_row
from cost_estimates import measured_cost
from resource_observations import checked as sample_checked, ROLES

MAX_INTERVAL_US = 600_000_000
MAX_WINDOW_US = 32 * 86400_000_000


def read_period(gateway, token, account, start, end):
    identifier(account)
    start_us, end_us = micros(start), micros(end)
    require(0 < end_us - start_us <= MAX_WINDOW_US)
    value = gateway._rpc('admin_get_editorlm_resource_cost_period', token,
                         dict(p_account=account, p_start=start, p_end=end))
    require(isinstance(value, dict) and set(value) == {'account_id', 'start', 'end', 'as_of', 'samples', 'quotes', 'complete', 'credit_units', 'settled_machine_microseconds'}
            and value['account_id'] == account and micros(value['start']) == start_us and micros(value['end']) == end_us
            and micros(value['as_of']) >= end_us)
    result = estimate(account, start, end, value['samples'], value['quotes'], complete=value['complete'])
    require(all(micros(s['sampled_at']) <= micros(value['as_of']) for s in value['samples']))
    require(isinstance(value['credit_units'],dict) and set(value['credit_units'])=={'embedding','machine','ocr'})
    for amount in [*value['credit_units'].values(),value['settled_machine_microseconds']]:
        require(isinstance(amount,str) and re.fullmatch(r'0|[1-9][0-9]{0,29}',amount))
    return result | {k:value[k] for k in ('as_of','samples','credit_units','settled_machine_microseconds')}


def require(value):
    if not value: raise AccountFault('resource_cost_evidence_invalid')


def micros(value):
    timestamp(value)
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(timezone.utc)
    delta = parsed - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return (delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds


def matches(definition, resource):
    kind = 'machine' if resource['role'] == 'machine' else 'disk'
    return (definition['kind'] == kind and definition['region'] == resource['region']
            and definition['provider_sku'] == resource['provider_sku']
            and (definition['resource'] == resource['resource'] if kind == 'machine'
                 else definition['capacity_gib'] == resource['capacity_gib']))


def estimate(account, start, end, samples, quotes, *, complete=True):
    """Inputs are a coherent bounded snapshot; quote history includes carry-in.

    Every quote ID must include its latest version at/before start (if any),
    plus all subsequent versions through end, including disablement. The SQL
    reader owns that completeness guarantee; truncation refuses calculation.
    Sample inputs include the nearest predecessor and successor at the edges.
    """
    require(identifier(account) == account and type(complete) is bool and complete)
    start_us, end_us = micros(start), micros(end)
    require(0 < end_us - start_us <= MAX_WINDOW_US)
    require(isinstance(samples, list) and len(samples) <= 12000 and isinstance(quotes, list) and len(quotes) <= 4096)
    observations, times = [], []
    for value in samples:
        try: item = sample_checked(value)
        except (ValueError, AccountFault): raise AccountFault('resource_cost_evidence_invalid') from None
        at = micros(item['sampled_at'])
        require(item['account_id'] == account and (not times or at > times[-1]))
        require(not observations or item['previous_id'] == observations[-1]['id'])
        observations.append(item); times.append(at)
    # Edge records may extend beyond the requested period; they bound but never
    # add time to it. An unbounded caller must not silently hide interior rows.
    require(sum(t < start_us for t in times) <= 1 and sum(t > end_us for t in times) <= 1)
    histories = defaultdict(list)
    for value in quotes:
        item = cost_row(value)
        require(item['definition']['kind'] in ('machine', 'disk'))
        require(micros(item['effective_at']) <= end_us)
        histories[item['quote_id']].append(item)
    for history in histories.values():
        history.sort(key=lambda q: micros(q['effective_at']))
        require(sum(micros(q['effective_at']) <= start_us for q in history) <= 1)
        for a, b in zip(history, history[1:]):
            require(b['revision'] == a['revision'] + 1 and micros(a['effective_at']) < micros(b['effective_at']))
            require(all(a['definition'][key] == b['definition'][key] for key in ('kind', 'resource', 'region')))
    used_quotes = {}
    total_window = end_us - start_us
    results = []
    for index, role in enumerate(ROLES):
        known = 0; amount = Fraction(0); durations = defaultdict(int); gaps = defaultdict(int)
        segments = []
        for n in range(len(observations) - 1):
            left, right = max(start_us, times[n]), min(end_us, times[n+1])
            if left >= right: continue
            a, b = observations[n]['resources'][index], observations[n+1]['resources'][index]
            duration = right - left
            # used_bytes changes independently of physical cost identity.
            stable = all(a[k] == b[k] for k in a if k != 'used_bytes')
            if times[n+1] - times[n] > MAX_INTERVAL_US:
                gaps['sampling_gap'] += duration; continue
            if not stable:
                gaps['resource_changed'] += duration; continue
            if a['state'] == 'unknown':
                gaps['unknown_resource'] += duration; continue
            if a['state'] == 'absent' or role == 'machine' and a['power'] == 'deallocated':
                known += duration
                durations['absent' if a['state'] == 'absent' else 'deallocated'] += duration
                continue
            if role == 'machine' and a['power'] not in ('running', 'stopped'):
                gaps['unknown_power'] += duration; continue
            # Physical usage is observable even when the supplier price is
            # missing. Price coverage must not erase observed running hours.
            durations[a['power'] if role == 'machine' else 'present'] += duration
            candidates = [history for history in histories.values() if any(matches(q['definition'], a) for q in history)]
            boundaries = {left, right}
            for history in candidates:
                boundaries.update(micros(q['effective_at']) for q in history if left < micros(q['effective_at']) < right)
            ordered = sorted(boundaries)
            for begin, finish in zip(ordered, ordered[1:]):
                applicable = []
                for history in candidates:
                    i = bisect_right([micros(q['effective_at']) for q in history], begin) - 1
                    if i >= 0 and history[i]['definition']['enabled'] and matches(history[i]['definition'], a):
                        applicable.append(history[i])
                span = finish - begin
                if len(applicable) != 1:
                    gaps['missing_price' if not applicable else 'ambiguous_price'] += span
                    continue
                quote = applicable[0]; definition = quote['definition']
                cost = measured_cost(span, int(definition['cost_microusd']), int(definition['basis_quantity']))
                amount += cost; known += span
                key = (quote['quote_id'], quote['revision'])
                used_quotes[key] = quote
                segments.append(dict(start_us=begin, end_us=finish, quote_id=key[0], revision=key[1], exact_microusd=cost))
        uncovered = total_window - known - sum(gaps.values())
        require(uncovered >= 0)
        if uncovered: gaps['unobserved_edge'] += uncovered
        results.append(dict(role=role, exact_microusd=amount, covered_us=known,
                            unknown_us=sum(gaps.values()), durations=dict(durations), gaps=dict(gaps), segments=segments))
    return dict(account_id=account, start=start, end=end, window_us=total_window,
                exact_microusd=sum((r['exact_microusd'] for r in results), Fraction(0)),
                complete=all(r['unknown_us'] == 0 for r in results), resources=results,
                quotes=list(used_quotes.values()))
