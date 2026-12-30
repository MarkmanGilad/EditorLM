"""Build the Code OSS Copilot extension for the same native target as the editor."""
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile


UPSTREAM = "https://github.com/microsoft/vscode.git"
TAG = "1.143.0"
COMMIT = "2d0b7506a36c1d6db9a466440131a8e01eab2289"
VERSION = "0.71.0"


def replace_once(source, before, after):
    if source.count(before) != 1:
        raise ValueError("Review the pinned Copilot integration: " + before)
    return source.replace(before, after)


def production_loader(js):
    # VSCE excludes devDependencies. A production copy must not try to load
    # source-map-support or read a development .env on activation. Preserve the
    # upstream callback and all production error handling.
    loader = re.compile(
        r'function ([\w$]+)\(\)\{try\{require\("source-map-support"\)\.install\(\),'
        r'require\("dotenv"\)\.config\(\{path:\[[\w$]+\(__dirname,"\.\./\.env"\)\]\}\)\}'
        r'catch\(([\w$]+)\)\{console\.error\(\2\)\}\}')
    matches = list(loader.finditer(js))
    if len(matches) != 1 or js.count("configureDevPackages:" + matches[0][1] + ",") != 1:
        raise ValueError("Review the development-only Copilot loader")
    return loader.sub(r'function \1(){/* EditorLM production build */}', js)


def stage(source, destination, target):
    manifest = json.loads((source / "package.json").read_bytes())
    if (manifest["publisher"].lower(), manifest["name"], manifest["version"], manifest["engines"]["vscode"]) != (
        "github", "copilot-chat", VERSION, "^" + TAG
    ):
        raise ValueError("Unexpected upstream Copilot identity or editor version")
    listing = subprocess.check_output(["node", "node_modules/@vscode/vsce/vsce", "ls", "--no-dependencies"],
                                      cwd=source, encoding="utf-8").splitlines()
    for name in listing:
        file = source / name
        if not file.resolve().is_relative_to(source.resolve()) or not file.is_file():
            raise ValueError("Unexpected Copilot package file")
        out = destination / name
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file, out)
    # VSCE's no-dependencies list omits the external TypeScript plugin.
    modules = destination / "node_modules"
    plugin = Path("@vscode/copilot-typescript-server-plugin")
    shutil.copytree(source / "node_modules" / plugin, modules / plugin)
    # Use the platform package's public SDK export. Keep the licensed CLI intact,
    # including its native helpers, executable and notices, outside the JS bundle.
    runtime = "@github/copilot-" + target
    shutil.copytree(source / "node_modules" / runtime, modules / runtime)
    if not (modules / runtime / "LICENSE.md").is_file():
        raise ValueError("Missing Copilot runtime license")
    entry = destination / "dist/extension.js"
    js = replace_once(entry.read_text("utf-8"), 'import("@github/copilot/sdk")', f'import("{runtime}/sdk")')
    # The complete native package already contains its own PTY and ripgrep.
    # A signed macOS application must never write shims into its own bundle.
    js = replace_once(js, "this._ensureShimsPromise=this.ensureShims()", "this._ensureShimsPromise=Promise.resolve()")
    entry.write_bytes(production_loader(js).encode("utf-8"))
    notices = []
    for directory, dirs, names in os.walk(source / "node_modules"):
        dirs[:] = [d for d in dirs if d != ".bin"]
        for name in names:
            if name.lower().split(".")[0] not in {"license", "licence", "copying", "notice", "thirdpartynotices"}:
                continue
            file = Path(directory, name)
            notices.append(str(file.relative_to(source / "node_modules").as_posix()) + "\n" + file.read_text("utf-8", errors="replace"))
    (destination / "ThirdPartyNotices.txt").write_bytes("\n\n".join(sorted(notices)).encode("utf-8"))


def verify_copilot(folder, target):
    runtime = "@github/copilot-" + target
    package = json.loads((folder / "package.json").read_bytes())
    entry = (folder / "dist/extension.js").read_text(encoding="utf-8")
    if (package.get("publisher", "").lower() != "github" or package.get("name") != "copilot-chat" or
            package.get("version") != VERSION or package.get("engines", {}).get("vscode") != "^" + TAG):
        raise ValueError("Review installed Copilot identity and editor version")
    if (entry.count(f'import("{runtime}/sdk")') != 1 or 'import("@github/copilot/sdk")' in entry or
            not (folder / "node_modules" / runtime / "LICENSE.md").is_file() or
            not (folder / "node_modules" / runtime / "package.json").is_file()):
        raise ValueError("Review installed Copilot SDK for " + target)
    if ("this._ensureShimsPromise=this.ensureShims()" in entry or
            entry.count("this._ensureShimsPromise=Promise.resolve()") != 1):
        raise ValueError("Review installed Copilot shim suppression")
    if entry.count("/* EditorLM production build */") != 1 or 'require("source-map-support")' in entry:
        raise ValueError("Review packaged Copilot development dependencies")


def build_copilot(destination, target):
    with tempfile.TemporaryDirectory(prefix="elm-cp-") as temp:
        repo = Path(temp) / "src"
        subprocess.run(["git", "clone", "--quiet", "--sparse", "--depth=1", "--filter=blob:none",
                        "--branch", TAG, UPSTREAM, repo], check=True)
        if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip() != COMMIT:
            raise ValueError("Unexpected VS Code source revision")
        subprocess.run(["git", "sparse-checkout", "set", "extensions/copilot"], cwd=repo, check=True)
        source = repo / "extensions/copilot"
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        for args in (["ci", "--ignore-scripts", "--no-audit", "--no-fund"], ["run", "postinstall"], ["run", "build"]):
            print(f"Preparing Copilot {VERSION} for {target}: npm {' '.join(args)}", flush=True)
            subprocess.run([npm, *args], cwd=source, check=True)
        print(f"Checking and copying Copilot {VERSION} with the {target} SDK", flush=True)
        stage(source, destination, target)
        print("Cleaning the temporary Copilot build tree", flush=True)
    print("Bundled Copilot is ready", flush=True)
