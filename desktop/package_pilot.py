"""Assemble a per-user installer in a fresh staging directory."""
import argparse
import json
import os
import plistlib
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

from build_gate import build, checked, digest, fetch, write_json

ROOT = Path(__file__).resolve().parents[1]
PYTHON = {
    "win32": ("x86_64-pc-windows-msvc", "96694b50dcfde13d56e40346ddaa552a9cd650290e9b933cecf83c1d82226960"),
    "darwin": ("aarch64-apple-darwin", "9d6d9d0d85feda3f9cb4eb3e048f0fed21ed280feda087927eaa4fbc7124826f"),
}
VIEWERS = {
    "office-viewer/editorlm-office-0.92.4.vsix": "7b960aa5c6b946848db61e978af8cf342286f35f107beb92d5a7a5715e276640",
    "email-reader/editorlm-email-0.2.7.vsix": "22a1b69cac0a38c6198e449c6aec3baae341a8fecab91547c37735dca6eb76c5",
    "rtf-editor/editorlm-rtf-3.3.11.vsix": "6302e365518752c9406423bb50023e18ed7f6e62056332421531ea73049e5827",
}


def viewer_input(kind):
    """Resolve the reviewed, platform-independent viewer from its maintained source version."""
    source, prefix = {
        "office-viewer": ("office-viewer-build", "editorlm-office-"),
        "rtf-editor": ("rtf-markdown-editor", "editorlm-rtf-"),
    }[kind]
    version = json.loads((ROOT / "vendor" / source / "package.json").read_bytes())["version"]
    name = prefix + version + ".vsix"
    if [key for key in VIEWERS if key.startswith(kind + "/")] != [kind + "/" + name]:
        raise ValueError("Review the desktop viewer pin for " + kind)
    return name, VIEWERS[kind + "/" + name]


def verified_viewers(assets):
    """Reject stale or missing inputs before touching a platform archive or the stock editor."""
    for kind in ("office-viewer", "rtf-editor"):
        viewer_input(kind)
    return [checked(assets / relative, sha) for relative, sha in VIEWERS.items()]


def stage_runtime(app, cache, assets):
    runtime = app / "editorlm-runtime"
    runtime.mkdir()
    name, sha = PYTHON[sys.platform]
    pyname = f"cpython-3.12.16+20261124-{name}-install_only_stripped.tar.gz"
    archive = fetch(cache, "https://github.com/astral-sh/python-build-standalone/releases/download/20261124/" + pyname, sha)
    subprocess.run(["tar", "-xf", archive, "-C", runtime], check=True)
    mac = sys.platform == "darwin"
    python = runtime / ("python/bin/python3" if mac else "python/python.exe")
    subprocess.run([python, "-I", "-m", "pip", "install", "--disable-pip-version-check", "--no-warn-script-location",
                    "--only-binary=:all:", "--no-compile", "-r", ROOT / "installer/python-requirements-runtime.txt"], check=True)
    subprocess.run([python, "-I", "-c", "import pypdf,pypdfium2,openpyxl,docx,pptx,PIL,bs4,xlrd"], check=True)
    target = "arm64" if mac else "x64"
    records = json.loads((ROOT / "installer/node-runtime-manifest.json").read_text(encoding="utf-8"))["releases"]
    node = next(row for row in records if row["os"] == sys.platform and row["arch"] == target)
    archive = fetch(cache, node["url"], node["sha256"])
    executable = runtime / "node" / ("node" if mac else "node.exe")
    executable.parent.mkdir()
    if mac:
        with tarfile.open(archive) as tar:
            executable.write_bytes(tar.extractfile(node["executableMember"]).read())
        executable.chmod(0o755)
    else:
        with zipfile.ZipFile(archive) as z:
            executable.write_bytes(z.read(node["executableMember"]))
    subprocess.run([executable, "-e", "require('node:sqlite')"], check=True)
    write_json(executable.parent / "node-receipt.json", {"schemaVersion": 1, "executableSha256": digest(executable)})
    manifest = json.loads((ROOT / "installer/third-party-manifest.json").read_text(encoding="utf-8"))["packages"]
    suffix = "arm64-macOS.zip" if mac else "windows-x86_64.zip"
    pandoc = next(row for row in manifest if row["name"].endswith(suffix))
    with zipfile.ZipFile(checked(assets / "third-party" / pandoc["path"], pandoc["sha256"])) as z:
        dest = runtime / "pandoc" / ("pandoc" if mac else "pandoc.exe")
        dest.parent.mkdir()
        dest.write_bytes(z.read(next(name for name in z.namelist() if name.endswith("/" + dest.name))))
        dest.chmod(0o755)
    subprocess.run([dest, "--version"], check=True, stdout=subprocess.DEVNULL)
    office = next(row for row in manifest if row["name"] == ("mac-arm64.dmg" if mac else "win-x64.msi"))
    source = checked(assets / "third-party" / office["path"], office["sha256"])
    with tempfile.TemporaryDirectory(prefix="elm-office-") as scratch:
        if mac:
            subprocess.run(["hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", scratch, source], check=True)
            try:
                subprocess.run(["ditto", Path(scratch)/"LibreOffice.app", runtime/"office/LibreOffice.app"], check=True)
            finally:
                subprocess.run(["hdiutil", "detach", scratch], check=True)
        else:
            subprocess.run(["msiexec.exe", "/a", str(source), "/qn", "TARGETDIR=" + scratch], check=True)
            binpath, = Path(scratch).rglob("program/soffice.exe")
            shutil.copytree(binpath.parent.parent, runtime/"office", ignore=shutil.ignore_patterns("*.msi"))
    return runtime


