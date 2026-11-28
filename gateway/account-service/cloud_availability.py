"""Shared cloud availability, independent of local access and signup."""
from account_gateway import AccountFault, timestamp


def availability(gateway, token):
    value = gateway._rpc('get_editorlm_cloud_availability', token, {})
    if (not isinstance(value, dict) or set(value) != {'enabled', 'revision', 'effective_at'}
            or type(value['enabled']) is not bool or type(value['revision']) is not int
            or not 1 <= value['revision'] <= 2147483647):
        raise AccountFault('account_response_invalid')
    timestamp(value['effective_at'])
    return value


def work_choices(gateway, context, *, cloud_enabled=True, configuration=None):
    he = context.locale == 'he'
    try:
        invited = configuration is None or configuration.admits(context)
        cloud = invited and cloud_enabled and gateway is not None and availability(gateway, context.access_token)['enabled']
    except AccountFault:
        cloud = False
    body = '<p><a class="button" href="/download">' + ('הורדה למחשב' if he else 'Download for desktop') + '</a></p>'
    if cloud:
        body += '<p><a class="button secondary" href="/cloud">' + ('עבודה בענן' if he else 'Work in the cloud') + '</a></p>'
    elif not invited:
        body += '<p>' + ('גישה לענן זמינה לכתובות דוא״ל שאושרו מראש.' if he else
                         'Cloud workspaces are available to preapproved email addresses.') + '</p>'
    else:
        body += '<p role="status">' + ('העבודה בענן אינה זמינה כרגע. אפשר להמשיך במחשב.' if he else
            'Cloud work is currently unavailable. You can continue on your computer.') + '</p>'
    return body
