"""QA-only account process. Use an in-memory offer, never an operator release approval."""
import json
import os
from pathlib import Path
import sys
from unittest.mock import patch


def main():
    repo = Path(__file__).resolve().parents[1]
    temp = repo.parent
    if (repo.name != "src" or temp.parent != Path("/tmp") or not temp.name.startswith("elm-registration-")
            or temp != Path(os.environ["TMPDIR"]) or temp.stat().st_uid != os.getuid()
            or temp.stat().st_mode & 0o077 or os.environ.get("EDITORLM_TEST_LINKED_CLIENT") != "1"
            or not (repo/"desktop/test/registration-client.cjs").is_file()):
        raise RuntimeError("isolated_registration_only")
    sys.path.insert(0, str(repo/"gateway/account-service"))
    import desktop_downloads
    import live_auth_probe

    # Both the lease and the download route call the existing available_installers().
    # Their auth, rate limits, billing and redirects are the original service's.
    inputs = json.loads(os.environ["EDITORLM_TEST_CLIENT_INPUT"])
    version = inputs["target"]
    offer = desktop_downloads._installer_offer("windows", {
        "version": version, "file": f"EditorLM-Setup-{version}.exe", "bytes": inputs["installerBytes"],
        "sha256": inputs["installerSha256"], "signatureVerified": False, "signatureStatus": "unsigned",
    })

    def catalog(*, available_only=False):
        if not available_only:
            raise RuntimeError("no_operator_catalog")
        return {"windows": offer.copy()}

    with patch.object(desktop_downloads, "released_catalog", catalog):
        live_auth_probe.main()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # No input, URL, address or credential can enter the parent log.
        sys.exit("isolated_registration_failure")
