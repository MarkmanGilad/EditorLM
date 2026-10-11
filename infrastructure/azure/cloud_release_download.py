"""Bounded private release download. Signed metadata is checked before artifact bytes."""
import hashlib
import http.client
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import time
from urllib.parse import parse_qs,urlsplit

from cloud_release_contract import MAX_MANIFEST_ENVELOPE, fields,require,verify_release
from cloud_release_installer import plain, software_space

ORIGIN='steditorlmtestc05ec920.blob.core.windows.net'


class DownloadPacer:
    """Bound userspace reads without accumulating idle-time burst credit."""
    def __init__(self, bytes_per_second=4*1024*1024, *, clock=time.monotonic, sleep=time.sleep):
        require(type(bytes_per_second) is int and bytes_per_second > 0, 'release_rate_invalid')
        self.rate=bytes_per_second;self.clock=clock;self.sleep=sleep

    def __call__(self, size):
        require(type(size) is int and size >= 0, 'release_rate_invalid')
        if not size:return
        start=self.clock()
        require(math.isfinite(start), 'release_clock_invalid')
        deadline=start+size/self.rate
        while True:
            now=self.clock()
            require(math.isfinite(now) and now>=start, 'release_clock_invalid')
            if now>=deadline:return
            self.sleep(deadline-now)


def delivery_header(value,generation,clock):
    fields(value,['schemaVersion','releaseId','generation','manifestSha256','expiresAt','manifest','keyring','artifacts'])
    now=clock()
    require(value['schemaVersion']==1 and type(value['schemaVersion']) is int
            and type(generation) is int and generation>0 and value['generation']==generation
            and type(value['generation']) is int
            and type(value['expiresAt']) in (int,float) and math.isfinite(value['expiresAt'])
            and now<value['expiresAt']<=now+301, 'release_delivery_invalid')


def renew_delivery(original,renewed,generation,clock):
    """Renew access to exactly the same assigned immutable objects."""
    delivery_header(renewed,generation,clock)
    require(all(renewed[key]==original[key] for key in ('releaseId','manifestSha256')),
            'release_assignment_mismatch')
    for kind,prefix in (('manifest','manifests'),('keyring','keyrings')):
        entry=renewed[kind];fields(entry,['url','sha256'])
        require(entry['sha256']==original[kind]['sha256'], 'release_assignment_mismatch')
        checked_url(entry['url'],prefix+'/'+entry['sha256']+'.json')
    require(isinstance(renewed['artifacts'],dict) and set(renewed['artifacts'])==set(original['artifacts']),
            'release_assignment_mismatch')
    for key,entry in renewed['artifacts'].items():
        fields(entry,['url','sha256','bytes'])
        require(type(entry['bytes']) is int and all(entry[k]==original['artifacts'][key][k]
                for k in ('sha256','bytes')), 'release_assignment_mismatch')
        checked_url(entry['url'],'artifacts/'+entry['sha256'])
    return renewed


class DirectSession:
    """Guest image needs only stdlib: fixed HTTPS origin, no proxy or redirects."""
    def get(self, url, *, timeout, allow_redirects, stream):
        require(allow_redirects is False and stream is True, 'release_transport_invalid')
        parsed = urlsplit(url)
        require(parsed.scheme == 'https' and parsed.netloc == ORIGIN, 'release_locator_invalid')
        connection = http.client.HTTPSConnection(ORIGIN, timeout=timeout[0])
        try:
            connection.request('GET', parsed.path + '?' + parsed.query, headers={'Accept-Encoding': 'identity'})
            connection.sock.settimeout(timeout[1])
            response = connection.getresponse()
        except BaseException:
            connection.close()
            raise
        class Stream:
            status_code = response.status
            headers = {'Content-Encoding': response.getheader('Content-Encoding', 'identity')}
            def __enter__(self): return self
            def __exit__(self, *args): connection.close()
            def iter_content(self, size):
                while chunk := response.read(size): yield chunk
        return Stream()

    def close(self): pass


