"""Read-only installed-release identity after independently recorded recovery.

Controller journals are private. Guest reports and request bodies cannot create
these receipts. Signature and physical inspection precede their scoped write.
"""
from copy import deepcopy
import re

from workspace_billing import BillingStateError, identifier, integer
from cloud_release_contract import digest


def installed_trust(record):
    software=record.get('billingSoftware') or {}; floor=record.get('releaseTrust')
    trust=software.get('trust')
    if isinstance(floor,dict) and trust==floor:return deepcopy(trust)
    try:
        recovery=record.get('billingRecovery')
        if not isinstance(recovery,dict) or set(recovery)!={'schemaVersion','updateId','binding','previousRelease','proof','evidence','verifiedAtUs'}:
            return None
        if type(recovery['schemaVersion']) is not int or recovery['schemaVersion']!=1:return None
        identifier(recovery['updateId']);integer(recovery['verifiedAtUs'])
        binding=recovery['binding'];compute=record['billingCompute']
        if (not isinstance(binding,dict) or binding!=software.get('binding')
                or binding!=(record.get('billingBootstrap') or {}).get('binding')
                or binding.get('generation')!=record['generation'] or binding.get('instanceId')!=compute['instanceId']
                or record.get('billingDiskInstance')!=compute['instanceId']):return None
        proof=recovery['proof']
        if (not isinstance(proof,dict) or set(proof)!={'schemaVersion','mode','failed','restored'}
                or type(proof['schemaVersion']) is not int or proof['schemaVersion']!=1
                or proof['mode']!='restore-verified-previous'
                or proof['restored']!={'releaseId':software['releaseId'],'trust':trust}):return None
        fields={'highestSequence','manifestSha256','keyringVersion','keyringSha256'}
        for value in (floor,trust):
            if (not isinstance(value,dict) or set(value)!=fields
                    or type(value['highestSequence']) is not int or value['highestSequence']<1
                    or type(value['keyringVersion']) is not int or value['keyringVersion']<1
                    or not digest(value['manifestSha256']) or not digest(value['keyringSha256'])):return None
        failed=proof['failed'];assignment=record['billingRelease'];previous=recovery['previousRelease']
        for selection,selected_trust in ((assignment,floor),(previous,trust)):
            if (not isinstance(selection,dict) or type(selection.get('schemaVersion')) is not int
                    or selection['schemaVersion']!=1 or not isinstance(selection.get('pointer'),dict)
                    or type(selection['pointer'].get('highestSequence')) is not int
                    or selection['pointer']['highestSequence']!=selected_trust['highestSequence']):return None
        if (set(failed)!={'releaseId','trust'} or failed['trust']!=floor
                or floor['highestSequence']<=trust['highestSequence']
                or assignment!={'schemaVersion':1,'pointer':assignment['pointer'],'trust':floor}
                or assignment['pointer']['releaseId']!=failed['releaseId']
                or assignment['pointer']['manifestSha256']!=floor['manifestSha256']
                or previous!={'schemaVersion':1,'pointer':previous['pointer'],'trust':trust}
                or previous['pointer']['releaseId']!=software['releaseId']
                or previous['pointer']['manifestSha256']!=trust['manifestSha256']):return None
        evidence=recovery['evidence']
        if (not isinstance(evidence,dict) or set(evidence)!={'nonce','generation','vmId','releaseId','manifestSha256',
                'failedManifestSha256','activationState','componentsVerified','filesVerified'}
                or not isinstance(evidence['nonce'],str) or not re.fullmatch('[a-f0-9]{64}',evidence['nonce'])
                or evidence['generation']!=record['generation'] or evidence['vmId']!=compute['azureVmId']
                or evidence['activationState']!='restored' or evidence['releaseId']!=software['releaseId']
                or evidence['manifestSha256']!=trust['manifestSha256'] or evidence['failedManifestSha256']!=floor['manifestSha256']
                or any(type(evidence[key]) is not int or evidence[key]<1 for key in ('generation','componentsVerified','filesVerified'))):return None
        return deepcopy(trust)
    except (KeyError,TypeError,ValueError,BillingStateError):return None


def recovery_proof(record):
    trust=installed_trust(record)
    if trust is not None and trust!=record.get('releaseTrust'):
        return deepcopy(record['billingRecovery']['proof'])
    return None
