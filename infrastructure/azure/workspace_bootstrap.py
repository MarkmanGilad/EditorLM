"""Build private new-VM bootstrap commands; credentials cross Azure encrypted."""
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
from uuid import UUID

MAX_OVERLAY_BYTES = 2 * 1024 * 1024


def initial_script(assets: Path, overlay_hash: str, download_nonce: str, *,
                   control_origin='https://cloud.editorlm.com', restore_record=None, disk_record=None,
                   defer_signed_release=False):
    from workspace_target import TARGETS
    if control_origin not in {value.control_origin for value in TARGETS.values()}:
        raise ValueError('workspace_target_invalid')
    if restore_record is not None and disk_record is not None:
        raise ValueError('workspace_disk_binding_invalid')
    record = restore_record if restore_record is not None else disk_record
    if type(defer_signed_release) is not bool or defer_signed_release and record is None:
        raise ValueError('workspace_target_invalid')
    if record is not None and control_origin != TARGETS['dedicated-test'].control_origin:
        raise ValueError('workspace_target_invalid')
    archive = (assets / 'workspace-overlay.tar.gz').read_bytes()
    if len(archive) > MAX_OVERLAY_BYTES or hashlib.sha256(archive).hexdigest() != overlay_hash:
        raise ValueError('workspace_overlay_invalid')
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', download_nonce):
        raise ValueError('workspace_download_invalid')
    installer = (assets / 'install-workspace-overlay.sh').read_text(encoding='utf-8')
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
    if record is not None:
        from workspace_rebuild import disk_binding_script
        original = 'test -z "$(find /srv/editorlm/user/Documents -mindepth 1 -maxdepth 1 -print -quit)"\nsystemctl stop editorlm-editor'
        # Only fresh/restoring instances enter this path. The owning durable
        # bootstrap operation must prevent rerunning it on an active workspace.
        replacement = 'systemctl stop editorlm-editor editorlm-agent\n' + disk_binding_script(record,
            restore=restore_record is not None, trial_origin=defer_signed_release and restore_record is None)
        if original not in script:
            raise ValueError('workspace_bootstrap_contract_invalid')
        script = script.replace(original, replacement, 1)
    if defer_signed_release:
        from workspace_billing_guest import admission_script
        script = _defer_overlay_steps(script)
        script = script.replace('test -f /opt/editorlm/asset-manifest.json\n',
                                'test -f /opt/editorlm/asset-manifest.json\n' + admission_script(), 1)
        # A warm standby may already hold exactly these generic steps. Skip
        # them only when its marker and every overlay file hash still match.
        script = _skip_prepared_overlay(script, overlay_hash, download_nonce)
    elif restore_record is not None:
        # Preserve the parallel Azure gate: an updated persisted release must
        # use its trusted installer before registering the baked baseline.
        release_guard = '''python3 - <<'EDITORLM_RELEASE_GUARD'
import json,pathlib
p=pathlib.Path('/srv/editorlm/.editorlm-system/releases/watermark.json')
assert not p.is_symlink()
assert not p.exists() or json.loads(p.read_text()).get('highestSequence',0)==0, 'signed_release_restore_required'
EDITORLM_RELEASE_GUARD
'''
        script = script.replace('ARCHIVE=/root/editorlm-controller-overlay.tar.gz',
                                release_guard + 'ARCHIVE=/root/editorlm-controller-overlay.tar.gz', 1)
    return script


OVERLAY_MARKER = '/opt/editorlm/.editorlm-overlay-prepared.json'
_OVERLAY_START = 'ARCHIVE=/root/editorlm-controller-overlay.tar.gz\n'
_OVERLAY_END = 'openssl genpkey'
_ARCHIVE_CHECK = re.compile(r"""test "\$\(sha256sum "\$ARCHIVE" \| cut -d' ' -f1\)" = '([a-f0-9]{64})'""")


def _defer_overlay_steps(script):
    from workspace_bootstrap_browser import script as browser_script
    anchor = '/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-folder-picker.cjs /opt/editorlm/code-server/lib/vscode /opt/editorlm\n'
    if script.count(anchor) != 1:
        raise ValueError('workspace_browser_bootstrap_contract_invalid')
    # Dedicated fresh/restoring instances only, with services already fenced.
    # Legacy extraction and active personal workspaces never enter this path.
    # An active generation pins its overlay. Older pinned archives may not
    # contain the current browser installer, so deliver its complete helper
    # set from the verified controller in a protected temporary directory.
    # This installer includes the folder picker. Running the pinned overlay's
    # older picker first can invalidate a warm VM's verified browser receipt.
    script = script.replace(anchor, browser_script(), 1)
    # Do not register image extensions over a retained signed release.
    # The assigned installer initializes fresh profiles only after signature
    # verification and handles retained registrations itself.
    script = script.replace('python3 /opt/editorlm/provision/profile.py\n', '')
    script = script.replace('python3 /opt/editorlm/provision/install-cloud-codex-update.py\n', '')
    return script.replace('bash /opt/editorlm/provision/install-cloud-html-preview.sh\n', '')


