#!/usr/bin/python3
"""Operator-assisted DNS challenge; no Azure credentials are stored on the VM."""
import json
import os
from pathlib import Path
import time

root = Path('/root/editorlm-certificate')
domain = os.environ['CERTBOT_DOMAIN'].removeprefix('*.')
validation = os.environ['CERTBOT_VALIDATION']
if domain != 'workspaces.editorlm.com':
    raise SystemExit('Unexpected certificate domain')
root.mkdir(mode=0o700, exist_ok=True)
(root / 'ready').unlink(missing_ok=True)
(root / 'challenge.json').write_text(json.dumps({'domain': domain, 'validation': validation}))
for _ in range(180):
    if (root / 'ready').exists() and (root / 'ready').read_text().strip() == validation:
        raise SystemExit(0)
    time.sleep(5)
raise SystemExit('Operator DNS confirmation timed out')