def checked_url(value, name):
    require(isinstance(value,str) and len(value)<=8192,'release_locator_invalid')
    p=urlsplit(value);query=parse_qs(p.query)
    require(p.scheme=='https' and p.netloc==ORIGIN and not p.fragment
            and p.path=='/releases/'+name and query.get('sp')==['r']
            and query.get('spr')==['https'] and query.get('sr')==['b']
            and len(query.get('sig',[]))==1,'release_locator_invalid')
    return value


def fetch_to(url,path,limit,sha,*,session,exact=None,pace=None):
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
                    if pace is not None:pace(len(chunk))
                    digest.update(chunk);stream.write(chunk)
                stream.flush();os.fsync(stream.fileno())
            require(digest.hexdigest()==sha and (exact is None or size==exact),'release_download_hash_mismatch')
        temporary.chmod(0o600);os.replace(temporary,path)
    except (OSError, http.client.HTTPException):
        raise ValueError('release_download_unavailable') from None
    finally:
        temporary.unlink(missing_ok=True)


def download_release(delivery,configuration,folder,*,generation,software_root,state=None,session=None,
                     clock=time.time,free_space=shutil.disk_usage,pace=None,renew=None):
    """Configuration and watermark come from root-owned local state, never the delivery."""
    delivery_header(delivery,generation,clock)
    root=plain(Path(software_root)).resolve(strict=True)
    folder=plain(Path(folder)).resolve()
    require(root.is_dir() and folder!=root and folder.is_relative_to(root),'release_cache_scope_invalid')
    # Cache belongs to the software filesystem, never a personal project/disk.
    require(free_space(root).free >= MAX_MANIFEST_ENVELOPE + 3*1024*1024 + 16*1024*1024,
            'disk_space_insufficient')
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(folder.stat().st_dev==root.stat().st_dev,'release_cache_scope_invalid')
    own=session is None
    if own:session=DirectSession()
    try:
        grants=delivery
        def locator(kind,key=None):
            nonlocal grants
            if grants['expiresAt']-clock()<30 and renew is not None:
                grants=renew_delivery(delivery,renew(),generation,clock)
            require(clock()<grants['expiresAt'], 'release_delivery_expired')
            return grants[kind]['url'] if key is None else grants[kind][key]['url']
        metadata={}
        for kind,prefix in [('manifest','manifests'),('keyring','keyrings')]:
            entry=delivery[kind];fields(entry,['url','sha256'])
            sha=entry['sha256'];require(isinstance(sha,str) and re.fullmatch('[a-f0-9]{64}',sha),'release_delivery_invalid')
            name=prefix+'/'+sha+'.json';checked_url(entry['url'],name)
            file=plain(folder/(sha+'.json'))
            fetch_to(locator(kind),file,MAX_MANIFEST_ENVELOPE if kind=='manifest' else 3*1024*1024,sha,session=session,pace=pace)
            metadata[kind]=file.read_bytes()
        manifest,trust=verify_release(metadata['manifest'],metadata['keyring'],configuration['trustAnchor'],configuration['node'],
            channel=configuration['channel'],base=configuration['base'],state=state)
        require(manifest['releaseId']==delivery['releaseId'] and trust['manifestSha256']==delivery['manifestSha256'],
                'release_assignment_mismatch')
        entries=delivery['artifacts']
        require(isinstance(entries,dict) and set(entries)=={c['id'] for c in manifest['components']},'release_artifacts_invalid')
        paths={};pending=[]
        for c in manifest['components']:
            a=c['artifact'];entry=entries[c['id']];fields(entry,['url','sha256','bytes'])
            require(entry['sha256']==a['sha256'] and entry['bytes']==a['bytes'] and type(entry['bytes']) is int,
                    'release_artifacts_invalid')
            checked_url(entry['url'],'artifacts/'+a['sha256'])
            path=plain(folder/(a['sha256']+'.artifact'))
            # A persisted cache is reusable only after checking its actual bytes.
            valid=path.is_file() and path.stat().st_size==a['bytes']
            if valid:
                with path.open('rb') as stream:valid=hashlib.file_digest(stream,'sha256').hexdigest()==a['sha256']
            paths[c['id']]=path
            if not valid:pending.append((c['id'],path,a))
        # Existing cache/current/previous software already occupies real disk
        # space. Add only missing archives, and retain space for safe activation.
        remaining=sum(a['bytes'] for _,_,a in pending)
        reserve=software_space(manifest)
        require(free_space(root).free>=remaining+reserve,'disk_space_insufficient')
        for component_id,path,a in pending:
            require(free_space(root).free>=remaining+reserve,'disk_space_insufficient')
            fetch_to(locator('artifacts',component_id),path,a['bytes'],a['sha256'],session=session,exact=a['bytes'],pace=pace)
            remaining-=a['bytes']
        return metadata['manifest'],metadata['keyring'],paths,trust
    finally:
        if own:session.close()


