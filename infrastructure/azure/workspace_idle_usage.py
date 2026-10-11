"""Conservative recurring idle-warning clock; never grants stop or funding rights.

The root caller must independently prove quiet workload and every editor/agent.
This pure state transition does not inspect processes, persist files or notify.
"""
from copy import deepcopy
import re
import secrets

MAX_GAP_MS=120000  # Technical observation continuity, not a commercial threshold.
MAX_INTEGER=9007199254740991


def integer(value,minimum=0):return type(value) is int and minimum<=value<=MAX_INTEGER


def policy(value):
    if (not isinstance(value,dict) or set(value)!={'revision','intervalMs'}
            or type(value['revision']) is not int or not 1<=value['revision']<=2147483647
            or not integer(value['intervalMs'],1)):
        raise ValueError('idle_usage_policy_invalid')
    return dict(value)


def checkpoint(value):
    if (not isinstance(value,dict) or set(value)!={'schemaVersion','scope','policy','activityKey','episode',
            'startedMs','lastMs','minimumIdleMs','acknowledgedBucket'} or value['schemaVersion']!=1
            or type(value['schemaVersion']) is not int or not isinstance(value['scope'],str) or not 1<=len(value['scope'])<=2048
            or any(not isinstance(value[k],str) or not re.fullmatch('[a-f0-9]{64}',value[k]) for k in ('activityKey','episode'))
            or any(not integer(value[k]) for k in ('startedMs','lastMs','minimumIdleMs','acknowledgedBucket'))
            or value['startedMs']>value['lastMs']):raise ValueError('idle_usage_checkpoint_invalid')
    policy(value['policy'])
    if value['acknowledgedBucket']>min(value['lastMs']-value['startedMs'],value['minimumIdleMs'])//value['policy']['intervalMs']:
        raise ValueError('idle_usage_checkpoint_invalid')
    return deepcopy(value)


def usage_event(value):
    if (not isinstance(value,dict) or set(value)!={'episode','revision','intervalMs','bucket','idleForMs'}
            or not isinstance(value['episode'],str) or not re.fullmatch('[a-f0-9]{64}',value['episode'])
            or not integer(value['bucket'],1) or not integer(value['idleForMs'],1)):
        raise ValueError('idle_usage_event_invalid')
    selected=policy({k:value[k] for k in ('revision','intervalMs')})
    if value['idleForMs']//selected['intervalMs']!=value['bucket']:raise ValueError('idle_usage_event_invalid')
    return dict(value)


def observe(previous,*,scope,selected,activity_key,now_ms,minimum_idle_ms,quiet):
    selected=policy(selected)
    if (not isinstance(scope,str) or not 1<=len(scope)<=2048 or not isinstance(activity_key,str)
            or not re.fullmatch('[a-f0-9]{64}',activity_key) or not integer(now_ms) or not integer(minimum_idle_ms)
            or type(quiet) is not bool):raise ValueError('idle_usage_observation_invalid')
    if not quiet:return None,None
    try: previous=checkpoint(previous)
    except ValueError:previous=None
    if previous is not None and previous['scope']==scope and now_ms<previous['lastMs']:
        return None,None
    if previous is not None and previous['scope']==scope and (selected['revision']<previous['policy']['revision']
            or selected['revision']==previous['policy']['revision'] and selected!=previous['policy']):
        raise ValueError('idle_usage_policy_changed')
    same=(previous is not None and previous['scope']==scope and previous['policy']==selected
          and previous['activityKey']==activity_key and now_ms-previous['lastMs']<=MAX_GAP_MS
          and minimum_idle_ms>=previous['minimumIdleMs'])
    if not same:
        return dict(schemaVersion=1,scope=scope,policy=selected,activityKey=activity_key,episode=secrets.token_hex(32),
                    startedMs=now_ms,lastMs=now_ms,minimumIdleMs=minimum_idle_ms,acknowledgedBucket=0),None
    current=previous|dict(lastMs=now_ms,minimumIdleMs=minimum_idle_ms)
    elapsed=min(now_ms-current['startedMs'],minimum_idle_ms)
    bucket=elapsed//selected['intervalMs']
    if bucket<=current['acknowledgedBucket']:return current,None
    return current,dict(episode=current['episode'],revision=selected['revision'],intervalMs=selected['intervalMs'],
                        bucket=bucket,idleForMs=elapsed)


def acknowledge(value,event):
    usage_event(event)
    result=checkpoint(value); elapsed=min(result['lastMs']-result['startedMs'],result['minimumIdleMs'])
    expected=dict(episode=result['episode'],revision=result['policy']['revision'],intervalMs=result['policy']['intervalMs'],
                  bucket=elapsed//result['policy']['intervalMs'],idleForMs=elapsed)
    if event!=expected or any(type(event.get(k)) is not int for k in ('revision','intervalMs','bucket','idleForMs')) or event['bucket']<1:
        raise ValueError('idle_usage_receipt_invalid')
    return result|dict(acknowledgedBucket=event['bucket'])