def _overlay_region(script, overlay_hash, download_nonce):
    """The user-independent overlay steps, and the marker that proves them.

    Everything in this region writes only /opt/editorlm and system units, never
    the personal disk, and depends on no user, so a standby may run it early.
    """
    if script.count(_OVERLAY_START) != 1 or script.count(_OVERLAY_END) != 1:
        raise ValueError('workspace_bootstrap_contract_invalid')
    start = script.index(_OVERLAY_START) + len(_OVERLAY_START)
    end = script.index(_OVERLAY_END)
    region = script[start:end]
    if not start < end or _ARCHIVE_CHECK.findall(region) != [overlay_hash] or '/srv/editorlm' in region:
        raise ValueError('workspace_bootstrap_contract_invalid')
    # The marker binds the overlay bytes and the exact steps, including the
    # current browser helper hashes, never the single-use download grant.
    steps = region.replace(download_nonce, '__NONCE__')
    marker = {'schemaVersion': 1, 'overlaySha256': overlay_hash,
              'stepsSha256': hashlib.sha256(steps.encode()).hexdigest(), 'state': 'prepared'}
    return start, end, region, marker


def prepared_overlay_check(marker):
    """A shell condition: true only if this machine holds exactly these steps."""
    expected = base64.b64encode(json.dumps(marker, sort_keys=True).encode()).decode()
    return ("python3 -I -B - <<'EDITORLM_OVERLAY_CHECK'\n"
            "import base64,hashlib,json,pathlib,stat,sys\n"
            "root=pathlib.Path('/opt/editorlm')\n"
            "try:\n"
            " path=pathlib.Path('" + OVERLAY_MARKER + "')\n"
            " value=path.lstat()\n"
            " assert stat.S_ISREG(value.st_mode) and value.st_uid==0 and value.st_mode&0o022==0\n"
            " assert json.loads(path.read_text())==json.loads(base64.b64decode('" + expected + "'))\n"
            " entries=json.loads((root/'overlay-manifest.json').read_text())\n"
            " base={item['path']:item for item in json.loads((root/'asset-manifest.json').read_text())}\n"
            " assert isinstance(entries,list) and entries\n"
            " for item in entries:\n"
            "  assert hashlib.sha256((root/item['path']).read_bytes()).hexdigest()==item['sha256']\n"
            "  assert base.get(item['path'])==item\n"
            " for name in ('editor','agent'):\n"
            "  assert (root/'provision'/(name+'.service')).read_bytes()==pathlib.Path('/etc/systemd/system/editorlm-'+name+'.service').read_bytes()\n"
            " import subprocess\n"
            " assert '2.36.7' in subprocess.run(['/usr/local/bin/coder','version'],capture_output=True,text=True,timeout=20,check=True).stdout.splitlines()[0]\n"
            "except Exception:\n"
            " sys.exit(1)\n"
            "EDITORLM_OVERLAY_CHECK\n")


def _skip_prepared_overlay(script, overlay_hash, download_nonce):
    try:
        start, end, region, marker = _overlay_region(script, overlay_hash, download_nonce)
    except ValueError:
        return script  # Unrecognized steps: always perform them, as before.
    return (script[:start] + 'if ' + prepared_overlay_check(marker) + 'then\n'
            'echo EDITORLM_OVERLAY_PREPARED\nelse\n' + region + 'fi\n' + script[end:])


