"""Short-lived, request-bound proof minted after dual provisioning authentication.

The signing key is separate from controller bearer credentials and user tokens.
It is never available to the database web role; SQL must verify this proof before
deriving identities or changing a binding. No unsigned-ID SQL route is used.
"""
import hashlib
import hmac
import json
import re
import time
from uuid import uuid4

from account_deployment import AccountDeployment
from machine_billing import identifier
from machine_provisioning_auth import VerifiedProvisioningIdentity


class ProvisioningProof:
    def __init__(self, deployment, key_id, key_hex, *, clock=None):
        if (not isinstance(deployment,AccountDeployment) or deployment.name!='credits-new-azure'
                or not isinstance(key_id,str) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,63}',key_id)
                or not isinstance(key_hex,str) or not re.fullmatch(r'[a-f0-9]{64}',key_hex)):
            raise ValueError('machine_provisioning_key_invalid')
        self.audience=deployment.project_ref+':'+deployment.web_origin
        self.key_id, self._key, self.clock=key_id,bytes.fromhex(key_hex),clock or time.time

    def sign(self, identity, action, payload):
        if not isinstance(identity,VerifiedProvisioningIdentity) or action not in {'offer','bind','closure-inventory','closure-resources'} or not isinstance(payload,dict):
            raise ValueError('machine_provisioning_proof_invalid')
        return self._signed_request(identity.controller_id,identity.account_id,action,payload)

    def _signed_request(self, controller, account, action, payload):
        """Shared envelope; each issuing gate owns its identity/action checks."""
        issued=int(self.clock())
        if not 0<=issued<9223372036854775747:
            raise ValueError('machine_provisioning_proof_invalid')
        claims={'version':1,'key_id':self.key_id,'audience':self.audience,'action':action,
                'controller_id':identifier(controller),'account_id':identifier(account),
                'issued_at':issued,'expires_at':issued+60,'nonce':str(uuid4()),'request':payload}
        serialized=json.dumps(claims,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False)
        if len(serialized)>4096:
            raise ValueError('machine_provisioning_proof_invalid')
        return serialized,hmac.new(self._key,serialized.encode('utf-8'),hashlib.sha256).hexdigest()
