"""Use the account-service Python environment and synthetic reports only."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gateway/account-service"))
from desktop_diagnostics import store_report

ticket_status = runpy.run_path(str(Path(__file__).with_name("desktop-support-ticket.py")))["ticket_status"]


def digest(number):
    return hashlib.sha256(number.encode("ascii")).hexdigest()


class SupportTicketTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        self.report = {"schema": 1, "time": 123, "platform": "windows", "arch": "x64",
                       "osVersion": "unknown", "base": "2.7.24", "components": "2.7.28",
                       "agents": {"codex": "missing", "claude": "unknown"},
                       "tools": {"office": False, "python": True, "pandoc": True, "node": True},
                       "access": "open", "events": [{"code": code, "time": 234} for code in
                           ("startup", "workbench_ready", "workspace_ready", "source_office_failed",
                            "source_office_failed", "source_locked")]}
        self.target = self.directory / "ELM-ABCD-2345.json"
        self.key = digest(self.target.stem)

    def test_receipt_uses_server_timestamp_and_does_not_open_other_reports(self):
        store_report(self.directory, self.report)
        number = store_report(self.directory, self.report)
        target = self.directory / (number + ".json")
        os.utime(target, (1798012345, 1798012345))
        with patch("builtins.open", wraps=open) as opened:
            answer = ticket_status(self.directory, digest(number))
            self.assertEqual([call.args[0] for call in opened.call_args_list], [target])
        self.assertEqual(answer, {"state": "received", "version": "windows/2.7.28",
                                  "received": 1798012345, "issues": ["source_locked", "source_office_failed"]})

    def test_valid_report_without_events_or_component_version(self):
        self.report.update(platform="macos", arch="arm64", events=[], components="unknown")
        self.target.write_text(json.dumps(self.report))
        answer = ticket_status(self.directory, self.key)
        self.assertEqual(answer["version"], "macos/unknown")
        self.assertEqual(answer["issues"], [])

    def test_invalid_key_or_missing_storage_are_not_missing_tickets(self):
        for key in ("", "f" * 63, "f" * 64 + "\n", "s" * 64):
            with self.assertRaises(ValueError):
                ticket_status(self.directory, key)
        with self.assertRaises(FileNotFoundError):
            ticket_status(self.directory / "absent", self.key)
        (self.directory / "ELM-ABCD-2345.bak").write_text("other")
        self.assertEqual(ticket_status(self.directory, self.key), {"state": "missing"})

    def test_corrupt_file_unexpected_data_and_directory_are_not_receipts(self):
        for value in (b"\xff", b"not json", b" " * 4100 + json.dumps(self.report).encode(),
                      json.dumps({**self.report, "id": "private"}).encode(),
                      json.dumps({**self.report, "events": [{"code": "private", "time": 3}]}).encode()):
            self.target.write_bytes(value)
            self.assertEqual(ticket_status(self.directory, self.key), {"state": "unreadable"})
        self.target.unlink()
        self.target.mkdir()
        self.assertEqual(ticket_status(self.directory, self.key), {"state": "unreadable"})

    def test_linked_files_are_rejected_before_opening(self):
        target = self.directory / "other"
        target.write_text(json.dumps(self.report))
        try:
            self.target.symlink_to(target)
        except OSError:
            # Windows may require special privileges to create a symlink.
            self.target.touch()
            with patch.object(Path, "lstat", return_value=os.stat_result((0o120777,) + (0,) * 9)):
                self.assertEqual(ticket_status(self.directory, self.key), {"state": "unreadable"})
            return
        self.assertEqual(ticket_status(self.directory, self.key), {"state": "unreadable"})


if __name__ == "__main__":
    unittest.main()
