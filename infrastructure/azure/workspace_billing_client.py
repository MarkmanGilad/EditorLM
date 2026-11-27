"""Fixed account-service billing routes using the controller's existing HTTP layer."""
import re
from urllib.parse import urlsplit

from workspace_billing import BillingDenied, BillingUnavailable, BillingConflict


def checked_account_origin(origin):
    """The same isolated account origin is used for registration and metering."""
    try:
        parsed = urlsplit(origin) if isinstance(origin, str) else None
        host = parsed.hostname if parsed else None
    except ValueError:
        host = None
    if (not host or origin != 'https://' + host or len(host) > 253 or not (host.endswith('.editorlm.com') or host == 'editorlm.com')
            or any(not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', part) for part in host.split('.'))
            or host in {'app.editorlm.com', 'skills.editorlm.com', 'www.editorlm.com', 'cloud.editorlm.com', 'test-cloud.editorlm.com',
                        'workspaces.editorlm.com', 'test-workspaces.editorlm.com'}
            or host.endswith('.workspaces.editorlm.com') or host.endswith('.test-workspaces.editorlm.com')):
        raise ValueError('machine_billing_configuration_invalid')
    return origin


class MachineBillingClient:
    def __init__(self, origin, token, *, target, http=None):
        try:
            if not isinstance(origin,str):
                raise ValueError()
            checked_account_origin(origin)
        except ValueError:
            raise ValueError('machine_billing_configuration_invalid') from None
        if (target!='dedicated-test'
                or not isinstance(token,str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}',token)):
            raise ValueError('machine_billing_configuration_invalid')
        self.origin, self.token = origin, token
        if http is None:
            from workspace_control import Http
            http = Http(timeout=(3,12))
            self.owns_http = True
        else:
            self.owns_http = False
        self.http = http

    def close(self):
        if self.owns_http:
            self.http.session.close()

    def _call(self, action, payload, *, owner_token=None):
        provisioning = action in {'offer','bind','closure-inventory','closure-resources'}
        headers={'Authorization':'Bearer '+self.token,'Content-Type':'application/json','Cache-Control':'no-store'}
        if provisioning:
            if not isinstance(owner_token,str) or not re.fullmatch(r'[A-Za-z0-9_.-]{30,8192}',owner_token):
                raise ValueError('machine_provisioning_request_invalid')
            headers['X-EditorLM-Owner-Authorization']='Bearer '+owner_token
        elif owner_token is not None:
            raise ValueError('machine_provisioning_request_invalid')
        path='/internal/cloud-provisioning/' if provisioning else '/internal/cloud-billing/'
        try:
            status, headers, value = self.http.call('POST',self.origin+path+action,headers=headers,body=payload)
        except Exception:
            raise BillingUnavailable('machine_billing_unavailable') from None
        if type(status) is not int or not isinstance(headers,dict):
            raise BillingUnavailable('machine_billing_response_invalid')
        content_type = next((value for key,value in headers.items() if isinstance(key,str) and key.lower()=='content-type'),'')
        if not isinstance(content_type,str) or not content_type.startswith('application/json') or not isinstance(value,dict):
            raise BillingUnavailable('machine_billing_response_invalid')
        if (action in {'reserve','admit','offer','bind','closure-inventory','closure-resources','storage-policy','observe-disk'} and status==402 and set(value)=={'error'}
                and value['error'] in {'allowance_exhausted','entitlement_required','machine_access_disabled'}):
            raise BillingDenied('machine_reservation_denied')
        if provisioning and status==403 and value=={'error':'machine_provisioning_not_allowed'}:
            raise BillingDenied('machine_provisioning_not_allowed')
        if provisioning and status==409 and value=={'error':'machine_provisioning_conflict'}:
            raise BillingConflict('machine_provisioning_conflict')
        if action=='trial-resources' and status==403 and value=={'error':'trial_resource_not_allowed'}:
            raise BillingDenied('trial_resource_not_allowed')
        if action=='trial-resources' and status==409 and value=={'error':'trial_resource_conflict'}:
            raise BillingConflict('trial_resource_conflict')
        if status!=200:
            raise BillingUnavailable('machine_billing_unavailable')
        return value

    def reserve(self, intent):
        return self._call('reserve',intent)

    def availability(self, controller_id):
        from workspace_billing import identifier
        from datetime import datetime
        controller_id=identifier(controller_id)
        value=self._call('availability',{})
        try:
            if (set(value)!={'controller_id','enabled','revision','observed_at'} or value['controller_id']!=controller_id
                    or type(value['enabled']) is not bool or type(value['revision']) is not int
                    or not 1<=value['revision']<=2147483647 or not isinstance(value['observed_at'],str)
                    or datetime.fromisoformat(value['observed_at'].replace('Z','+00:00')).tzinfo is None):
                raise ValueError()
        except (ValueError,TypeError,KeyError): raise BillingUnavailable('cloud_availability_invalid') from None
        return value

    def provisioning_offer(self, owner_token):
        return self._call('offer',{},owner_token=owner_token)

    def bind_workspace(self, owner_token, intent):
        return self._call('bind',intent,owner_token=owner_token)

    def record_closure_inventory(self, owner_token, inventory):
        return self._call('closure-inventory',inventory,owner_token=owner_token)

    def record_closure_resources(self, owner_token, receipt):
        return self._call('closure-resources',receipt,owner_token=owner_token)

    def admit(self, account_id, reservation_id):
        return self._call('admit',{'account_id':account_id,'id':reservation_id})

    def grace_policy(self, account_id, workspace_id, instance_id):
        from workspace_billing import identifier
        return self._call('grace-policy',{'account_id':identifier(account_id),
            'workspace_id':identifier(workspace_id),'instance_id':identifier(instance_id)})

    def idle_policy(self, account_id, workspace_id, instance_id):
        from workspace_billing import identifier
        return self._call('idle-policy',{'account_id':identifier(account_id),
            'workspace_id':identifier(workspace_id),'instance_id':identifier(instance_id)})

    def credit_warning_policy(self, account_id, workspace_id, instance_id):
        from workspace_billing import identifier
        return self._call('credit-warning-policy',{'account_id':identifier(account_id),
            'workspace_id':identifier(workspace_id),'instance_id':identifier(instance_id)})

    def retention_policy(self, account_id, workspace_id, instance_id, since_us):
        from workspace_billing import identifier, integer
        integer(since_us)
        if since_us>253402300799999999: raise ValueError('machine_billing_request_invalid')
        return self._call('retention-policy',{'account_id':identifier(account_id),'workspace_id':identifier(workspace_id),
            'instance_id':identifier(instance_id),'since_us':str(since_us)})

    def storage_policy(self, controller_id, account_id, workspace_id, instance_id, binding_revision):
        """Read current quota, never equate registered capacity with entitlement."""
        from datetime import datetime
        from workspace_billing import identifier
        controller_id=identifier(controller_id)
        if type(binding_revision) is not int or not 1<=binding_revision<=2147483647:
            raise ValueError('machine_billing_request_invalid')
        payload={'account_id':identifier(account_id),'workspace_id':identifier(workspace_id),
            'instance_id':identifier(instance_id),'binding_revision':binding_revision}
        result=self._call('storage-policy',payload)
        try:
            if (set(result)!=set(payload)|{'controller_id','assignment_id','plan_id','plan_revision',
                    'quota_gib','registered_disk_gib','observed_at','warnings'}
                    or result['controller_id']!=controller_id
                    or any(type(result[k]) is not type(v) or result[k]!=v for k,v in payload.items())
                    or any(type(result[k]) is not int or not 1<=result[k]<=2147483647
                        for k in ('plan_revision','quota_gib','registered_disk_gib'))):
                raise ValueError()
            identifier(result['assignment_id']);identifier(result['plan_id'])
            from workspace_billing_storage import warning_policy
            warning_policy(result['warnings'])
            observed=result['observed_at']
            if not isinstance(observed,str) or len(observed)>40 or datetime.fromisoformat(observed.replace('Z','+00:00')).tzinfo is None:
                raise ValueError()
        except Exception:
            raise BillingUnavailable('machine_storage_policy_invalid') from None
        return result

    def finish(self, account_id, reservation_id, microseconds, release):
        if type(microseconds) is not int or not 0 <= microseconds <= 3600000000 or type(release) is not bool:
            raise ValueError('machine_billing_request_invalid')
        return self._call('finish',{'account_id':account_id,'id':reservation_id,'microseconds':str(microseconds),'release':release})

    def observe_disk(self, controller_id, observation):
        """Record verified physical identity, never a planned disk capacity."""
        from datetime import datetime
        from workspace_billing import identifier
        controller_id=identifier(controller_id)
        fields={'account_id','workspace_id','instance_id','binding_revision','disk_id','disk_unique_id','disk_gib'}
        if not isinstance(observation,dict) or set(observation)!=fields:
            raise ValueError('machine_disk_observation_invalid')
        payload=dict(observation)
        for key in ('account_id','workspace_id','instance_id','disk_unique_id'):identifier(payload[key])
        if any(type(payload[k]) is not int or not 1<=payload[k]<=2147483647 for k in ('binding_revision','disk_gib')):
            raise ValueError('machine_disk_observation_invalid')
        prefix=r'/subscriptions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/resourceGroups/[A-Za-z0-9_.()-]{1,90}'
        suffix='/providers/Microsoft.Compute/disks/editorlm-ws-'+payload['workspace_id'][:8]+'-data'
        if not isinstance(payload['disk_id'],str) or re.fullmatch(prefix+re.escape(suffix),payload['disk_id']) is None:
            raise ValueError('machine_disk_observation_invalid')
        result=self._call('observe-disk',payload)
        try:
            if (set(result)!=fields|{'controller_id','recorded_at'} or result['controller_id']!=controller_id
                    or any(type(result[k]) is not type(v) or result[k]!=v for k,v in payload.items())):
                raise ValueError()
            at=result['recorded_at']
            if not isinstance(at,str) or len(at)>40 or datetime.fromisoformat(at.replace('Z','+00:00')).tzinfo is None:
                raise ValueError()
        except Exception:
            raise BillingUnavailable('machine_disk_receipt_invalid') from None
        return result

    def observe_resources(self, controller_id, observation):
        """Persist an existing sampled intent; this method never samples or retries."""
        from datetime import datetime
        from workspace_billing import identifier
        controller_id = identifier(controller_id)
        if not isinstance(observation, dict): raise ValueError('resource_observation_invalid')
        for key in ('id', 'account_id', 'workspace_id', 'instance_id'): identifier(observation.get(key))
        result = self._call('observe-resources', observation)
        try:
            if (set(result) != {'id', 'controller_id', 'account_id', 'sampled_at', 'recorded_at'}
                    or result['controller_id'] != controller_id
                    or any(type(result[k]) is not type(observation[k]) or result[k] != observation[k]
                           for k in ('id', 'account_id', 'sampled_at'))): raise ValueError()
            if (not isinstance(result['recorded_at'], str) or len(result['recorded_at']) > 40
                    or datetime.fromisoformat(result['recorded_at'].replace('Z', '+00:00')).tzinfo is None): raise ValueError()
        except (ValueError, TypeError, KeyError): raise BillingUnavailable('resource_observation_receipt_invalid') from None
        return result
