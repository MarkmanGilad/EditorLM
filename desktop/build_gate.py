"""Prepare an isolated internal native editor from a pinned VSCodium build."""
import argparse
import base64
import hashlib
import json
import platform
import plistlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

VERSION = "1.143.17232"
ARCHIVES = {"win32-x64": "a1090868af8ac0ac04c22d79fdd02246fa115a78daf38a741d8db06df1753c1d",
            "darwin-arm64": "ade8f5e0ebf47e5ea9e2478844f150c68e43def192b6f8be05d0329d25ec0917"}
HERE = Path(__file__).resolve().parent
ICONS = HERE / "icons"
RCEDIT_URL = "https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe"
RCEDIT_SHA256 = "3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a"


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked(file, sha):
    if digest(file) != sha:
        raise ValueError("Artifact checksum mismatch: " + file.name)
    return file


def fetch(cache, url, sha):
    file = cache / url.rsplit("/", 1)[1]
    if not file.exists():
        with tempfile.TemporaryDirectory(dir=cache) as scratch:
            temp = Path(scratch) / file.name
            subprocess.run(["curl", "-fsSL", "--retry", "3", url, "-o", temp], check=True)
            checked(temp, sha).replace(file)
    return checked(file, sha)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build(destination, archive, config, native_test=False):
    target = {"Windows": "win32-x64", "Darwin": "darwin-arm64"}[platform.system()]
    if platform.machine().lower() not in ({"amd64", "x86_64"} if target == "win32-x64" else {"arm64"}):
        raise ValueError("Unsupported processor")
    cfg = json.loads(config.read_text(encoding="utf-8"))
    origin = urlsplit(cfg["origin"])
    if set(cfg) != {"origin", "publicKey"} or not cfg["publicKey"].startswith("-----BEGIN PUBLIC KEY-----"):
        raise ValueError("Expected public desktop deployment configuration")
    if not (re.fullmatch(r"https://[a-z0-9-]+\.editorlm\.com", cfg["origin"]) or
            native_test and re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", cfg["origin"])):
        raise ValueError("Invalid account service origin")
    destination.mkdir(parents=True, exist_ok=False)
    if not archive.is_file():
        name = f"VSCodium-{target}-{VERSION}.zip"
        subprocess.run(["curl", "-fsSL", "--retry", "3", f"https://github.com/VSCodium/vscodium/releases/download/{VERSION}/{name}", "-o", str(archive)], check=True)
    with archive.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != ARCHIVES[target]:
            raise ValueError("Unexpected editor archive")
    mac = target.startswith("darwin")
    if mac:
        subprocess.run(["ditto", "-x", "-k", archive, destination], check=True)
        bundle = destination / "EditorLM.app"
        (destination / "VSCodium.app").rename(bundle)
        app = bundle / "Contents/Resources/app"
        info = bundle / "Contents/Info.plist"
        plist = plistlib.loads(info.read_bytes())
        # Electron resolves its signed helper applications using CFBundleName.
        # Keep the matching internal name; Finder displays the product name.
        shutil.copyfile(ICONS / "editorlm.icns", bundle / "Contents/Resources/EditorLM.icns")
        plist.pop("CFBundleIconName", None)
        plist.update(CFBundleIdentifier="com.editorlm.desktop", CFBundleDisplayName="EditorLM", CFBundleIconFile="EditorLM.icns",
                     CFBundleURLTypes=[{"CFBundleTypeRole": "Editor", "CFBundleURLName": "com.editorlm.desktop", "CFBundleURLSchemes": ["editorlm"]}])
        info.write_bytes(plistlib.dumps(plist))
    else:
        subprocess.run(["tar", "-xf", archive, "-C", destination], check=True)
        app = destination / "resources/app"
        executable = (destination / "VSCodium.exe").rename(destination / "EditorLM.exe")
        icon = ICONS / "editorlm.ico"
        editor = fetch(archive.parent, RCEDIT_URL, RCEDIT_SHA256)
        subprocess.run([editor, executable, "--set-icon", icon], check=True)
        shell_icons = app / "resources/win32"
        shutil.copyfile(icon, shell_icons / "code.ico")
        for tile in ("code_70x70.png", "code_150x150.png"):
            shutil.copyfile(ICONS / tile, shell_icons / tile)
        manifest = (destination / "VSCodium.VisualElementsManifest.xml").rename(destination / "EditorLM.VisualElementsManifest.xml")
        manifest.write_text(manifest.read_text(encoding="utf-8").replace('ShortDisplayName="VSCodium"', 'ShortDisplayName="EditorLM"'), encoding="utf-8")
    product_file = app / "product.json"
    product = json.loads(product_file.read_text(encoding="utf-8"))
    product.update(nameShort="EditorLM", nameLong="EditorLM", applicationName="editorlm", dataFolderName=".editorlm-desktop",
                   sharedDataFolderName=".editorlm-desktop-shared", win32MutexName="editorlm-desktop", win32AppUserModelId="EditorLM.Desktop",
                   urlProtocol="editorlm", darwinBundleIdentifier="com.editorlm.desktop")
    product.pop("updateUrl", None)
    package = app / "package.json"
    meta = json.loads(package.read_text(encoding="utf-8"))
    meta.update(name="editorlm-desktop", productName="EditorLM")
    write_json(package, meta)
    # The narrow upstream onReady hook is after Electron initialization and before
    # opening a workbench, starting extension hosts or restoring a project.
    main = app / "out/mainImpl.js"
    code = main.read_text(encoding="utf-8")
    anchor = r'(async function [\w$]+\(\)\{[\w$]+\("code/mainAppReady"\);)'
    code, matches = re.subn(anchor, r'\1await (await import("./editorlm-access/gate.cjs")).default.unlock();', code)
    if matches != 1:
        raise ValueError("Review upstream startup before updating this build")
    main.write_text(code, encoding="utf-8")
    renderer = app / "out/vs/workbench/workbench.desktop.main.js"
    source = renderer.read_text(encoding="utf-8")
    run_action = re.compile(r'([\w$]+)\.on\("vscode:runAction",')
    hook = (HERE / "access/workbench-save.js").read_text(encoding="utf-8")
    source, matches = run_action.subn(lambda m: hook.replace("EDITORLM_NATIVE_IPC", m[1]) + m[0], source)
    if matches != 1:
        raise ValueError("Review native workbench saving before updating this build")
    renderer.write_bytes(source.encode("utf-8"))
    checksum_key = renderer.relative_to(app / "out").as_posix()
    if checksum_key not in product["checksums"]:
        raise ValueError("Review upstream renderer integrity metadata")
    digest = hashlib.sha256(renderer.read_bytes()).digest()
    product["checksums"][checksum_key] = base64.b64encode(digest).decode("ascii").rstrip("=")
    write_json(product_file, product)
    access = app / "out/editorlm-access"
    shutil.copytree(HERE / "access", access)
    shutil.copyfile(ICONS / "code_150x150.png", access / "account-mark.png")
    write_json(access / "deployment.json", cfg)
    if mac and native_test:
        # Only disposable CI bundles use ad-hoc signing. Production uses Developer ID.
        subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle], check=True)
        subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    parser.add_argument("archive", type=Path)
    parser.add_argument("config", type=Path)
    parser.add_argument("--native-test", action="store_true")
    args = parser.parse_args()
    build(args.destination, args.archive, args.config, args.native_test)