def add_extensions(app, assets, config, vsix=None, vsix_sha256=None):
    extensions = app / "extensions"
    extension = extensions / "editorlm"
    if vsix is not None:
        from vsix_input import extract
        receipt=extract(vsix,vsix_sha256,extension,json.loads((ROOT/'package.json').read_text(encoding='utf-8'))['version'])
        write_json(app/'out/editorlm-access/shared-extension-receipt.json',receipt)
    else:
        if vsix_sha256 is not None:raise ValueError('shared_vsix_input_missing')
        extension.mkdir()
        for folder in ("out/src", "media", "resources"):
            shutil.copytree(ROOT/folder, extension/folder, ignore=shutil.ignore_patterns("Law", "rtf-editor", "*.map", "__pycache__", "medical-*") if folder == "resources" else shutil.ignore_patterns("*.map"))
        shutil.copyfile(ROOT/"package.json", extension/"package.json")
        guide = json.loads((ROOT/"package.json").read_text(encoding="utf-8"))["vsce"]["readmePath"]
        shutil.copyfile(ROOT/guide, extension/"readme.md")
    service = json.loads((config/"service-public.json").read_text(encoding="utf-8-sig"))
    assert service["accountDeployment"]["origin"] in {"https://test-account.editorlm.com", "https://editorlm.com"}
    write_json(extension/"desktop-service.json", service)
    target = service["accountDeployment"]
    deployment_id = "credits-new-azure:" + target["projectRef"] + ":" + target["origin"]
    ocr_file = config / "ocr-public.json"
    if ocr_file.is_file():
        ocr = json.loads(ocr_file.read_text(encoding="utf-8-sig"))
        if set(ocr) != {"schemaVersion", "deploymentId", "origin"} or ocr["schemaVersion"] != 1 or ocr["deploymentId"] != deployment_id:
            raise ValueError("OCR public configuration differs from account deployment")
        import re
        if not re.fullmatch(r"https://[a-z0-9-]+\.editorlm\.com", ocr["origin"]) or ocr["origin"] == target["origin"]:
            raise ValueError("Invalid OCR origin")
    elif target["origin"] == "https://test-account.editorlm.com":
        ocr = {"schemaVersion":1, "deploymentId":deployment_id, "origin":"https://test-ocr.editorlm.com"}
    else:
        raise ValueError("Explicit OCR public configuration required")
    write_json(extension/"desktop-ocr.json", ocr)
    add_viewers(extensions, assets)
    # The full installer must retain the same local behavior as component releases.
    subprocess.run(["node", ROOT / "desktop" / "package_components.cjs", "--verify-base", extensions], check=True)


