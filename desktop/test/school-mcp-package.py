"""Run via node scripts/test-report.cjs school-mcp-zip python -B desktop/test/school-mcp-package.py"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "gateway/account-service"))
import school_package


def main():
    if not os.environ.get("EDITORLM_TEST_REPORT") or "dropbox" in str(Path(tempfile.gettempdir()).resolve()).lower():
        raise RuntimeError("Use the test report runner with a local OS temp folder")
    with tempfile.TemporaryDirectory(prefix="school-") as folder:
        tmp = Path(folder)
        out = tmp / school_package.FILENAME
        out.write_bytes(school_package.archive())
        with ZipFile(out) as archive:
            archive.extractall(tmp)
        base = tmp / "EditorLM-School-MCP"
        env = dict(os.environ, EDITORLM_TEST_SCHOOL_DIR=str(base))
        for file in [*base.glob("*.cjs"), *base.glob("*.js")]:
            subprocess.run(["node", "--check", file], check=True)
        subprocess.run(["node", base / "school.cjs", "config"], check=True)
        tests = ["desktop/test/school-mcp.test.cjs","desktop/test/classroom.test.cjs"]
        if sys.platform == "win32" or os.environ.get("EDITORLM_TEST_BROWSER"):
            tests.append("desktop/test/school-mcp-browser.cjs")
        subprocess.run(["node", "--test", *tests], cwd=ROOT, env=env, check=True)


if __name__ == "__main__":
    main()
