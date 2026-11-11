"""Anonymous private release caching through the existing signed delivery path."""
import base64
from copy import deepcopy
import json
from pathlib import Path
import re
import time

from cloud_release_contract import parse, require
from workspace_installer_delivery import bundle, GUEST
from workspace_release_check import bounded_replacement
from workspace_release_storage import ReleaseStorage
from workspace_target import target

PREFIX='EDITORLM_WARM_CACHE='


def release_pointer(value):
    required={'releaseId','highestSequence','manifestSha256','manifestBlob','keyringBlobSha256'}
    require(isinstance(value,dict) and required<=set(value)<=required|{'keyringVersion','keyringSha256'},
            'warm_cache_pointer_invalid')
    require(isinstance(value['releaseId'],str) and re.fullmatch('[a-zA-Z0-9._-]{1,160}',value['releaseId'])
        and type(value['highestSequence']) is int and 0<value['highestSequence']<2**53
        and isinstance(value['manifestBlob'],str) and re.fullmatch(r'manifests/[a-f0-9]{64}\.json',value['manifestBlob']),
        'warm_cache_pointer_invalid')
    for key in ('manifestSha256','keyringBlobSha256','keyringSha256'):
        if key in value:require(isinstance(value[key],str) and re.fullmatch('[a-f0-9]{64}',value[key]),'warm_cache_pointer_invalid')
    if 'keyringVersion' in value:require(type(value['keyringVersion']) is int and value['keyringVersion']>0,'warm_cache_pointer_invalid')
    return deepcopy(value)


def delivery(selected,storage,clock):
    pointer=selected['pointer'];manifest=selected['checked']
    def link(name):return storage.read_link(name,300)
    return dict(schemaVersion=1,releaseId=manifest['releaseId'],generation=1,
        manifestSha256=selected['trust']['manifestSha256'],expiresAt=clock()+300,
        manifest=dict(url=link(pointer['manifestBlob']),sha256=pointer['manifestBlob'][10:-5]),
        keyring=dict(url=link('keyrings/'+pointer['keyringBlobSha256']+'.json'),sha256=pointer['keyringBlobSha256']),
        artifacts={c['id']:dict(url=link('artifacts/'+c['artifact']['sha256']),sha256=c['artifact']['sha256'],
            bytes=c['artifact']['bytes']) for c in manifest['components']})


def script(configuration,intent,vm_id,challenge,grants):
    scope=target(configuration)
    installer,hashes=bundle(Path(__file__).parent,['workspace_warm_pool_cache_guest.py',
        'cloud-release-signature.cjs','install-cloud-codex-update.py',
        'cloud-idle-activity.cjs','install-cloud-idle-browser.cjs','cloud-folder-picker.cjs',
        'cloud-documents-trust.cjs','cloud-project-titlebar.cjs','cloud-source-hover.cjs','cloud-source-spinner.cjs'])
    payload=dict(installer=installer,hashes=hashes,pointer=release_pointer(intent['release']),delivery=grants,
        configuration={k:configuration['releaseBroker'][k] for k in ('base','trustAnchor')},
        expected=dict(subscriptionId=scope.scope.split('/')[2],resourceGroupName=scope.scope.split('/')[4],
            location=scope.location,name=intent['vmName'],vmId=vm_id),slotId=intent['slotId'],challenge=challenge)
    raw=json.dumps(payload,separators=(',',':')).encode()
    require(len(raw)<=128*1024,'warm_cache_delivery_invalid')
    executable=GUEST.replace('__EXECUTE__',"from workspace_warm_pool_cache_guest import prepare_guest\n result=prepare_guest(payload)\n print('EDITORLM_WARM_CACHE='+json.dumps(result,sort_keys=True))")
    return "set -eu\numask 077\n/usr/bin/python3 -I -B - <<'EDITORLM_CACHE_SCRIPT'\nimport base64,hashlib,json,os,pathlib,sys\ntry:\n payload=json.loads(base64.b64decode('"+base64.b64encode(raw).decode()+"'))\n"+'\n'.join(' '+line for line in executable.strip().splitlines())+"\nexcept Exception:\n print('EDITORLM_WARM_CACHE_FAILED')\n sys.exit(1)\nEDITORLM_CACHE_SCRIPT\n"


