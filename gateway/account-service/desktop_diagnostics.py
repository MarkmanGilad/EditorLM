"""Fixed-field intake for the desktop pilot's user-approved support reports."""
import base64
import json
import os
import re
import secrets
import tempfile
import time
from collections import Counter
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse
from secret_records import record_id
from desktop_policy import diagnostics_enabled

EVENTS = {"startup", "account_unavailable", "sign_in_required", "subscription_required",
          "workbench_ready", "workspace_ready", "update_failed", "agent_install_failed",
          "update_window_failed", "update_save_incomplete", "update_windows_waiting",
          "update_wait_cancelled", "update_windows_timeout", "update_windows_stopped",
          "source_locked", "source_registry_failed", "source_ocr_consent", "source_ocr_allowance",
          "source_ocr_failed", "source_index_failed", "source_review_failed", "source_pdf_failed",
          "source_office_failed", "source_email_failed", "source_text_failed", "source_other_failed",
          "project_setup_failed"}
VERSIONS = re.compile(r"[0-9]{1,8}(?:\.[0-9]{1,8}){1,3}")
FIELDS = {"schema","time","platform","arch","osVersion","base","components","agents","tools","access","events"}
HEADERS = {"Cache-Control":"no-store"}



def valid_report(report):
    def timestamp(value):
        return type(value) is int and 0 <= value <= 4102444800

    def version(value):
        return isinstance(value, str) and (value == "unknown" or VERSIONS.fullmatch(value) is not None)

    if not isinstance(report, dict) or set(report) != FIELDS:
        return False
    agents, tools, events = report["agents"], report["tools"], report["events"]
    return (type(report["schema"]) is int and report["schema"] == 1 and timestamp(report["time"])
            and (report["platform"], report["arch"]) in (("windows","x64"), ("macos","arm64"))
            and all(version(report[k]) for k in ("osVersion","base","components"))
            and report["access"] in ("locked","open")
            and isinstance(agents, dict) and set(agents) == {"codex","claude"}
            and all(v == "missing" or version(v) for v in agents.values())
            and isinstance(tools, dict) and set(tools) == {"python","node","pandoc","office"}
            and all(type(v) is bool for v in tools.values())
            and isinstance(events, list) and len(events) <= 12
            and all(isinstance(e, dict) and set(e) == {"code","time"} and isinstance(e["code"], str)
                    and e["code"] in EVENTS and timestamp(e["time"]) for e in events))


def store_report(directory, report):
    # Link a complete file into its final name without replacing another report.
    code = base64.b32encode(secrets.token_bytes(5)).decode("ascii")
    number = "ELM-" + code[:4] + "-" + code[4:]
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temp:
        name = Path(temp.name)
        try:
            temp.write(json.dumps(report, separators=(",",":")).encode("ascii"))
            temp.flush()
            os.fsync(temp.fileno())
        except BaseException:
            name.unlink(missing_ok=True)
            raise
    try:
        os.link(name, directory / (number + ".json"))
    finally:
        name.unlink(missing_ok=True)
    return number


def register_diagnostics(app, store, client_address):
    @app.post("/api/desktop/diagnostics")
    async def intake(request: Request):
        def error(code, status):
            return JSONResponse({"error":code},status,headers=HEADERS)
        directory = os.environ.get("EDITORLM_DESKTOP_DIAGNOSTIC_DIRECTORY")
        if not directory or not diagnostics_enabled():
            return error("desktop_unavailable",404)
        if request.headers.get("content-type", "").split(";")[0] != "application/json":
            return error("expected_json",415)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 3000:
                return error("report_too_large",413)
            raw.extend(chunk)
        try:
            report = json.loads(raw)
        except (ValueError, UnicodeError, RecursionError):
            return error("invalid_report",400)
        if not valid_report(report):
            return error("invalid_report",400)
        address = client_address(request)
        # Authentication problems can themselves be reported from the locked screen.
        # Use the address only in a rate bucket; never add it to the support report.
        with store.transaction() as tx:
            if not tx.allow(record_id("desktop-diagnostics:"+address),5,900):
                return error("rate_limited",429)
            if not tx.allow(record_id("desktop-diagnostics-total"),120,3600):
                return error("rate_limited",429)
        try:
            number = store_report(Path(directory), report)
        except OSError:
            return error("support_unavailable",503)
        return JSONResponse({"supportNumber":number},201,headers=HEADERS)


def report_counts(directory, *, days=30, now=None):
    """Count reports, never infer users. Use server receipt time and fixed fields only."""
    if not 1 <= days <= 90:
        raise ValueError("Expected between 1 and 90 days")
    if not directory.is_dir():
        raise FileNotFoundError("Desktop diagnostics storage is unavailable")
    cutoff = (time.time() if now is None else now) - days * 86400
    versions, issues = Counter(), Counter()
    skipped = 0
    for entry in directory.iterdir():
        if not re.fullmatch(r"ELM-[A-Z2-7]{4}-[A-Z2-7]{4}\.json", entry.name):
            continue
        try:
            info = entry.lstat()
            if info.st_mtime < cutoff:
                continue
            if entry.is_symlink() or not entry.is_file() or info.st_size > 4096:
                raise ValueError()
            report = json.loads(entry.read_bytes())
            if not valid_report(report):
                raise ValueError()
        except (ValueError, UnicodeError, OSError, RecursionError):
            skipped += 1
            continue
        if report["base"] == "0.0.0":
            continue  # Synthetic health checks.
        versions[report["platform"] + "/" + report["components"]] += 1
        issues.update({event["code"] for event in report["events"]}
                      - {"startup", "workbench_ready", "workspace_ready"})
    return {"days": days, "received": sum(versions.values()), "versions": dict(versions),
            "reports_by_issue": dict(issues), "unreadable": skipped}


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Summarize approved EditorLM Desktop support reports")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--directory", type=Path,
                        default=Path(os.environ.get("EDITORLM_DESKTOP_DIAGNOSTIC_DIRECTORY") or "/var/lib/editorlm-desktop-diagnostics"))
    options = parser.parse_args()
    print(json.dumps(report_counts(options.directory, days=options.days), sort_keys=True))