def cached_release(pointer,configuration,folder,*,software_root,state=None):
    """Verify an assigned prepared release using local bytes only; never fetch.

    Pointer and paths are supplied by the controller, not a user or guest report.
    Cached metadata and every artifact are rechecked before installation begins.
    """
    required=['releaseId','highestSequence','manifestSha256','manifestBlob','keyringBlobSha256']
    fields(pointer,required+['keyringVersion','keyringSha256'],required)
    require('keyringVersion' not in pointer or type(pointer['keyringVersion']) is int and pointer['keyringVersion']>0,
            'release_assignment_invalid')
    for key in ('manifestSha256','keyringBlobSha256'):
        require(isinstance(pointer[key],str) and re.fullmatch('[a-f0-9]{64}',pointer[key]),'release_assignment_invalid')
    require(isinstance(pointer['manifestBlob'],str)
            and re.fullmatch(r'manifests/[a-f0-9]{64}\.json',pointer['manifestBlob'])
            and type(pointer['highestSequence']) is int and pointer['highestSequence']>0,
            'release_assignment_invalid')
    root=plain(Path(software_root)).resolve(strict=True)
    folder=plain(Path(folder)).resolve(strict=True)
    require(root.is_dir() and folder.is_dir() and folder!=root and folder.is_relative_to(root)
            and folder.stat().st_dev==root.stat().st_dev,'release_cache_scope_invalid')
    def metadata(sha,limit):
        path=plain(folder/(sha+'.json'))
        require(path.is_file() and path.stat().st_size<=limit,'release_cache_incomplete')
        raw=path.read_bytes()
        require(hashlib.sha256(raw).hexdigest()==sha,'release_cache_hash_mismatch')
        return raw
    raw=metadata(pointer['manifestBlob'][10:-5],MAX_MANIFEST_ENVELOPE)
    ring=metadata(pointer['keyringBlobSha256'],3*1024*1024)
    manifest,trust=verify_release(raw,ring,configuration['trustAnchor'],configuration['node'],
        channel=configuration['channel'],base=configuration['base'],state=state)
    require(manifest['releaseId']==pointer['releaseId'] and trust['manifestSha256']==pointer['manifestSha256']
            and trust['highestSequence']==pointer['highestSequence']
            and all(pointer[key]==trust[key] for key in ('keyringVersion','keyringSha256') if key in pointer),
            'release_assignment_mismatch')
    paths={}
    for component in manifest['components']:
        artifact=component['artifact'];path=plain(folder/(artifact['sha256']+'.artifact'))
        require(path.is_file() and path.stat().st_size==artifact['bytes'],'release_cache_incomplete')
        with path.open('rb') as stream:
            require(hashlib.file_digest(stream,'sha256').hexdigest()==artifact['sha256'],'release_cache_hash_mismatch')
        paths[component['id']]=path
    return raw,ring,paths,trust
