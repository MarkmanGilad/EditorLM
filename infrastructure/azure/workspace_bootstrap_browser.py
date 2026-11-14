"""Deliver current browser hooks without replacing pinned bootstrap assets."""
import base64
import json
from pathlib import Path

from workspace_installer_delivery import GUEST, bundle


HELPERS = (
    'install-cloud-idle-browser.cjs', 'cloud-idle-activity.cjs', 'cloud_markdown_preview.py',
    'cloud-folder-picker.cjs', 'cloud-documents-trust.cjs',
    'cloud-project-titlebar.cjs', 'cloud-source-hover.cjs', 'cloud-source-spinner.cjs',
)


def script():
    installer, hashes = bundle(Path(__file__).parent, HELPERS)
    encoded = base64.b64encode(json.dumps({'installer': installer, 'hashes': hashes}).encode()).decode()
    execute = (
        "subprocess.run(['/opt/editorlm/code-server/lib/node',str(root/'install-cloud-idle-browser.cjs'),"
        "'--install','/opt/editorlm'],check=True)\n "
        "subprocess.run(['/opt/editorlm/code-server/lib/node',str(root/'install-cloud-idle-browser.cjs'),"
        "'--verify','/opt/editorlm'],check=True)\n "
        "subprocess.run([sys.executable,str(root/'cloud_markdown_preview.py')],check=True)"
    )
    return ("python3 - <<'EDITORLM_BOOTSTRAP_BROWSER'\n"
            "import base64,hashlib,json,os,pathlib,subprocess,sys\n"
            "payload=json.loads(base64.b64decode('" + encoded + "'))\n"
            + GUEST.replace('__EXECUTE__', execute)
            + '\nEDITORLM_BOOTSTRAP_BROWSER\n')
