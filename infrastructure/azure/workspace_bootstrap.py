"""Build private new-VM bootstrap commands; credentials cross Azure encrypted."""
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
from uuid import UUID


def initial_script(assets: Path, overlay_hash: str, download_nonce: str, *, control_origin='https://cloud.editorlm.com', restore_record=None):
    from workspace_target import TARGETS
    if control_origin not in {v.control_origin for v in TARGETS.values()}:
        raise ValueError('workspace_target_invalid')
    archive = (assets / 'workspace-overlay.tar.gz').read_bytes()
    if len(archive) > 600_000 or hashlib.sha256(archive).hexdigest() != overlay_hash:
        raise ValueError('workspace_overlay_invalid')
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', download_nonce):
        raise ValueError('workspace_download_invalid')
    installer = (assets / 'install-workspace-overlay.sh').read_text()
    # Reuse the verified extraction/asset-registration contract, without a SAS URL.
    start = installer.index('python3 - "$ARCHIVE"')
    end = installer.index('# Coder is fixed', start)
    extraction = installer[start:end]
    script = '''set -eu
umask 077
test "$(id -u)" = 0
test -f /opt/editorlm/asset-manifest.json
test -z "$(find /srv/editorlm/user/Documents -mindepth 1 -maxdepth 1 -print -quit)"
systemctl stop editorlm-editor
ARCHIVE=/root/editorlm-controller-overlay.tar.gz
curl --fail --silent --show-error --proto '=https' --max-time 300 -H 'Authorization: Bearer __NONCE__' -o "$ARCHIVE" https://cloud.editorlm.com/api/editorlm/workspace/assets
test "$(sha256sum "$ARCHIVE" | cut -d' ' -f1)" = '__HASH__'
__EXTRACTION__
if ! test -x /usr/local/bin/coder; then
    PACKAGE=$(mktemp -d /root/editorlm-coder.XXXXXXXX)
    curl --fail --silent --show-error --location --max-time 300 -o "$PACKAGE/coder.tar.gz" https://github.com/coder/coder/releases/download/v2.36.7/coder_2.36.7_linux_amd64.tar.gz
    test "$(sha256sum "$PACKAGE/coder.tar.gz" | cut -d' ' -f1)" = 0bdf09731e36174a27db6e09df5345fd1aad13a3a35df9593ba211594f2ff1d1
    tar -xzf "$PACKAGE/coder.tar.gz" -C "$PACKAGE"
    install -m 0755 "$PACKAGE/coder" /usr/local/bin/coder
    case "$(realpath "$PACKAGE")" in /root/editorlm-coder.*) rm -rf -- "$PACKAGE";; *) exit 1;; esac
fi
test "$(/usr/local/bin/coder version | head -n 1 | grep -c '2.36.7')" = 1
python3 /opt/editorlm/provision/profile.py
bash /opt/editorlm/provision/install-cloud-html-preview.sh
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out /root/editorlm-controller-transfer.pem 2>/dev/null
openssl pkey -in /root/editorlm-controller-transfer.pem -pubout
rm -f "$ARCHIVE"
'''.replace('__NONCE__', download_nonce).replace('__HASH__', overlay_hash).replace('__EXTRACTION__', extraction).replace('https://cloud.editorlm.com', control_origin)
    if restore_record is not None:
        from workspace_rebuild import disk_binding_script
        guard = 'test -z "$(find /srv/editorlm/user/Documents -mindepth 1 -maxdepth 1 -print -quit)"'
        # Preserve all user content; replace the fresh-disk condition only with
        # a stronger identity-bound retained-disk check, never with no check.
        script = script.replace(guard, disk_binding_script(restore_record, restore=True))
        # A newer signed release must be restored through the retained-trust
        # installer before profile registration or editor startup. Until that
        # broker/bootstrap hook is connected, fail closed rather than opening
        # the baked baseline against a newer persisted software registration.
        release_guard = '''python3 - <<'EDITORLM_RELEASE_GUARD'
import json,pathlib
p=pathlib.Path('/srv/editorlm/.editorlm-system/releases/watermark.json')
assert not p.is_symlink()
assert not p.exists() or json.loads(p.read_text()).get('highestSequence',0)==0, 'signed_release_restore_required'
EDITORLM_RELEASE_GUARD
'''
        script = script.replace('ARCHIVE=/root/editorlm-controller-overlay.tar.gz',
                                release_guard + 'ARCHIVE=/root/editorlm-controller-overlay.tar.gz')
    return script


