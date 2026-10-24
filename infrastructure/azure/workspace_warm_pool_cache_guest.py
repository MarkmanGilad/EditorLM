"""Cache signed software on an anonymous OS disk; never initialize a user home."""
import os
from pathlib import Path
import signal
import stat
import urllib.request
import json
import subprocess
import re

from cloud_release_contract import ReleaseError, require
from cloud_release_download import cached_release, download_release, DownloadPacer
from cloud_release_installer import locked
from workspace_warm_pool_identity import matches_identity


def anonymous(expected):
    require(os.geteuid()==0, 'warm_cache_root_required')
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request=urllib.request.Request('http://169.254.169.254/metadata/instance?api-version=2021-02-01',headers={'Metadata':'true'})
    with opener.open(request,timeout=5) as response:actual=json.load(response)['compute']
    require(matches_identity(actual,expected), 'warm_cache_identity_changed')
    require(not os.path.ismount('/srv/editorlm'), 'warm_cache_personal_disk_present')
    for name in ('/dev/disk/azure/scsi1/lun0','/etc/editorlm/agent.env','/etc/editorlm/account-bridge.json',
                 '/run/editorlm-admission/permit','/var/lib/editorlm-warm-assignment/binding.json'):
        require(not os.path.lexists(name), 'warm_cache_owner_present')
    for name in ('/opt/editorlm','/opt/editorlm/code-server/lib/node'):
        path=Path(name)
        for item in (path,*path.parents):
            value=item.lstat()
            require(not stat.S_ISLNK(value.st_mode) and value.st_uid==0 and value.st_mode&0o022==0,
                    'warm_cache_path_unprotected')


def prepare_cache(pointer,configuration,delivery,*,root,identity,session=None,pace=None):
    """The same cache verifier is used again by the normal assigned installer."""
    identity()
    folder=Path(root)/'.release-cache'
    try:
        result=cached_release(pointer,configuration,folder,software_root=root)
    except (ReleaseError, OSError):
        identity()
        download_release(delivery,configuration,folder,generation=1,software_root=root,session=session,pace=pace)
        # A forged delivery cannot choose a different signed release than the
        # immutable operator pointer, even if both signatures are valid.
        result=cached_release(pointer,configuration,folder,software_root=root)
    identity()
    require(result[3]['manifestSha256']==pointer['manifestSha256'], 'warm_cache_release_changed')
    return result[3]


def prepare_guest(payload):
    def timeout(*_):raise TimeoutError('warm_cache_deadline')
    previous=signal.signal(signal.SIGALRM,timeout)
    signal.setitimer(signal.ITIMER_REAL,270)
    try:
        expected=payload['expected']
        identity=lambda:anonymous(expected)
        identity()
        configuration=dict(payload['configuration'],channel='sandbox',node='/opt/editorlm/code-server/lib/node')
        # Only software writes; this lock and the temporary executable
        # bundle are on the anonymous OS filesystem, never personal storage.
        with locked(Path('/run/editorlm-warm-cache')):
            browser = prepare_browser(identity)
            trust=prepare_cache(payload['pointer'],configuration,payload['delivery'],root='/opt/editorlm',
                identity=identity,pace=DownloadPacer())
        return dict(schemaVersion=1,slotId=payload['slotId'],azureVmId=expected['vmId'],
            challenge=payload['challenge'],manifestSha256=trust['manifestSha256'],state='software-cached',
            browserReceiptSha256=browser['receiptSha256'])
    finally:
        signal.setitimer(signal.ITIMER_REAL,0)
        signal.signal(signal.SIGALRM,previous)


def prepare_browser(identity):
    """Complete the static pair only while the machine remains anonymous."""
    helper = Path(__file__).with_name('install-cloud-idle-browser.cjs')
    identity()
    subprocess.run(['/opt/editorlm/code-server/lib/node', str(helper), '--install', '/opt/editorlm'],
                   check=True, capture_output=True, timeout=45)
    identity()
    result = subprocess.run(['/opt/editorlm/code-server/lib/node', str(helper), '--verify', '/opt/editorlm'],
                            check=True, capture_output=True, timeout=15)
    identity()
    require(len(result.stdout) <= 1024, 'warm_browser_receipt_invalid')
    receipt = json.loads(result.stdout)
    require(isinstance(receipt, dict) and set(receipt)=={'schemaVersion','receiptSha256','state'}
            and type(receipt['schemaVersion']) is int and receipt['schemaVersion']==1
            and receipt['state']=='browser-activity-ready' and isinstance(receipt['receiptSha256'],str)
            and re.fullmatch('[a-f0-9]{64}',receipt['receiptSha256']), 'warm_browser_receipt_invalid')
    return receipt
