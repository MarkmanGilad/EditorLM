"""Run via node scripts/test-report.cjs school-mcp-zip python -B desktop/test/school-mcp-package.py"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "gateway/account-service"))
import school_package
sys.path.insert(0, str(ROOT / "desktop"))
from stage_school_controls import stage


def check_pilot_controls(tmp):
    package = json.loads((ROOT / "package.json").read_bytes())
    installed = tmp / "installed-base"
    installed.mkdir()
    (installed / "desktop-service.json").write_text("{}", encoding="utf-8")
    vsix = tmp / "test.vsix"
    with ZipFile(vsix, "w") as archive:
        archive.writestr("extension/package.json", json.dumps(package))
        archive.writestr("extension/out/src/ui/schoolMcp.js", 'require("../test.js");')
        archive.writestr("extension/out/src/test.js", "/* local fixture */")
        archive.writestr("extension/resources/capability-trust.json", "{}")
    digest = hashlib.sha256(vsix.read_bytes()).hexdigest()
    for version in ("2.7.34", "2.7.39"):
        target = tmp / ("controls-" + version)
        base = dict(name="editorlm", publisher="editorlm", version=version)
        (installed / "package.json").write_text(json.dumps(base), encoding="utf-8")
        stage(vsix, digest, installed, target)
        info = json.loads((target / "package.json").read_bytes())
        assert info["editorlmBaseVersion"] == version and info["version"] == package["version"]
        assert (target / "out/src/test.js").is_file()
        assert not (target / "local-manifest.json").exists()
        assert len(info["contributes"]["commands"]) == 4
        assert all("isWorkspaceTrusted" in row["when"] for row in info["contributes"]["menus"]["view/title"])
    for changes, checksum in (({"version": package["version"]}, digest), ({"publisher": "other"}, digest),
                              ({"name": "other"}, digest), ({}, "0" * 64)):
        (installed / "package.json").write_text(json.dumps({**base, **changes}), encoding="utf-8")
        target = tmp / "unsupported"
        try:
            stage(vsix, checksum, installed, target)
            raise AssertionError("unverified controls accepted")
        except ValueError as error:
            assert str(error) in {"pilot_version_mismatch", "shared_vsix_hash_mismatch"}
        assert not target.exists()


def main():
    if not os.environ.get("EDITORLM_TEST_REPORT") or "dropbox" in str(Path(tempfile.gettempdir()).resolve()).lower():
        raise RuntimeError("Use the test report runner with a local OS temp folder")
    with tempfile.TemporaryDirectory(prefix="school-") as folder:
        tmp = Path(folder)
        check_pilot_controls(tmp)
        out = tmp / school_package.FILENAME
        data = school_package.archive()
        out.write_bytes(data)
        with ZipFile(out) as archive:
            assert archive.testzip() is None
            assert archive.namelist() == ["EditorLM-School-MCP/" + name for name in school_package.FILES]
            archive.extractall(tmp)
        base = tmp / "EditorLM-School-MCP"
        assert (base / "START.txt").read_text(encoding="utf-8").startswith("EditorLM School MCP " + school_package.VERSION + " ")
        print(f"{out.name} | {len(data)} bytes | SHA-256 {hashlib.sha256(data).hexdigest()}", flush=True)
        env = dict(os.environ, EDITORLM_TEST_SCHOOL_DIR=str(base))
        for file in [*base.glob("*.cjs"), *base.glob("*.js")]:
            subprocess.run(["node", "--check", file], check=True)
        denied = subprocess.run(["node", base / "school.cjs", "config"], capture_output=True)
        assert denied.returncode != 0 and not denied.stdout
        copied = subprocess.run(["node", base / "school.cjs"], capture_output=True, check=True,
                                input=b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', timeout=15)
        assert json.loads(copied.stdout)["result"]["tools"] == []
        tests = ["desktop/test/school-mcp.test.cjs", "desktop/test/classroom.test.cjs",
                 "desktop/test/classroom-batch.test.cjs"]
        private_checks = ROOT / "desktop/test/school-private-access.test.cjs"
        if private_checks.is_file():
            tests.append(str(private_checks))
        if sys.platform == "win32" or os.environ.get("EDITORLM_TEST_BROWSER"):
            tests.extend(["desktop/test/school-mcp-browser.cjs", "desktop/test/school-batch-browser.cjs"])
        # Both browser suites verify the lifecycle of temporary Chrome profiles.
        subprocess.run(["node", "--test", "--test-concurrency=1", *tests], cwd=ROOT, env=env, check=True)
        assert school_package.archive() == data, "The add-on changed during verification"


if __name__ == "__main__":
    main()
