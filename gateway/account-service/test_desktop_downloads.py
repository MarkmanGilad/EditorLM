from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import logging
import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI
from fastapi.testclient import TestClient
from browser_sessions import BrowserFault
from desktop_downloads import DesktopDownloads, installer_store
from landing_routes import register_landing_routes

USER = "83b72552-0325-49ed-a02f-183265138f3c"


class DownloadTests(unittest.TestCase):
    def setUp(self):
        now = datetime.now(timezone.utc)
        self.billing = {"plan_active": True, "balance_unit": "microcredits", "overview":{"status":"active"},
            "plan":{"as_of":now.isoformat(),"administrator_access":False,"assignment":{"status":"active","ends_at":(now+timedelta(days=1)).isoformat()}},
            "next_change_at":None}
        sessions = Mock()
        sessions.read.side_effect = lambda cookie: SimpleNamespace(access_token="member") if cookie == "cookie" else self.anonymous()
        self.gateway = Mock()
        self.gateway.billing.return_value = self.billing
        provider = Mock()
        provider.verified_user.return_value = {"id":USER,"email":"user@example.test"}
        self.limit = Mock()
        self.limit.allow.return_value = True
        @contextmanager
        def transaction():
            yield self.limit
        storage = installer_store("pilotinstaller")
        storage.clock = lambda: now.timestamp()
        self.now = now
        storage.current_key = lambda: {"SignedOid":"oid","SignedTid":"tid","SignedStart":"2026-01-01T00:00:00Z","SignedExpiry":"2027-01-01T00:00:00Z",
            "SignedService":"b","SignedVersion":"2021-12-02","Value":"eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHg="}
        self.storage=storage
        row={"version":"2.6.76","file":"EditorLM-Setup-2.6.76.exe","bytes":123,"sha256":"a"*64}
        self.service=DesktopDownloads(sessions,provider,self.gateway,SimpleNamespace(transaction=transaction),storage,lambda:{"windows":row})
        app=FastAPI()
        register_landing_routes(app,"https://test-account.editorlm.com",downloads=self.service)
        self.client=TestClient(app,follow_redirects=False)
        self.addCleanup(self.client.close)
        patcher=patch.dict(os.environ,{"EDITORLM_DESKTOP_PILOT_EMAILS":"user@example.test"})
        patcher.start()
        self.addCleanup(patcher.stop)

    @staticmethod
    def anonymous():
        raise BrowserFault("browser_sign_in_required")

    def test_authentication_no_cache_and_expiry(self):
        r=self.client.get("/download?platform=windows")
        self.assertEqual((r.status_code,r.headers["location"],r.headers["cache-control"]),(303,"/sign-in","no-store"))
        self.billing["plan_active"]=False
        r=self.client.get("/download?platform=windows",headers={"authorization":"Bearer member"})
        self.assertEqual(r.status_code,403)
        self.limit.allow.assert_not_called()

    def test_exact_blob_read_permission_expiry_and_redacted_audit(self):
        with self.assertLogs("editorlm.desktop.download",logging.INFO) as logs:
            r=self.client.get("/download?platform=windows",headers={"authorization":"Bearer member"})
        self.assertEqual(r.status_code,303)
        url=urlsplit(r.headers["location"])
        self.assertEqual((url.scheme,url.hostname,url.path),("https","pilotinstaller.blob.core.windows.net","/desktop-installers/2.6.76/windows/EditorLM-Setup-2.6.76.exe"))
        q=parse_qs(url.query)
        self.assertEqual((q["sr"],q["sp"],q["spr"]),(["b"],["r"],["https"]))
        self.assertEqual(q["rscd"],['attachment; filename="EditorLM-Setup-2.6.76.exe"'])
        self.assertAlmostEqual((datetime.fromisoformat(q["se"][0].replace("Z","+00:00"))-self.now).total_seconds(),720,delta=1)
        self.assertIn(USER,logs.output[0]); self.assertNotIn("sig=",logs.output[0]); self.assertNotIn("https:",logs.output[0])

    def test_verified_mac_replaces_placeholder_for_authenticated_pilot_user(self):
        self.billing["desktop_access"] = True
        self.service.catalog = lambda: {"macos": {
            "version": "2.7.19", "file": "EditorLM-Setup-2.7.19.pkg", "bytes": 123, "sha256": "b" * 64,
        }}
        with patch.dict(os.environ, {"EDITORLM_DESKTOP_PUBLIC_TRIAL": "true"}):
            headers = {"authorization": "Bearer member", "user-agent": "Macintosh"}
            page = self.client.get("/download", headers=headers)
            self.assertIn('href="/download?platform=macos"', page.text)
            self.assertNotIn("Coming soon", page.text)
            response = self.client.get("/download?platform=macos", headers=headers)
            self.assertEqual(response.status_code, 303)
            self.assertEqual(urlsplit(response.headers["location"]).path,
                             "/desktop-installers/2.7.19/macos/EditorLM-Setup-2.7.19.pkg")

    def test_platform_choice_invalid_redirect_and_limits(self):
        headers={"authorization":"Bearer member","user-agent":"Windows"}
        self.assertIn("/download?platform=windows",self.client.get("/download",headers=headers).text)
        for query in ("platform=linux","platform=windows&next=https://example.test","platform=macos&platform=windows"):
            response=self.client.get("/download?"+query,headers=headers)
            self.assertEqual(response.status_code,400)
            self.assertNotIn("location",response.headers)
        self.assertEqual(self.client.get("/download?platform=macos",headers=headers).status_code,404)
        self.limit.allow.return_value=False
        self.assertEqual(self.client.get("/download?platform=windows",headers=headers).status_code,429)