def add_viewers(extensions, assets):
    """Use the identical pinned inputs and adaptations in installers and editor acceptance."""
    from evidence_viewers import adapt_desktop_links
    packages = verified_viewers(assets)
    adapt_desktop_links(extensions / "markdown-language-features", "markdown-language-features")
    for package in packages:
        with zipfile.ZipFile(package) as z:
            manifest = json.loads(z.read("extension/package.json"))
            folder = extensions / (manifest["publisher"] + "." + manifest["name"])
            folder.mkdir()
            for member in z.infolist():
                if member.is_dir() or not member.filename.startswith("extension/"):
                    continue
                dest = folder / member.filename[len("extension/"):]
                if not dest.resolve().is_relative_to(folder.resolve()):
                    raise ValueError("Invalid viewer path")
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(z.read(member))

            adapt_desktop_links(folder, manifest["name"])
            if manifest["name"] == "office-open-xml-viewer":
                manifest = json.loads((folder / "package.json").read_bytes())
                # Keep install and component bytes identical on Windows and macOS.
                # The maintained viewer ships with its optional Copilot server disabled.
                if (manifest["contributes"]["configuration"]["properties"]["ooxmlViewer.mcpServer.enabled"]["default"] != "never"
                        or package.name != f"editorlm-office-{manifest['version']}.vsix"):
                    raise ValueError("Review Office viewer version or optional MCP server")


def verify_mcp_initialize(node, server, scratch, version):
    # MCP stdio is UTF-8, independent of the packaging host's default code page.
    # Decode in this thread so Windows cannot lose a pipe reader's decoding error.
    probe = subprocess.run([node, server, "--bridge", "unused-bridge.json"], cwd=scratch, check=True, timeout=30,
                           input=b'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n',
                           stdout=subprocess.PIPE)
    try:
        response = json.loads(probe.stdout.decode("utf-8"))
    except UnicodeDecodeError as error:
        raise RuntimeError("Packaged MCP initialize returned invalid UTF-8") from error
    except json.JSONDecodeError as error:
        raise RuntimeError("Packaged MCP initialize returned invalid JSON") from error
    result = response.get("result") if isinstance(response, dict) else None
    info = result.get("serverInfo") if isinstance(result, dict) else None
    if (not isinstance(info, dict) or response.get("jsonrpc") != "2.0" or "error" in response
            or type(response.get("id")) is not int or response["id"] != 1
            or info.get("name") != "editorlm" or info.get("version") != version):
        raise RuntimeError("Packaged MCP initialize returned an unexpected response")
    return result


