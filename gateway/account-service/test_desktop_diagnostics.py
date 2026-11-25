import json
import os
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from desktop_diagnostics import register_diagnostics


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