def warm_overlay_script(assets, overlay_hash, download_nonce, *, control_origin):
    """Apply the generic overlay steps to an anonymous standby, then mark them.

    Failure never blocks readiness: without a valid marker, bootstrap performs
    the same steps at assignment, exactly as before.
    """
    from workspace_target import TARGETS
    if control_origin != TARGETS['dedicated-test'].control_origin:
        raise ValueError('workspace_target_invalid')
    script = _defer_overlay_steps(initial_script(assets, overlay_hash, download_nonce, control_origin=control_origin))
    _, _, region, marker = _overlay_region(script, overlay_hash, download_nonce)
    encoded = base64.b64encode(json.dumps(marker, sort_keys=True).encode()).decode()
    body = ('set -eu\numask 077\nrm -f ' + OVERLAY_MARKER + '\n' + _OVERLAY_START + region + 'rm -f "$ARCHIVE"\n'
            "python3 -I -B - <<'EDITORLM_OVERLAY_MARK'\n"
            "import base64,os\n"
            "path='" + OVERLAY_MARKER + "'\n"
            "with open(path+'.new','wb') as stream:\n"
            " stream.write(base64.b64decode('" + encoded + "'));stream.flush();os.fsync(stream.fileno())\n"
            "os.chmod(path+'.new',0o644);os.replace(path+'.new',path)\n"
            "EDITORLM_OVERLAY_MARK\n")
    if 'EDITORLM_WARM_OVERLAY_SCRIPT' in body:
        raise ValueError('workspace_bootstrap_contract_invalid')
    check = prepared_overlay_check(marker)
    return ('WARM_OVERLAY=$(mktemp /run/editorlm-warm-overlay.XXXXXXXX)\n'
            'cat > "$WARM_OVERLAY" <<\'EDITORLM_WARM_OVERLAY_SCRIPT\'\n' + body + 'EDITORLM_WARM_OVERLAY_SCRIPT\n'
            'if ' + check + 'then\n echo EDITORLM_WARM_OVERLAY=present\n'
            'elif bash "$WARM_OVERLAY" >/dev/null 2>&1 && ' + check + 'then\n echo EDITORLM_WARM_OVERLAY=prepared\n'
            'else\n echo EDITORLM_WARM_OVERLAY=failed\nfi\n'
            'rm -f "$WARM_OVERLAY"\n')

def encrypted_credentials(public_output, user_id, agent_token, bridge_key, *, openssl='openssl'):
    user_id = str(UUID(user_id))
    if not re.fullmatch(r'[A-Za-z0-9_-]{20,256}', agent_token) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', bridge_key):
        raise ValueError('workspace_credential_invalid')
    keys = re.findall(r'-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----', public_output)
    if len(keys) != 1:
        raise ValueError('workspace_transfer_key_unavailable')
    payload = json.dumps({'userId': user_id, 'agentToken': agent_token, 'key': bridge_key}).encode()
    if len(payload) > 318:
        raise ValueError('workspace_credential_size_invalid')
    # Close the public-key file before the child process opens it (Windows
    # forbids reopening the default NamedTemporaryFile handle).
    with tempfile.TemporaryDirectory(prefix='editorlm-bootstrap-key-') as folder:
        public = Path(folder) / 'public.pem'
        public.write_text(keys[0], encoding='ascii'); public.chmod(0o600)
        result = subprocess.run([openssl, 'pkeyutl', '-encrypt', '-pubin', '-inkey', str(public),
            '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256'], input=payload, capture_output=True)
    if result.returncode:
        raise ValueError('workspace_credential_encryption_failed')
    return base64.b64encode(result.stdout).decode()


def finish_script(cipher, *, control_origin='https://cloud.editorlm.com', account_bridge=True, service_configuration=None, activate=True):
    from workspace_target import TARGETS
    if control_origin not in {value.control_origin for value in TARGETS.values()} or type(account_bridge) is not bool:
        raise ValueError('workspace_target_invalid')
    if control_origin == TARGETS['dedicated-test'].control_origin and account_bridge:
        if service_configuration is None:
            raise ValueError('workspace_account_bootstrap_pending')
        from workspace_billing_guest import configuration_source
        protected_configuration = configuration_source(service_configuration)
    elif service_configuration is not None:
        raise ValueError('workspace_target_invalid')
    if not account_bridge and control_origin != TARGETS['dedicated-test'].control_origin:
        raise ValueError('workspace_target_invalid')
    if not re.fullmatch(r'[A-Za-z0-9+/]{512}', cipher):
        raise ValueError('workspace_cipher_invalid')
    if type(activate) is not bool or not activate and service_configuration is None:
        raise ValueError('workspace_target_invalid')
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
    if service_configuration is not None:
        start = script.index("folder=Path('/etc/editorlm')")
        end = script.index("Path('/root/editorlm-controller-transfer.pem').unlink()", start)
        script = script[:start] + protected_configuration + script[end:]
        # The extension caches its service target for the lifetime of a process.
        # It must be stopped before installing the marker and restarted only
        # after every file is durable. The caller owns the bootstrap fence.
        script = script.replace("python3 - <<'PY'", "systemctl stop editorlm-editor editorlm-agent\npython3 - <<'PY'", 1)
    if not activate:
        # Durable credit bootstrap retains the transfer key for exact replay
        # until configuration has a receipt. Software verification and service
        # activation are later, separate steps owned by the same coordinator.
        script = script.replace("Path('/root/editorlm-controller-transfer.pem').unlink()\n", '')
        script = script[:script.index('systemctl enable --now')] + "printf 'EDITORLM_WORKSPACE_CONFIGURED\\n'\n"
    return script
