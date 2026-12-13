"""Run in the account service directory on the operator's authorized VM only."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

from desktop_diagnostics import valid_report


def ticket_status(directory, digest):
    if re.fullmatch(r"[0-9a-f]{64}", digest) is None:
        raise ValueError("Invalid ticket digest")
    # Only one matching file may be opened. Never list the other tickets in
    # output or send a report, client clock, account information or raw events.
    for entry in directory.iterdir():
        if not re.fullmatch(r"ELM-[A-Z2-7]{4}-[A-Z2-7]{4}\.json", entry.name):
            continue
        if hashlib.sha256(entry.stem.encode("ascii")).hexdigest() != digest:
            continue
        try:
            info = entry.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size > 4096:
                raise ValueError()
            with open(entry, "rb", opener=lambda path, flags: os.open(path, flags | getattr(os, "O_NOFOLLOW", 0))) as data:
                stored = os.fstat(data.fileno())
                if not os.path.samestat(info, stored) or stored.st_size > 4096:
                    raise ValueError()
                raw = data.read(4097)
                if len(raw) > 4096:
                    raise ValueError()
            report = json.loads(raw)
            if not valid_report(report):
                raise ValueError()
        except (ValueError, OSError, RecursionError):
            return {"state": "unreadable"}
        issues = sorted({item["code"] for item in report["events"]}
                        - {"startup", "workbench_ready", "workspace_ready"})
        return {"state": "received", "received": int(stored.st_mtime),
                "version": report["platform"] + "/" + report["components"], "issues": issues}
    return {"state": "missing"}


if __name__ == "__main__":
    folder = Path(os.environ.get("EDITORLM_DESKTOP_DIAGNOSTIC_DIRECTORY") or "/var/lib/editorlm-desktop-diagnostics")
    print(json.dumps(ticket_status(folder, sys.argv[1]), separators=(",", ":")))