class WarmCache:
    def __init__(self,configuration,azure,*,storage=None,check=bounded_replacement,clock=time.time,overlay=None):
        require(configuration.get('deploymentTarget')=='dedicated-test' and azure.scope==target(configuration).scope,
                'warm_cache_target_invalid')
        require(overlay is None or isinstance(overlay,dict) and set(overlay)=={'issue','revoke','assets','overlayHash','origin'},
                'warm_cache_overlay_invalid')
        self.configuration,self.azure,self.check,self.clock=configuration,azure,check,clock
        self.storage=storage
        self.overlay=overlay
        self.overlay_state=None

    def __call__(self,intent,vm_id,challenge,*,probe=None):
        from workspace_warm_pool_contract import checked_intent
        intent=checked_intent(self.configuration,intent)
        pointer=release_pointer(intent['release'])
        selected=self.check(self.configuration['releaseBroker'],None,pointer)
        require(selected['pointer']==pointer,'warm_cache_release_changed')
        storage=self.storage or ReleaseStorage()
        try:grants=delivery(selected,storage,self.clock)
        finally:
            if self.storage is None:storage.close()
        command=script(self.configuration,intent,vm_id,challenge,grants)
        nonce=None
        try:
            if self.overlay is not None:
                # Same ARM dispatch, after the signed cache and inside the
                # closing fence probe: no extra round trip and no new phase.
                try:
                    from workspace_bootstrap import warm_overlay_script
                    nonce=self.overlay['issue']()
                    command+='\n'+warm_overlay_script(self.overlay['assets'],self.overlay['overlayHash'],nonce,
                        control_origin=self.overlay['origin'])
                except Exception:
                    # Owner entry still performs the same steps.
                    if nonce is not None:
                        issued,nonce=nonce,None
                        self.overlay['revoke'](issued)
            if probe is not None:
                require(isinstance(probe,str),'warm_cache_probe_invalid')
                command=probe+'\n'+command+'\n'+probe
            output=self.azure.command(intent['vmName'],command)
        finally:
            if nonce is not None:self.overlay['revoke'](nonce)
        require(isinstance(output,str) and len(output)<=65536,'warm_cache_receipt_invalid')
        if probe is not None:
            from workspace_warm_pool_guest import PREFIX as READY_PREFIX, readiness_receipt
            proofs=[line for line in output.splitlines() if line.startswith(READY_PREFIX)]
            require(len(proofs)==2,'warm_cache_fence_unverified')
            for proof in proofs:readiness_receipt(proof,intent,vm_id,challenge)
        states=[line.split('=',1)[1] for line in output.splitlines() if line.startswith('EDITORLM_WARM_OVERLAY=')]
        self.overlay_state=states[0] if len(states)==1 and states[0] in ('present','prepared','failed') else None
        lines=[line[len(PREFIX):] for line in output.splitlines() if line.startswith(PREFIX)]
        require(len(lines)==1,'warm_cache_receipt_invalid')
        receipt=parse(lines[0].encode())
        browser=receipt.get('browserReceiptSha256')
        require(isinstance(browser,str) and re.fullmatch('[a-f0-9]{64}',browser), 'warm_browser_receipt_invalid')
        require(type(receipt.get('schemaVersion')) is int and receipt==dict(schemaVersion=1,slotId=intent['slotId'],
            azureVmId=vm_id,challenge=challenge,manifestSha256=pointer['manifestSha256'],state='software-cached',
            browserReceiptSha256=browser),
            'warm_cache_receipt_invalid')
        return receipt