def package(args):
    if json.loads((args.config/'gate-public.json').read_text(encoding='utf-8-sig'))['origin']=='https://editorlm.com' and not getattr(args,'vsix',None):
        raise ValueError('public_desktop_requires_shared_verified_vsix')
    version = json.loads((ROOT/"package.json").read_text(encoding="utf-8"))["version"]
    subprocess.run(["node", ROOT / "scripts/desktop-service-costs.cjs", "package", version], check=True)
    if __name__ == "__main__":
        # Do not propagate the operator's price observations to the packaged binaries or test processes.
        for name in list(os.environ):
            if name.startswith("EDITORLM_SERVICE_COST"):
                os.environ.pop(name)
    root = args.stage.resolve()
    root.mkdir(parents=True, exist_ok=False)
    cache = args.cache.resolve()
    cache.mkdir(parents=True, exist_ok=True)
    mac = sys.platform == "darwin"
    payload = root / "payload"
    build(payload, args.archive, args.config/"gate-public.json", False)
    app = payload / ("EditorLM.app/Contents/Resources/app" if mac else "resources/app")
    workbench = (app / "out/vs/workbench/workbench.desktop.main.js").read_text(encoding="utf-8")
    if workbench.count('const label=document.createElement("span");label.className="editorlm-wordmark"') != 1 or \
            'this.leftContent.ownerDocument.createElement("span")' in workbench:
        raise ValueError("Packaged workbench does not include the auxiliary-window titlebar correction")
    subprocess.run(["node", "node_modules/typescript/bin/tsc", "-p", "."], cwd=ROOT, check=True)
    add_extensions(app, args.assets, args.config, getattr(args,'vsix',None), getattr(args,'vsix_sha256',None))
    if args.runtime:
        for required in ("python", "pandoc", "node", "office"):
            if not (args.runtime / required).is_dir():
                raise ValueError("Incomplete staged runtime: " + required)
        shutil.copytree(args.runtime, app/"editorlm-runtime", symlinks=True)
    else:
        stage_runtime(app, cache, args.assets)
    media_dir = app / "editorlm-runtime/ffmpeg"
    media_input = getattr(args, "ffmpeg_dir", None)
    if media_input is None and not media_dir.exists() and (args.assets / "ffmpeg").is_dir():
        media_input = args.assets / "ffmpeg"
    if media_input:
        if media_dir.exists():
            raise ValueError("Two FFmpeg inputs were supplied for the same installer")
        shutil.copytree(media_input, media_dir)
    binary = media_dir / ("ffmpeg" if mac else "ffmpeg.exe")
    if not binary.is_file() or not (media_dir / "LICENSE-ffmpeg-LGPL-2.1.txt").is_file():
        raise ValueError("Missing verified LGPL media runtime or bundled license")
    media_build_info = (media_dir / "BUILD-ffmpeg.txt").read_text(encoding="utf-8")
    if "de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f" not in media_build_info:
        raise ValueError("Unexpected FFmpeg source provenance")
    if mac:
        binary.chmod(0o755)
    subprocess.run([str(binary), "-version"], check=True, stdout=subprocess.DEVNULL, timeout=15)
    if not mac:
        # The upstream MSI puts the x64 VC runtime in the system directory.
        # Our per-user extraction must make these same pinned libraries visible
        # to soffice.exe and its child processes on a stock Windows machine.
        office = app / "editorlm-runtime/office"
        libraries = office / "System64"
        for required in ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"):
            if not (libraries / required).is_file():
                raise ValueError("Missing bundled LibreOffice runtime library: " + required)
        for library in libraries.glob("*.dll"):
            destination = office / "program" / library.name
            if destination.exists() and digest(destination) != digest(library):
                raise ValueError("Conflicting bundled LibreOffice runtime library: " + library.name)
            shutil.copyfile(library, destination)
    # Managed tools verify that they run on this exact bundled Python; record its version.
    python = app / "editorlm-runtime" / ("python/bin/python3" if mac else "python/python.exe")
    reported = subprocess.run([python, "-I", "-c", "import sys; print(sys.version.split()[0])"],
                              check=True, capture_output=True, text=True).stdout.strip()
    write_json(app / "editorlm-runtime/python/editorlm-python.json", {"schemaVersion": 1, "version": reported})
    # Exercise the retained copy used by both agents, with only the packaged extension and Node.
    extension = app / "extensions/editorlm"
    node = app / "editorlm-runtime/node" / ("node" if mac else "node.exe")
    subprocess.run([node, ROOT/"scripts/test-report.cjs", "packaged-document-preview", node,
                    ROOT/"desktop/test/packaged-preview.cjs", app/"extensions", app/"editorlm-runtime"],
                   cwd=ROOT, check=True, timeout=150)
    with tempfile.TemporaryDirectory(prefix="elm-mcp-check-") as scratch:
        install = """const [extensionPath, fsPath, version] = process.argv.slice(1);
const {installMcpRuntime} = require(require('node:path').join(extensionPath, 'out/src/integrations/mcpRuntime.js'));
installMcpRuntime({extensionPath, globalStorageUri:{fsPath}, extension:{packageJSON:{version}}})
  .catch(error => {console.error(error); process.exitCode = 1;});"""
        subprocess.run([node, "-e", install, extension, scratch, version], cwd=scratch, check=True, timeout=60)
        server = Path(scratch) / "mcp-runtimes" / version / "mcp/server.js"
        verify_mcp_initialize(node, server, scratch, version)
    write_json(app/"out/editorlm-access/product-version.json", {"version":version})
    shutil.copyfile(ROOT/"resources/capability-trust.json",app/"out/editorlm-access/component-trust.json")
    # Exercise the actual credit-configured desktop modules, not a legacy/mock
    # deployment that cannot expose Linux-only funding/disk admission leaks.
    subprocess.run([node, "-e", """const [extension,root]=process.argv.slice(1);
const path=require('node:path'),fs=require('node:fs/promises');
(async()=>{
 const moduleAt=p=>require(path.join(extension,'out/src',p));
 const work=moduleAt('gateway/automaticCloudWork.js').automaticCloudWork;
 if(!work.canStart()||!work.begin()||moduleAt('gateway/cloudStorage.js').cloudStorageState().state!=='available')throw Error('desktop_local_work_blocked');
 await fs.mkdir(path.join(root,'sources'),{recursive:true});
 await moduleAt('core/projectSettings.js').writeProjectSettings(root,{conversation:'English',artifact:'English',layoutVersion:2});
 await fs.writeFile(path.join(root,'sources/sample.txt'),'Synthetic desktop registration check.');
 const result=await moduleAt('sources/basicProcessing.js').processExistingBasicTextSources(root);
 if(result.length!==1||result[0].outcome!=='processed')throw Error('desktop_registration_deferred');
 console.log('Packaged desktop local registration passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
""", extension, root/"registration-check"], check=True, timeout=60)
    args.output.mkdir(parents=True,exist_ok=True)
    if mac:
        # Internal build only. Distribution follows the owner-run Developer ID and notary flow.
        bundle = payload / "EditorLM.app"
        subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle],check=True)
        subprocess.run(["codesign","--verify","--deep","--strict",bundle],check=True)
        component = root / "EditorLM-Desktop.pkg"
        settings = root / "bundles.plist"
        subprocess.run(["pkgbuild","--analyze","--root",payload,settings],check=True)
        rows = plistlib.loads(settings.read_bytes())
        for row in rows:
            row["BundleIsRelocatable"] = False
        settings.write_bytes(plistlib.dumps(rows))
        subprocess.run(["pkgbuild","--root",payload,"--component-plist",settings,
                        "--install-location","/Applications","--identifier","com.editorlm.desktop.pilot",
                        "--version",version,component],check=True)
        subprocess.run(["productbuild","--distribution",ROOT/"desktop/macos-distribution.xml",
                        "--package-path",root,args.output/f"EditorLM-Setup-{version}.pkg"],check=True)
        if getattr(args,'vsix',None):
            subprocess.run(['ditto','-c','-k','--sequesterRsrc','--keepParent',bundle,
                            args.output/f'EditorLM-Setup-{version}-macOS.zip'],check=True)
    else:
        wrapper = payload / "bin/editorlm.cmd"
        wrapper.write_text('@echo off\r\n"%~dp0..\\EditorLM.exe" %*\r\n', encoding="ascii")
        compiler = next((p for p in [Path(os.environ.get("LOCALAPPDATA",""))/"Programs/Inno Setup 6/ISCC.exe",
                                     Path(os.environ.get("ProgramFiles(x86)",""))/"Inno Setup 6/ISCC.exe"] if p.is_file()), None)
        if not compiler: raise RuntimeError("Inno Setup compiler is required on the build host")
        compile_windows(compiler, payload, version, args.output)


