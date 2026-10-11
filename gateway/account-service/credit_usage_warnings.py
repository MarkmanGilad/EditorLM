"""Owner-bound monthly consumption evidence and account-page warning rendering."""
from datetime import datetime
from html import escape
import re

from account_gateway import AccountFault, identifier, timestamp
from credit_values import credit_units, format_credit_units
from credit_warning_policy import definition


def moment(value):
    timestamp(value)
    return datetime.fromisoformat(value.replace('Z','+00:00'))


def machine_balance(value,minutes):
    if isinstance(value,dict) and value in ({'status':'not_applicable'},{'status':'unavailable'}):return dict(value)
    if (not isinstance(value,dict) or set(value)!={'status','basis','resource','rate_revision','hourly_units','available_units','reserved_units','threshold_reached'}
            or value['status']!='estimated' or value['basis'] not in ('plan','registered')
            or not isinstance(value['resource'],str) or not re.fullmatch('[a-z0-9][a-z0-9._-]{0,79}',value['resource'])
            or type(value['rate_revision']) is not int or not 1<=value['rate_revision']<=2147483647):raise ValueError()
    hourly=credit_units(value['hourly_units']);available=credit_units(value['available_units']);reserved=credit_units(value['reserved_units'])
    if (hourly<=0 or type(value['threshold_reached']) is not bool
            or value['threshold_reached']!=(available*60<hourly*minutes)):raise ValueError()
    return value|dict(hourly_units=hourly,available_units=available,reserved_units=reserved)


def snapshot(value):
    try:
        if not isinstance(value,dict) or set(value)!={'observed_at','policy','monthly_periods','machine_balance'}:
            raise ValueError()
        observed=moment(value['observed_at']); policy=value['policy']
        if (not isinstance(policy,dict) or set(policy)!={'revision','effective_at','definition'}
                or type(policy['revision']) is not int or not 1<=policy['revision']<=2147483647
                or moment(policy['effective_at'])>observed or not isinstance(value['monthly_periods'],list)):
            raise ValueError()
        selected=definition(policy['definition']); periods=[]; seen=set(); previous=None
        for item in value['monthly_periods']:
            if not isinstance(item,dict) or set(item)!={'source_id','period_start','period_end','granted_units','used_units','threshold_reached'}:
                raise ValueError()
            source=identifier(item['source_id']); start=moment(item['period_start']); end=moment(item['period_end'])
            granted=credit_units(item['granted_units']); used=credit_units(item['used_units'])
            order=(start,source)
            if (source in seen or not start<=observed<end or not 0<granted<=1000000000000 or used>granted
                    or type(item['threshold_reached']) is not bool
                    or item['threshold_reached']!=(used*100>=granted*selected['monthly_percent'])
                    or previous is not None and order<=previous):
                raise ValueError()
            seen.add(source);previous=order
            periods.append(item|dict(granted_units=granted,used_units=used))
        return dict(observed_at=value['observed_at'],policy=policy|dict(definition=selected),monthly_periods=periods,
                    machine_balance=machine_balance(value['machine_balance'],selected['remaining_minutes']))
    except (ValueError,TypeError,KeyError,AccountFault):
        raise AccountFault('account_response_invalid') from None


class CreditUsageWarnings:
    def __init__(self,gateway):self.gateway=gateway

    def read(self,token):
        return snapshot(self.gateway._rpc('get_current_editorlm_credit_usage_warnings',token,{}))


def monthly_notices(value,locale):
    """One static banner per active source; page refresh never sends messages."""
    content=''
    for item in value['monthly_periods']:
        if not item['threshold_reached']:continue
        used=format_credit_units(item['used_units']); granted=format_credit_units(item['granted_units'])
        # All values have already passed strict typed validation; escape dates
        # anyway because timestamps are displayed in user-facing HTML.
        end=escape(item['period_end'][:10]); percent=item['used_units']*100//item['granted_units']
        if locale=='he':
            message=f'נוצלו {percent}% מהקצאת הקרדיטים החודשית: {used} מתוך {granted} קרדיטים. התקופה מסתיימת ב־{end}.'
        else:
            message=f'{percent}% of your monthly credit allocation has been used: {used} of {granted} credits. This period ends on {end}.'
        content+='<p role="status" class="notice">'+message+'</p>'
    return content


def machine_balance_notice(value,locale):
    balance=value['machine_balance']
    if balance['status']=='not_applicable':return ''
    if balance['status']=='unavailable':
        message='לא ניתן לאמוד כרגע כמה זמן מכונה נוסף היתרה יכולה לממן.' if locale=='he' else 'The additional machine time your balance can fund is currently unavailable.'
    elif not balance['threshold_reached']:return ''
    else:
        minutes=value['policy']['definition']['remaining_minutes'];hourly=format_credit_units(balance['hourly_units'])
        message=(f'היתרה הפנויה מספיקה לפחות מ־{minutes} דקות מכונה נוספות, במחיר הנוכחי של {hourly} קרדיטים לשעה. '
                 'זמן שכבר נשמר אינו כלול באומדן. תוקף הקרדיטים ושימוש נוסף עשויים לקצר אותו.' if locale=='he' else
                 f'Your available balance funds less than {minutes} additional machine minutes at the current rate of {hourly} credits per hour. '
                 'Already reserved time is separate. Credit expiry and other usage can reduce this estimate.')
    return '<p role="status" class="notice">'+message+'</p>'
