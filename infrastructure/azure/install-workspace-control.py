"""Operator installation: verify assets, seed known bindings, expose only JWT gate."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

from workspace_control import Coder, Azure, SCOPE, checked_configuration, checked_uuid
from workspace_nginx import transfer_configuration


def install():
    assert os.getuid() == 0
    assert subprocess.check_output(['hostname'], text=True).strip() == 'editorlm-control'
    os.umask(0o077)
    source = Path('/opt/editorlm-control')
    incoming = Path('/root/editorlm-workspace-operator-settings.json')
    assert not incoming.is_symlink() and incoming.stat().st_uid == 0 and incoming.stat().st_mode & 0o777 == 0o600
    settings = json.loads(incoming.read_text())
    receipt = json.loads((source / 'source-receipt.json').read_text())
    for name, digest in receipt.items():
        path = source / name
        assert not path.is_symlink() and hashlib.sha256(path.read_bytes()).hexdigest() == digest
    coder = Coder()
    organizations = coder.call('GET', '/users/me/organizations')
    assert len(organizations) == 1
    templates = coder.call('GET', '/organizations/' + organizations[0]['id'] + '/templates')
    templates = [item for item in templates if item['name'] == 'editorlm-ready']
    assert len(templates) == 1
    azure = Azure()
    records = settings['existingBindings']
    assert isinstance(records, list) and 1 <= len(records) <= 50
    status, _, vm = azure.vm(records[0]['vmName'])
    assert status == 200
    config = {'allowedEmails': settings['allowedEmails'],
              'publishableKey': 'sb_publishable_Cyqd-_h8l7EinwrpbpiTLw_-nSh8OTW',
              'imageVersionId': SCOPE + '/providers/Microsoft.Compute/galleries/editorlmGallery/images/editorlmWorkspace/versions/2.6.48',
              'sshPublicKey': vm['properties']['osProfile']['linuxConfiguration']['ssh']['publicKeys'][0]['keyData'],
              'templateId': templates[0]['id'], 'overlayHash': receipt['assets/workspace-overlay.tar.gz'],
              'assets': str(source / 'assets')}
    checked_configuration(config)
    folder = Path('/etc/editorlm-control'); folder.mkdir(mode=0o700, exist_ok=True)
    path = folder / 'controller.json'
    if path.exists():
        assert json.loads(path.read_text()) == config, 'Existing operator configuration requires review'
    else:
        path.write_text(json.dumps(config)); path.chmod(0o600)
    root = Path('/srv/editorlm/control-workspaces'); root.mkdir(mode=0o700, exist_ok=True)
    for record in records:
        checked_uuid(record['userId']); checked_uuid(record['workspaceId'])
        assert record['email'] in settings['allowedEmails']
        assert record['vmName'] == 'editorlm-ws-' + record['workspaceId'][:8]
        record.update(status='ready', bootstrapped=True, checkedAt=0)
        status, _, existing = azure.vm(record['vmName'])
        assert status == 200 and existing['tags']['workspaceId'] == record['workspaceId']
        assert not existing.get('identity')
        path = root / (record['userId'] + '.json')
        if not path.exists():
            path.write_text(json.dumps(record)); path.chmod(0o600)
    shutil.copy2(source / 'workspace-control.service', '/etc/systemd/system/editorlm-workspace-control.service')
    Path('/etc/systemd/system/editorlm-workspace-control.service').chmod(0o644)
    subprocess.run(['systemctl', 'daemon-reload'], check=True)
    subprocess.run(['systemctl', 'enable', '--now', 'editorlm-workspace-control'], check=True)
    subprocess.run(['systemctl', 'is-active', '--quiet', 'editorlm-workspace-control'], check=True)
    nginx = Path('/etc/nginx/sites-available/editorlm')
    original = nginx.read_text()
    assert '# editorlm-authenticated-cloud' in original
    if '# editorlm-workspace-api' not in original:
        ssl = original.index('listen 443 ssl;')
        host = original.index('server_name cloud.editorlm.com;', ssl)
        position = original.index('    location / {', host)
        location = '''    # editorlm-workspace-api
    location = /api/editorlm/workspace {
        limit_req zone=editorlm_workspace_api burst=40 nodelay;
        client_max_body_size 4k;
        proxy_pass http://127.0.0.1:3901;
        proxy_http_version 1.1;
        proxy_connect_timeout 5s;
        proxy_read_timeout 35s;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
    location = /api/editorlm/workspace/assets {
        limit_req zone=editorlm_workspace_api burst=10 nodelay;
        access_log off;
        proxy_pass http://127.0.0.1:3901;
        proxy_http_version 1.1;
        proxy_read_timeout 60s;
        proxy_set_header Host $host;
    }
'''
        updated = 'limit_req_zone $binary_remote_addr zone=editorlm_workspace_api:1m rate=10r/s;\n' + original[:position] + location + original[position:]
        backup = nginx.with_name('editorlm.before-workspace-api')
        if not backup.exists():
            backup.write_text(original); backup.chmod(0o600)
        nginx.write_text(updated)
        if subprocess.run(['nginx', '-t'], capture_output=True).returncode:
            nginx.write_text(original)
            raise RuntimeError('Nginx workspace gate syntax failed; previous configuration retained')
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
    install_transfer_route()
    print('EDITORLM_WORKSPACE_CONTROL_READY: existing bindings preserved; verified account endpoint active.')


def install_transfer_route():
    """Explicit route-only rollout; does not recreate bindings or controller settings."""
    assert os.getuid() == 0
    assert subprocess.check_output(['hostname'], text=True).strip() == 'editorlm-control'
    nginx = Path('/etc/nginx/sites-available/editorlm')
    original = nginx.read_text()
    updated = transfer_configuration(original)
    if updated != original:
        backup = nginx.with_name('editorlm.before-transfer-api')
        if not backup.exists():
            backup.write_text(original); backup.chmod(0o600)
        nginx.write_text(updated)
        if subprocess.run(['nginx', '-t'], capture_output=True).returncode:
            nginx.write_text(original)
            raise RuntimeError('Nginx transfer gate syntax failed; previous configuration retained')
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--transfers-only', action='store_true')
    args = parser.parse_args()
    install_transfer_route() if args.transfers_only else install()
