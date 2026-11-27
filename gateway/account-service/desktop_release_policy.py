"""Pure receipt validation shared by publication and authenticated downloads."""
import json
from pathlib import Path
from datetime import datetime, timezone


def unsigned_windows_approved(platform, row, file):
    """One exact installer approval, never a catalog-wide signature bypass."""
    if platform != "windows" or row.get("signatureVerified") is not False or row.get("signatureStatus") != "unsigned":
        return False
    if not file:
        return False
    raw = Path(file).read_bytes()
    if len(raw) > 8192:
        return False
    approval = json.loads(raw)
    fields = {"platform", "version", "file", "bytes", "sha256", "approvedBy", "approvedAt",
              "expiresAt", "pairedInstallersVerified", "bothPlatformsAccessVerified", "cleanWindowsVerified"}
    if (not isinstance(approval, dict) or set(approval) != fields
            or any(approval[k] != row[k] for k in ("version", "file", "bytes", "sha256"))
            or approval["platform"] != "windows" or type(approval["bytes"]) is not int
            or not isinstance(approval["approvedBy"], str) or not 1 <= len(approval["approvedBy"].strip()) <= 120
            or any(approval[k] is not True for k in
                   ("pairedInstallersVerified", "bothPlatformsAccessVerified", "cleanWindowsVerified"))):
        return False
    now = datetime.now(timezone.utc)
    if any(not isinstance(approval[key], str) for key in ('approvedAt', 'expiresAt')):
        return False
    try:
        approved = datetime.fromisoformat(approval["approvedAt"].replace("Z", "+00:00"))
        expiry = datetime.fromisoformat(approval["expiresAt"].replace("Z", "+00:00"))
    except ValueError:
        return False
    return approved.tzinfo is not None and expiry.tzinfo is not None and approved <= now < expiry

