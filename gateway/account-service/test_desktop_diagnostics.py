import json
import os
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from desktop_diagnostics import register_diagnostics, report_counts


class DesktopDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        self.tx = Mock()
        self.tx.allow.return_value = True
        store = Mock()
        store.transaction.side_effect = lambda: nullcontext(self.tx)
        register_diagnostics(app, store, lambda r: "127.0.0.1")
        self.client = TestClient(app)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        flags = patch.dict(os.environ, {"EDITORLM_DESKTOP_PILOT_EMAILS":"member@example.invalid",
                          "EDITORLM_DESKTOP_DIAGNOSTIC_DIRECTORY":self.tmp.name})
        flags.start()
        self.addCleanup(flags.stop)
        self.report = {"schema":1,"time":1780000000,"platform":"windows","arch":"x64","osVersion":"10.0.26200",
                       "base":"2.6.78","components":"2.6.78","agents":{"codex":"missing","claude":"unknown"},
                       "tools":{"python":True,"node":True,"pandoc":True,"office":True},"access":"locked",
                       "events":[{"code":"account_unavailable","time":1780000000}]}

    def post(self):
        return self.client.post("/api/desktop/diagnostics",json=self.report)

    def test_windows_update_events_accept_only_known_phases(self):
        codes = ["update_window_failed", "update_save_incomplete", "update_windows_waiting",
                 "update_wait_cancelled", "update_windows_timeout", "update_windows_stopped"]
        self.report["events"] = [{"code": code, "time": 1780000000} for code in codes]
        self.assertEqual(self.post().status_code, 201)
        counts = report_counts(Path(self.tmp.name))
        self.assertEqual(counts["reports_by_issue"], dict.fromkeys(codes, 1))
        self.report["events"][1]["code"] = "update_wait_cancelled/private-path"
        self.assertEqual(self.post().status_code, 400)

    def test_operator_counts_reports_once_per_issue_without_identifiers_or_untrusted_strings(self):
        directory = Path(self.tmp.name)
        self.report["events"] += [{"code":"startup","time":0},{"code":"account_unavailable","time":1}]
        receipt = self.post().json()["supportNumber"]
        old = directory / "ELM-ABCD-EFGH.json"
        old.write_text(json.dumps(self.report))
        os.utime(old, (1, 1))
        (directory / "ELM-ABCD-ABCD.json").write_text('{"unexpected":"sensitive data"}')
        self.report["base"] = "0.0.0"
        self.assertEqual(self.post().status_code, 201)
        result = report_counts(directory, days=7)
        self.assertEqual(result, {"days":7,"received":1,"versions":{"windows/2.6.78":1},
                                  "reports_by_issue":{"account_unavailable":1},"unreadable":1})
        self.assertNotIn(receipt, json.dumps(result))
        with self.assertRaises(ValueError):
            report_counts(directory, days=91)

    def test_public_desktop_reports_use_only_fixed_issue_categories(self):
        with patch.dict(os.environ, {"EDITORLM_DESKTOP_PILOT_EMAILS":"", "EDITORLM_DESKTOP_PUBLIC_TRIAL":"true"}):
            for code in ("workspace_ready", "project_setup_failed", "source_locked", "source_pdf_failed",
                         "source_office_failed", "source_email_failed", "source_text_failed", "source_other_failed",
                         "source_ocr_failed", "source_ocr_consent", "source_ocr_allowance", "source_index_failed",
                         "source_review_failed", "source_registry_failed"):
                with self.subTest(code=code):
                    self.report["events"][0]["code"] = code
                    response = self.post()
                    self.assertEqual(response.status_code, 201)
                    stored = Path(self.tmp.name) / (response.json()["supportNumber"] + ".json")
                    self.assertEqual(json.loads(stored.read_text()), self.report)
            for code in ("source_fred.pdf", "source_other_failed\nprivate", "user@example.invalid", "workspace"):
                self.report["events"][0]["code"] = code
                self.assertEqual(self.post().status_code, 400)

    def test_locked_pilot_receives_number_after_storage(self):
        result = self.post()
        self.assertEqual(result.status_code,201)
        number = result.json()["supportNumber"]
        self.assertRegex(number,r"^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$")
        self.assertEqual(json.loads((Path(self.tmp.name)/(number+".json")).read_text()),self.report)
        self.assertEqual(result.headers["cache-control"],"no-store")
        self.tx.allow.return_value = False
        self.assertEqual(self.post().status_code,429)
        self.assertEqual(len(list(Path(self.tmp.name).iterdir())),1)

    def test_refuse_raw_logs_paths_and_unknown_nested_fields(self):
        for change in ({"message":"secret@example.invalid"},{"osVersion":"/home/fake/document.pdf"},
                       {"events":[{"code":"raw exception","time":1780000000}]},
                       {"agents":{"codex":"1.2.3","claude":"1.0.0","token":"synthetic"}}):
            with self.subTest(change=change), patch.dict(self.report,change):
                self.assertEqual(self.post().status_code,400)
        self.assertEqual(list(Path(self.tmp.name).iterdir()),[])
        with patch.dict(os.environ,{"EDITORLM_DESKTOP_DIAGNOSTIC_DIRECTORY":""}):
            self.assertEqual(self.post().status_code,404)