def compile_windows(compiler, payload, version, output):
    # ISCC still opens some compression inputs through legacy Win32 paths.
    # Give the compiler a short build path; the installed tree stays identical.
    with tempfile.TemporaryDirectory(prefix="elm-src-") as scratch:
        link = Path(scratch)/"p"
        subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                        "New-Item -ItemType Junction -Path $env:ELM_STAGE_LINK -Target $env:ELM_STAGE_SOURCE | Out-Null"],
                       env={**os.environ,"ELM_STAGE_LINK":str(link),"ELM_STAGE_SOURCE":str(payload.resolve())},check=True)
        try:
            subprocess.run([compiler, "/DVersion="+version, "/DPayload="+str(link),
                            "/DOutput="+str(output.resolve()), ROOT/"desktop/installer.iss"],check=True)
        finally:
            if link.is_junction() and link.resolve()==payload.resolve():
                link.rmdir()


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ("stage","cache","config","assets","archive","output"):
        parser.add_argument("--"+arg,required=True,type=Path)
    parser.add_argument("--runtime", type=Path, help="Reuse verified output of stage_runtime on this build host")
    parser.add_argument("--ffmpeg-dir", type=Path, help="Native FFmpeg artifact from the matching verified LGPL workflow")
    parser.add_argument('--vsix',type=Path,help='One verified shared extension archive for both desktop hosts')
    parser.add_argument('--vsix-sha256',help='Exact SHA-256 of the shared VSIX')
    package(parser.parse_args())