def encrypted_credentials(public_output, user_id, agent_token, bridge_key):
    user_id = str(UUID(user_id))
    if not re.fullmatch(r'[A-Za-z0-9_-]{20,256}', agent_token) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', bridge_key):
        raise ValueError('workspace_credential_invalid')
    keys = re.findall(r'-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----', public_output)
    if len(keys) != 1:
        raise ValueError('workspace_transfer_key_unavailable')
    payload = json.dumps({'userId': user_id, 'agentToken': agent_token, 'key': bridge_key}).encode()
    if len(payload) > 318:
        raise ValueError('workspace_credential_size_invalid')
    with tempfile.NamedTemporaryFile() as public:
        public.write(keys[0].encode()); public.flush()
        result = subprocess.run(['openssl', 'pkeyutl', '-encrypt', '-pubin', '-inkey', public.name,
            '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256'], input=payload, capture_output=True)
    if result.returncode:
        raise ValueError('workspace_credential_encryption_failed')
    return base64.b64encode(result.stdout).decode()


def finish_script(cipher, *, control_origin='https://cloud.editorlm.com', account_bridge=True):
    from workspace_target import TARGETS
    if control_origin not in {v.control_origin for v in TARGETS.values()}:
        raise ValueError('workspace_target_invalid')
    if not re.fullmatch(r'[A-Za-z0-9+/]{512}', cipher):
        raise ValueError('workspace_cipher_invalid')
    from workspace_lifecycle import install_guard_script
    script = install_guard_script(control_origin=control_origin) + '''set -eu
umask 077
python3 - <<'PY'
import base64,hashlib,json,os,pwd,re,subprocess
from pathlib import Path
from uuid import UUID
os.umask(0o077)
r=subprocess.run(['openssl','pkeyutl','-decrypt','-inkey','/root/editorlm-controller-transfer.pem','-pkeyopt','rsa_padding_mode:oaep','-pkeyopt','rsa_oaep_md:sha256'],input=base64.b64decode('__CIPHER__'),capture_output=True,check=True)
v=json.loads(r.stdout);assert str(UUID(v['userId']))==v['userId']
assert re.fullmatch(r'[A-Za-z0-9_-]{20,256}',v['agentToken'])
assert re.fullmatch(r'[A-Za-z0-9_-]{43}',v['key'])
folder=Path('/etc/editorlm');folder.mkdir(mode=0o750,exist_ok=True)
gid=pwd.getpwnam('editorlm').pw_gid
os.chown(folder,0,gid);folder.chmod(0o750)
binding=folder/'account-bridge.json'
if binding.exists():
 old=json.loads(binding.read_text());assert old=={'userId':v['userId'],'key':v['key']}
else:
 with binding.open('x') as f:json.dump({'userId':v['userId'],'key':v['key']},f)
os.chown(binding,0,gid);binding.chmod(0o640)
env=folder/'agent.env'
env.write_text('CODER_AGENT_URL=https://cloud.editorlm.com\\nCODER_AGENT_TOKEN='+v['agentToken']+'\\n')
os.chown(env,0,gid);env.chmod(0o640)
Path('/root/editorlm-controller-transfer.pem').unlink()
PY
systemctl daemon-reload
systemctl enable --now editorlm-editor editorlm-agent
systemctl is-active --quiet editorlm-editor editorlm-agent
for attempt in $(seq 1 30); do
    curl --fail --silent --max-time 3 http://127.0.0.1:8080/healthz >/dev/null 2>&1 && break
    sleep 2
done
curl --fail --silent --max-time 10 http://127.0.0.1:8080/healthz >/dev/null
printf 'EDITORLM_WORKSPACE_BOOTSTRAP_READY\\n'
'''.replace('__CIPHER__', cipher).replace('https://cloud.editorlm.com', control_origin)
    if not account_bridge:
        start = script.index("binding=folder/'account-bridge.json'")
        end = script.index("env=folder/'agent.env'", start)
        script = script[:start] + "assert not (folder/'account-bridge.json').exists()\n" + script[end:]
        script = script.replace("env=folder/'agent.env'", "deployment=folder/'deployment.json'\nassert not deployment.is_symlink()\ndeployment.write_text(json.dumps({'target':'dedicated-test'}))\nos.chown(deployment,0,gid);deployment.chmod(0o640)\nenv=folder/'agent.env'")
    return script
