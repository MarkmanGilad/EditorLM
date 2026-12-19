"""Stage private controls from the verified current VSIX for a supported Desktop base.

Supply the paired VSIX, its verified digest, a pilot application extension
directory and a new local temporary output directory. Package the result with
the existing vsce --no-dependencies process. This is not a server download.
"""
import argparse
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile

from vsix_input import extract

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "gateway/account-service"))
import school_package


def stage(vsix, digest, installed, target):
    if installed.is_symlink() or any((installed / name).is_symlink() or not (installed / name).is_file()
                                     for name in ("package.json", "desktop-service.json")):
        raise ValueError("pilot_input_invalid")
    controls_version = json.loads((ROOT / "package.json").read_bytes())["version"]
    base = json.loads((installed / "package.json").read_bytes())
    version = base.get("version")
    if (version not in {"2.7.34", "2.7.39"} or base.get("publisher") != "editorlm" or base.get("name") != "editorlm"
            or school_package.VERSION != "0.7.0"):
        raise ValueError("pilot_version_mismatch")
    with tempfile.TemporaryDirectory() as tmp:
        core = Path(tmp).resolve() / "core"
        extract(vsix, digest, core, controls_version)
        target.mkdir()

        def include(relative):
            file = (core / relative).resolve()
            dest = target / file.relative_to(core)
            if dest.is_file():
                return
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, dest)
            if file.suffix == ".js":
                for name in re.findall(r'require\("(\.[^"]+)"\)', file.read_text(encoding="utf-8")):
                    include(file.parent / name)

        include("out/src/ui/schoolMcp.js")
        include("resources/capability-trust.json")
    shutil.copyfile(installed / "desktop-service.json", target / "desktop-service.json")
    shutil.copyfile(ROOT / "desktop/school-controls.cjs", target / "school-controls.cjs")
    manifest = school_package.manifest()
    manifest["signature"] = ""
    (target / "local-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    commands = []
    menus = {"view/title": [], "commandPalette": []}
    items = [("classroom", "פתיחת Google Classroom או ייבוא ציונים", "mortar-board"),
             ("update", "בית הספר · בדיקה והתקנה של עדכון", "cloud-download"),
             ("disable", "בית הספר · ניתוק", "debug-disconnect"),
             ("enable", "בית הספר · הפעלה מחדש", "plug")]
    for position, (action, title, icon) in enumerate(items):
        command = "editorlm.schoolPilot." + action
        commands.append(dict(command=command, title=title, icon="$(" + icon + ")"))
        when = ("editorlm.schoolPilot && editorlm.desktopPilot && isWorkspaceTrusted && "
                + ("!" if action == "enable" else "") + "editorlm.schoolConnected")
        group = "school" if action == "disable" else "navigation"
        menus["view/title"].append(dict(command=command, when="view == editorlm.home && " + when,
                                        group=f"{group}@{position + 1}"))
        menus["commandPalette"].append(dict(command=command, when=when))
    package = dict(name="school-controls", displayName="EditorLM School Controls", publisher="editorlm",
                   version=controls_version, editorlmBaseVersion=version,
                   description=f"Local controls for EditorLM Desktop {version}",
                   engines=dict(vscode="^1.101.0"), activationEvents=["onStartupFinished"],
                   main="./school-controls.cjs", contributes=dict(commands=commands, menus=menus))
    (target / "package.json").write_text(json.dumps(package, ensure_ascii=False), encoding="utf-8")
    (target / "README.md").write_text("# EditorLM School Controls\n\nLocal pilot controls for the installed "
                                      f"school tool on Desktop {version}. Inactive with other releases.\n",
                                      encoding="utf-8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("vsix", type=Path)
    parser.add_argument("digest")
    parser.add_argument("installed", type=Path)
    parser.add_argument("target", type=Path)
    stage(**vars(parser.parse_args()))
