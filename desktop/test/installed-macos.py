"""Exercise the per-user installer on a disposable Apple Silicon CI runner."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import time
from urllib.request import urlopen

if not os.environ.get("EDITORLM_TEST_REPORT"):
    supervisor = Path(__file__).resolve().parents[2] / "scripts/test-report.cjs"
    sys.exit(subprocess.call(["node", str(supervisor), "installed-macos", sys.executable, *sys.argv]))

packages = list(Path(sys.argv[1]).glob("EditorLM-Setup-*.pkg"))
if len(packages) != 1 or os.geteuid() == 0:
    raise RuntimeError("Expected one installer and a non-root test account")
app = Path.home() / "Applications/EditorLM.app"
if app.exists():
    raise RuntimeError("Expected a clean CI profile")
manifest = app / "Contents/Resources/app/extensions/editorlm/package.json"
candidate_version = json.loads((Path(__file__).resolve().parents[2] / "package.json").read_text())["version"]
settings = Path.home() / "Library/Application Support/EditorLM/User/settings.json"
if len(sys.argv) == 3:
    previous = Path(sys.argv[2])
    subprocess.run(["installer", "-pkg", previous, "-target", "CurrentUserHomeDirectory"], check=True)
    old_version = json.loads(manifest.read_text())["version"]
    if previous.name != f"EditorLM-Setup-{old_version}.pkg" or old_version == candidate_version:
        raise RuntimeError("Previous release identity mismatch")
    settings.parent.mkdir(parents=True, exist_ok=True)
    if settings.exists():
        raise RuntimeError("Expected a disposable test profile")
    settings.write_text('{"editor.fontSize":17}')
subprocess.run(["installer","-pkg",packages[0],"-target","CurrentUserHomeDirectory"],check=True)
if json.loads(manifest.read_text())["version"] != candidate_version:
    raise RuntimeError("Installed extension does not match candidate version")
if len(sys.argv) == 3 and json.loads(settings.read_text()).get("editor.fontSize") != 17:
    raise RuntimeError("Existing profile settings lost during upgrade")
info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
installed_icon = app / "Contents/Resources" / info["CFBundleIconFile"]
approved_icon = Path(__file__).resolve().parents[1] / "icons/editorlm.icns"
if installed_icon.read_bytes() != approved_icon.read_bytes():
    raise RuntimeError("Installed application icon differs from the approved artwork")
subprocess.run(["codesign","--verify","--deep","--strict",app],check=True)
runtime = app / "Contents/Resources/app/editorlm-runtime"
for args in ([runtime/"python/bin/python3","-IB","-c","import pypdf,pypdfium2,openpyxl,docx,pptx,PIL"],
             [runtime/"node/node","-e","require('node:sqlite')"],[runtime/"pandoc/pandoc","--version"],
             [runtime/"office/LibreOffice.app/Contents/MacOS/soffice","--version"]):
    subprocess.run(args,check=True,timeout=60,env={**os.environ,"PYTHONDONTWRITEBYTECODE":"1"})
subprocess.run([runtime/"python/bin/python3","-IB",Path(__file__).with_name("document-runtime.py"),runtime],check=True,timeout=180)
subprocess.run([runtime/"python/bin/python3","-IB",Path(__file__).resolve().parents[2]/"test/office_images_test.py",
                "--installed-tools",manifest.parent/"resources/project-shell/tools"],check=True,timeout=120)
subprocess.run(["codesign","--verify","--deep","--strict",app],check=True)
with subprocess.Popen([app/"Contents/MacOS"/info["CFBundleExecutable"],
                       "--remote-debugging-port=19248", "--disable-extensions"]) as process:
    try:
        for attempt in range(90):
            if process.poll() is not None:
                raise RuntimeError("Installed editor closed before showing the account screen")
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
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=15)
