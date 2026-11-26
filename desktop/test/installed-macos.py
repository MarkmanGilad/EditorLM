"""Exercise the per-user installer on a disposable Apple Silicon CI runner."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import time
from urllib.request import urlopen

packages = list(Path(sys.argv[1]).glob("EditorLM-Setup-*.pkg"))
if len(packages) != 1 or os.geteuid() == 0:
    raise RuntimeError("Expected one installer and a non-root test account")
app = Path.home() / "Applications/EditorLM.app"
if app.exists():
    raise RuntimeError("Expected a clean CI profile")
subprocess.run(["installer","-pkg",packages[0],"-target","CurrentUserHomeDirectory"],check=True)
info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
installed_icon = app / "Contents/Resources" / info["CFBundleIconFile"]
approved_icon = Path(__file__).resolve().parents[1] / "icons/editorlm.icns"
if installed_icon.read_bytes() != approved_icon.read_bytes():
    raise RuntimeError("Installed application icon differs from the approved artwork")
subprocess.run(["codesign","--verify","--deep","--strict",app],check=True)
runtime = app / "Contents/Resources/app/editorlm-runtime"
for args in ([runtime/"python/bin/python3","-I","-c","import pypdf,pypdfium2,openpyxl,docx,pptx,PIL"],
             [runtime/"node/node","-e","require('node:sqlite')"],[runtime/"pandoc/pandoc","--version"],
             [runtime/"office/LibreOffice.app/Contents/MacOS/soffice","--version"]):
    subprocess.run(args,check=True,timeout=60)
subprocess.run([runtime/"python/bin/python3","-I",Path(__file__).with_name("document-runtime.py"),runtime],check=True,timeout=180)
subprocess.run(["open","-a",app,"--args","--remote-debugging-port=19248","--disable-extensions"],check=True,timeout=30)
for attempt in range(90):
    try:
        with urlopen("http://127.0.0.1:19248/json/list",timeout=2) as r:
            urls = [page["url"] for page in json.load(r)]
    except OSError:
        time.sleep(1)
        continue
    if any("workbench.html" in url for url in urls):
        raise RuntimeError("Workbench opened before entitlement")
    if any(url.endswith("/account.html") for url in urls):
        print("Per-user installation, bundled tools, signature and initial account screen verified",flush=True)
        break
    time.sleep(1)
else:
    raise RuntimeError("Installed application did not reach the account screen")
