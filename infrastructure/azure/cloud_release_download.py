"""Bounded private release download. Signed metadata is checked before artifact bytes."""
import hashlib
import os
from pathlib import Path
import re
import secrets
import time
from urllib.parse import parse_qs,urlsplit

import requests
from cloud_release_contract import MAX_MANIFEST_ENVELOPE, fields,require,verify_release
from cloud_release_installer import plain

ORIGIN='steditorlmtestc05ec920.blob.core.windows.net'


def checked_url(value, name):
    require(isinstance(value,str) and len(value)<=8192,'release_locator_invalid')
    p=urlsplit(value);query=parse_qs(p.query)
    require(p.scheme=='https' and p.netloc==ORIGIN and not p.fragment
            and p.path=='/releases/'+name and query.get('sp')==['r']
            and query.get('spr')==['https'] and query.get('sr')==['b']
            and len(query.get('sig',[]))==1,'release_locator_invalid')
    return value


def fetch_to(url,path,limit,sha,*,session,exact=None):
    """No redirect, secret logging or trusting Content-Length alone."""
    temporary=plain(path.with_name(path.name+'.'+secrets.token_hex(8)+'.part'))
    try:
        with session.get(url,timeout=(5,60),allow_redirects=False,stream=True) as response:
            require(response.status_code==200,'release_download_unavailable')
            encoding=response.headers.get('Content-Encoding','identity')
            require(encoding in ('','identity'),'release_encoding_invalid')
            digest=hashlib.sha256();size=0
            with temporary.open('xb') as stream:
                for chunk in response.iter_content(65536):
                    size+=len(chunk);require(size<=limit,'release_download_oversize')
                    digest.update(chunk);stream.write(chunk)
                stream.flush();os.fsync(stream.fileno())
            require(digest.hexdigest()==sha and (exact is None or size==exact),'release_download_hash_mismatch')
        temporary.chmod(0o600);os.replace(temporary,path)
    except requests.RequestException:
        raise ValueError('release_download_unavailable') from None
    finally:
        temporary.unlink(missing_ok=True)


def download_release(delivery,configuration,folder,*,generation,state=None,session=None,clock=time.time):
    """Configuration and watermark come from root-owned local state, never the delivery."""
    fields(delivery,['schemaVersion','releaseId','generation','manifestSha256','expiresAt','manifest','keyring','artifacts'])
    require(delivery['schemaVersion']==1 and type(delivery['schemaVersion']) is int
            and type(generation) is int and generation>0 and delivery['generation']==generation
            and type(delivery['generation']) is int
            and type(delivery['expiresAt']) in (int,float) and clock()<delivery['expiresAt']<=clock()+301,
            'release_delivery_invalid')
    folder=plain(Path(folder));folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    own=session is None
    if own:session=requests.Session();session.trust_env=False
    try:
        metadata={}
        for kind,prefix in [('manifest','manifests'),('keyring','keyrings')]:
            entry=delivery[kind];fields(entry,['url','sha256'])
            sha=entry['sha256'];require(isinstance(sha,str) and re.fullmatch('[a-f0-9]{64}',sha),'release_delivery_invalid')
            name=prefix+'/'+sha+'.json';url=checked_url(entry['url'],name)
            file=plain(folder/(sha+'.json'))
            fetch_to(url,file,MAX_MANIFEST_ENVELOPE if kind=='manifest' else 3*1024*1024,sha,session=session)
            metadata[kind]=file.read_bytes()
        manifest,trust=verify_release(metadata['manifest'],metadata['keyring'],configuration['trustAnchor'],configuration['node'],
            channel=configuration['channel'],base=configuration['base'],state=state)
        require(manifest['releaseId']==delivery['releaseId'] and trust['manifestSha256']==delivery['manifestSha256'],
                'release_assignment_mismatch')
        entries=delivery['artifacts']
        require(isinstance(entries,dict) and set(entries)=={c['id'] for c in manifest['components']},'release_artifacts_invalid')
        paths={}
        for c in manifest['components']:
            a=c['artifact'];entry=entries[c['id']];fields(entry,['url','sha256','bytes'])
            require(entry['sha256']==a['sha256'] and entry['bytes']==a['bytes'] and type(entry['bytes']) is int,
                    'release_artifacts_invalid')
            url=checked_url(entry['url'],'artifacts/'+a['sha256'])
            path=plain(folder/(a['sha256']+'.artifact'))
            # A persisted cache is reusable only after checking its actual bytes.
            valid=path.is_file() and path.stat().st_size==a['bytes']
            if valid:
                with path.open('rb') as stream:valid=hashlib.file_digest(stream,'sha256').hexdigest()==a['sha256']
            if not valid:fetch_to(url,path,a['bytes'],a['sha256'],session=session,exact=a['bytes'])
            paths[c['id']]=path
        return metadata['manifest'],metadata['keyring'],paths,trust
    finally:
        if own:session.close()
