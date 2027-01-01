from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
from test_desktop_component_policy import fixture_key, release, base_installer
from io import BytesIO
from zipfile import ZipFile
import hashlib
import school_package
import logging
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi.responses import HTMLResponse
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from desktop_downloads import DesktopDownloads, available_installers, installer_store, released_catalog
from landing_routes import register_landing_routes
from website_routes import register_website_routes
from web_app import SafeRequests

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
        # Match the service's delegation window using the same UTC clock as the download.
        signed_start = (now - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
        signed_expiry = (now + timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M:%SZ")
        storage.current_key = lambda: {"SignedOid":"oid","SignedTid":"tid","SignedStart":signed_start,"SignedExpiry":signed_expiry,
            "SignedService":"b","SignedVersion":"2021-12-02","Value":"eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHg="}
        self.storage=storage
        row={"version":"2.6.76","file":"EditorLM-Setup-2.6.76.exe","bytes":123,"sha256":"a"*64}
        self.service=DesktopDownloads(sessions,provider,self.gateway,SimpleNamespace(transaction=transaction),storage,lambda:{"windows":row})
        app=FastAPI()
        app.add_middleware(SafeRequests, origin="https://test-account.editorlm.com")
        register_landing_routes(app,"https://test-account.editorlm.com",downloads=self.service)
        self.client=TestClient(app,follow_redirects=False)
        self.addCleanup(self.client.close)
        patcher=patch.dict(os.environ,{"EDITORLM_DESKTOP_PILOT_EMAILS":"user@example.test"})
        patcher.start()
        self.addCleanup(patcher.stop)

    @staticmethod
    def anonymous():
        raise BrowserFault("browser_sign_in_required")

    def test_school_requires_an_explicit_account_even_during_public_desktop_trial(self):
        self.client.cookies.set(SESSION_COOKIE, "cookie")
        url = "/download/school-mcp"
        headers = {"authorization": "Bearer member"}
        setting = "EDITORLM_SCHOOL_MCP_USER_IDS"
        other = "22222222-2222-4222-8222-222222222222"
        self.billing["desktop_access"] = True
        with patch.dict(os.environ, {"EDITORLM_DESKTOP_PUBLIC_TRIAL": "true"}):
            os.environ.pop(setting, None)
            for rule in (None, "", " ", "*", "not-" + USER, other, USER + ",*", USER + ",", "bad," + USER):
                if rule is not None:
                    os.environ[setting] = rule
                self.assertNotIn("School MCP", self.client.get("/download").text)
                self.assertEqual(self.client.get(url).status_code, 403)
                for part in ("access", "manifest", "bundle"):
                    self.assertEqual(self.client.get(url + "/" + part, headers=headers).status_code, 403)
            os.environ[setting] = other + ", " + USER.upper()
            self.assertIn("School MCP", self.client.get("/download").text)
            self.assertNotIn(url, self.client.get("/download").text)
            self.assertEqual(self.client.get(url).status_code, 403)
            self.assertEqual(self.client.get(url, headers=headers).status_code, 403)
            self.assertEqual(self.client.get(url + "?platform=windows").status_code, 400)
            self.assertEqual(self.client.get(url + "/access?user=" + USER, headers=headers).status_code, 400)
            granted = self.client.get(url + "/access", headers=headers)
            self.assertEqual(granted.headers["cache-control"], "no-store")
            self.assertEqual(granted.json(), {"kind": "editorlm.school-access.v1", "version": school_package.VERSION,
                                              "allowed": True, "subject": USER})
            self.billing["desktop_access"] = False
            for part in ("access", "manifest", "bundle"):
                self.assertEqual(self.client.get(url + "/" + part, headers=headers).status_code, 403)
            self.client.cookies.clear()
            self.assertNotEqual(self.client.get(url).status_code, 200)
        with ZipFile(BytesIO(school_package.archive())) as archive:
            self.assertEqual(archive.namelist(), ["EditorLM-School-MCP/" + name for name in school_package.FILES])
            self.assertIsNone(archive.testzip())
            for info in archive.infolist():
                self.assertEqual((info.create_system, info.external_attr >> 16), (3, 0o100644))

    def test_private_component_catalog_never_replaces_regular_updates_for_other_accounts(self):
        def catalog(version):
            return json.dumps({"windows": release(key, "windows", version=version)})
        url = "/download/components?platform=windows"
        headers = {"authorization":"Bearer member"}
        self.billing["desktop_access"] = True
        with TemporaryDirectory() as folder:
            regular, private = Path(folder) / "regular", Path(folder) / "private"
            key = fixture_key(self, folder)
            regular.write_text(catalog("2.7.45"))
            private.write_text(catalog("2.7.47"))
            with patch.dict(os.environ, {"EDITORLM_DESKTOP_COMPONENT_CATALOG":str(regular),
                                         "EDITORLM_SCHOOL_WINDOWS_COMPONENT_CATALOG":str(private),
                                         "EDITORLM_DESKTOP_PUBLIC_TRIAL":"true",
                                         "EDITORLM_SCHOOL_MCP_USER_IDS":USER}):
                def expect(version):
                    result = self.client.get(url, headers=headers)
                    self.assertEqual(result.status_code, 303)
                    self.assertIn("EditorLM-Components-" + version + ".json.gz", result.headers["location"])
                expect("2.7.47")
                original = self.service.provider.verified_user.return_value
                self.service.provider.verified_user.return_value = dict(original, id="22222222-2222-4222-8222-222222222222")
                expect("2.7.45")
                self.service.provider.verified_user.return_value = original
                regular.write_text(catalog("2.7.48"))
                expect("2.7.48")
                private.write_text("{}")
                expect("2.7.48")
                private.write_text("bad")
                expect("2.7.48")
                self.billing["desktop_access"] = False
                self.assertEqual(self.client.get(url, headers=headers).status_code, 403)

    def test_mac_components_require_live_access_and_signed_release_without_school(self):
        url = "/download/components?platform=macos"
        headers = {"authorization": "Bearer member"}
        self.billing["desktop_access"] = True
        with TemporaryDirectory() as folder:
            key = fixture_key(self, folder)
            catalog, installers = Path(folder)/"components", Path(folder)/"installers"
            installers.write_text(json.dumps({"macos": base_installer()}))
            mac = release(key, "macos", minBase="2.7.45")
            catalog.write_text(json.dumps({"macos": mac, "windows": release(key, "windows")}))
            with patch.dict(os.environ, {"EDITORLM_DESKTOP_PUBLIC_TRIAL": "true",
                                         "EDITORLM_DESKTOP_RELEASE_CATALOG": str(installers),
                                         "EDITORLM_DESKTOP_COMPONENT_CATALOG": str(catalog)}, clear=True):
                self.assertEqual(self.client.get(url).status_code, 303)
                self.assertIn("/sign-in", self.client.get(url).headers["location"])
                response = self.client.get(url, headers=headers)
                self.assertEqual(response.status_code, 303)
                self.assertEqual(urlsplit(response.headers["location"]).path,
                                 "/desktop-installers/2.7.48/macos/EditorLM-Components-2.7.48.json.gz")
                self.assertEqual(self.client.get("/download/school-mcp/access", headers=headers).status_code, 403)
                self.billing["desktop_access"] = False
                self.assertEqual(self.client.get(url, headers=headers).status_code, 403)
                self.billing["desktop_access"] = True
                mac["state"] = "verified"
                catalog.write_text(json.dumps({"macos": mac}))
                self.assertEqual(self.client.get(url, headers=headers).status_code, 404)

    def test_school_distribution_never_imports_personal_files_or_teacher_identity(self):
        archive, bundle = school_package.archive(), school_package.bundle()
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for name in school_package.FILES:
                (root / name).write_bytes((school_package.ROOT / name).read_bytes())
            for name in ('mashov.dpapi', 'mashov.' + 'a'*64 + '.dpapi', 'classroom-oauth.json',
                         'classroom-service.json', 'Cookies', 'config.toml'):
                (root / name).write_bytes(b'private-test-only')
            with patch.object(school_package, 'ROOT', root), patch.dict(os.environ, {
                'EDITORLM_SCHOOL_MCP_USER_IDS': USER + ',22222222-2222-4222-8222-222222222222', 'EDITORLM_DESKTOP_OWNER': 'fake-owner',
                'EDITORLM_CLASSROOM_DESKTOP_CLIENT_ID': '', 'EDITORLM_CLASSROOM_DESKTOP_CLIENT_SECRET': ''
            }):
                self.assertEqual(school_package.archive(), archive)
                self.assertEqual(school_package.bundle(), bundle)
                for user in (USER, '22222222-2222-4222-8222-222222222222'):
                    self.service.provider.verified_user.return_value = {'id':user,'email':'user@example.test'}
                    headers = {'authorization':'Bearer member'}
                    result = self.client.get('/download/school-mcp/manifest', headers=headers)
                    self.assertEqual(result.status_code, 200)
                    self.assertIsNone(result.json()['classroom'])
                    self.assertNotIn(user, result.text)
                    self.assertEqual(self.client.get('/download/school-mcp/bundle', headers=headers).content, bundle)
                self.billing['plan_active'] = False
                for route in ('manifest', 'bundle'):
                    self.assertEqual(self.client.get('/download/school-mcp/' + route, headers=headers).status_code, 403)

    def test_school_app_identity_only_for_eligible_clients(self):
        endpoint = "/download/school-mcp/manifest"
        headers = {"authorization": "Bearer member"}
        env = {"EDITORLM_SCHOOL_MCP_USER_IDS": USER, "EDITORLM_CLASSROOM_DESKTOP_CLIENT_ID":
               "123-example.apps.googleusercontent.com", "EDITORLM_CLASSROOM_DESKTOP_CLIENT_SECRET": "example"}
        with patch.dict(os.environ, env):
            result = self.client.get(endpoint, headers=headers)
            self.assertEqual(result.headers["cache-control"], "no-store")
            self.assertEqual(result.json()["classroom"], {"installed": {
                "client_id": env["EDITORLM_CLASSROOM_DESKTOP_CLIENT_ID"], "client_secret": "example"}})
            self.assertNotIn(b"123-example.apps.googleusercontent.com", school_package.bundle())
            self.assertNotIn("classroom", school_package.manifest())
            os.environ["EDITORLM_CLASSROOM_DESKTOP_CLIENT_ID"] = "invalid"
            self.assertIsNone(self.client.get(endpoint, headers=headers).json()["classroom"])
            os.environ["EDITORLM_SCHOOL_MCP_USER_IDS"] = ""
            self.assertEqual(self.client.get(endpoint, headers=headers).status_code, 403)

    def test_school_native_install_checks_access_again_at_download(self):
        root = "/download/school-mcp/"
        headers = {"authorization": "Bearer member"}
        self.client.cookies.set(SESSION_COOKIE, "cookie")
        for suffix in ("access", "manifest", "bundle"):
            self.assertEqual(self.client.get(root + suffix).status_code, 401)
        with patch.dict(os.environ, {"EDITORLM_SCHOOL_MCP_USER_IDS": USER}):
            manifest = self.client.get(root + "manifest", headers=headers).json()
            self.limit.allow.assert_not_called()
            os.environ["EDITORLM_SCHOOL_MCP_USER_IDS"] = ""
            for suffix in ("access", "manifest", "bundle"):
                self.assertEqual(self.client.get(root + suffix, headers=headers).status_code, 403)
            self.limit.allow.assert_not_called()
            os.environ["EDITORLM_SCHOOL_MCP_USER_IDS"] = USER
            response = self.client.get(root + "bundle", headers=headers)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertEqual(manifest["bytes"], len(response.content))
            self.assertEqual(manifest["sha256"], hashlib.sha256(response.content).hexdigest())
            self.limit.allow.return_value = False
            self.assertEqual(self.client.get(root + "bundle", headers=headers).status_code, 429)
            self.billing["plan_active"] = False
            self.assertEqual(self.client.get(root + "manifest", headers=headers).status_code, 403)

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
        self.assertEqual(r.headers.get_list("cache-control"), ["no-store"])
        self.assertEqual(r.headers.get_list("referrer-policy"), ["no-referrer"])
        url=urlsplit(r.headers["location"])
        self.assertEqual((url.scheme,url.hostname,url.path),("https","pilotinstaller.blob.core.windows.net","/desktop-installers/2.6.76/windows/EditorLM-Setup-2.6.76.exe"))
        q=parse_qs(url.query)
        self.assertEqual((q["sr"],q["sp"],q["spr"]),(["b"],["r"],["https"]))
        self.assertEqual(q["rscd"],['attachment; filename="EditorLM-Setup-2.6.76.exe"'])

        def timestamp(name):
            self.assertEqual(len(q[name]), 1)
            return datetime.fromisoformat(q[name][0].replace("Z", "+00:00"))
        start, expiry = timestamp("st"), timestamp("se")
        self.assertLessEqual(timestamp("skt"), start)
        self.assertLessEqual(start, self.now)
        self.assertLess(self.now, expiry)
        self.assertLessEqual(expiry, timestamp("ske"))
        self.assertAlmostEqual((expiry - self.now).total_seconds(), 12 * 60, delta=1)
        self.assertIn(USER,logs.output[0]); self.assertNotIn("sig=",logs.output[0]); self.assertNotIn("https:",logs.output[0])

    def test_invited_browser_resumes_selected_installer_after_consent(self):
        context = SimpleNamespace(locale="en", email="member@example.test", csrf="csrf")
        offer = dict(state="trial_available", review_id="review", offers=[dict(selection="default",
                     name="Desktop trial", credit_units="200000000", duration_unit="month",
                     duration_count=1, capability_ids=[])], legal={k: {"url": "/" + k} for k in ("terms", "privacy")})
        preview = Mock(return_value=(context, offer))
        website = SimpleNamespace(trials=SimpleNamespace(ledger_unit="microcredits"), preview=preview)
        self.billing.update(plan_active=False, desktop_access=False)
        self.billing["overview"]["status"] = "invited"
        with patch.dict(os.environ, {"EDITORLM_DESKTOP_PUBLIC_TRIAL": "true"}):
            app = FastAPI()
            register_landing_routes(app, "https://testserver", downloads=self.service)
            register_website_routes(app, website, "https://testserver",
                                    lambda title, message, **kw: HTMLResponse(title + message + kw["form"]))
            with TestClient(app, base_url="https://testserver", client=("127.0.0.1", 12345), follow_redirects=False) as client:
                client.cookies.set(SESSION_COOKIE, "cookie")
                for platform, label in (("macos", "Mac (Apple Silicon)"), ("windows", "Windows")):
                    with self.subTest(platform=platform):
                        preview.return_value = (context, offer)
                        path = "/download?platform=" + platform
                        response = client.get(path)
                        self.assertEqual((response.status_code, response.headers["location"]), (303, "/register/trial"))
                        form = client.get(response.headers["location"]).text
                        self.assertIn("Email verified", form)
                        self.assertIn('name="consent" value="yes" required', form)
                        self.assertIn('type="hidden" name="selection"', form)
                        self.assertNotIn('type="radio"', form)
                        self.assertLess(form.index('Activate the free trial'), form.index('How do the credits work?'))
                        self.limit.allow.assert_not_called()
                        preview.return_value = (context, dict(state="trial_activated", plan_name="Desktop trial",
                                                              credit_units="200000000"))
                        with patch("desktop_downloads.available_installers", return_value={platform: {"signatureStatus": "verified"}}):
                            self.assertIn(f'href="{path}">Download EditorLM for {label}', client.get("/register/trial").text)
                self.assertEqual(client.get(path, headers={"authorization": "Bearer member"}).status_code, 403)
                self.billing["overview"]["status"] = "suspended"
                blocked = client.get(path)
                self.assertEqual(blocked.status_code, 403)
                self.assertIn('href="/assets/account.css"', blocked.text)
                self.assertIn('href="/account">View my account', blocked.text)

    def test_expired_or_missing_windows_approval_keeps_signed_mac_available_only(self):
        self.billing["desktop_access"] = True
        self.service.catalog = available_installers
        windows = dict(state="released", version="1.2.3", file="EditorLM-Setup-1.2.3.exe",
                       bytes=123, sha256="a"*64, signatureVerified=False, signatureStatus="unsigned")
        mac = dict(windows, file="EditorLM-Setup-1.2.3.pkg", signatureVerified=True,
                   signatureStatus="verified", notarized=True)
        approval = {k: windows[k] for k in ("version", "file", "bytes", "sha256")}
        approval.update(platform="windows", approvedBy="fixture", pairedInstallersVerified=True,
                        cleanWindowsVerified=True, bothPlatformsAccessVerified=True,
                        approvedAt=(self.now - timedelta(days=2)).isoformat(),
                        expiresAt=(self.now - timedelta(days=1)).isoformat())
        with TemporaryDirectory() as folder:
            catalog, receipt = Path(folder)/"test.json", Path(folder)/"receipt.json"
            catalog.write_text(json.dumps({"windows":windows, "macos":mac}))
            config = {"EDITORLM_DESKTOP_PUBLIC_TRIAL":"true", "EDITORLM_DESKTOP_RELEASE_CATALOG":str(catalog),
                      "EDITORLM_DESKTOP_UNSIGNED_WINDOWS_APPROVAL":str(receipt)}
            with patch.dict(os.environ, config, clear=True):
                headers = {"authorization":"Bearer member","user-agent":"Windows NT 10.0"}
                for state, content in (("missing", None), ("expired", json.dumps(approval)), ("unreadable","{")):
                    with self.subTest(state=state):
                        if content is not None:
                            receipt.write_text(content)
                        with self.assertRaises((ValueError,OSError)):
                            released_catalog()
                        self.assertEqual(set(available_installers()), {"macos"})
                        chooser = self.client.get("/download", headers=headers)
                        self.assertIn('href="/download?platform=macos"', chooser.text)
                        self.assertNotIn('href="/download?platform=windows"', chooser.text)
                        self.assertIn("Windows installer is temporarily unavailable", chooser.text)
                        blocked = self.client.get("/download?platform=windows", headers=headers)
                        self.assertEqual((blocked.status_code, blocked.json()["error"]), (404, "installer_not_released"))
                        self.assertNotIn("location", blocked.headers)
                self.limit.allow.assert_not_called()
                allowed = self.client.get("/download?platform=macos", headers=headers)
                self.assertEqual(allowed.status_code, 303)
                self.assertTrue(urlsplit(allowed.headers["location"]).path.endswith("/macos/EditorLM-Setup-1.2.3.pkg"))
                approval["expiresAt"] = (self.now + timedelta(hours=1)).isoformat()
                receipt.write_text(json.dumps(approval))
                self.assertEqual(available_installers(), released_catalog())
                self.assertEqual(available_installers()["windows"]["signatureStatus"], "unsigned")
                approval["sha256"] = "b"*64
                receipt.write_text(json.dumps(approval))
                self.assertEqual(set(available_installers()), {"macos"})

    @contextmanager
    def private_preview(self):
        from desktop_lease import register_desktop_lease
        from secret_records import record_id
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        import base64

        self.billing["desktop_access"] = True
        self.service.catalog = available_installers
        site = FastAPI()
        register_desktop_lease(site, self.service.provider, self.gateway)
        active = dict(version="1.2.9", file="EditorLM-Setup-1.2.9.exe", bytes=456, sha256="a"*64,
                      signatureVerified=True, state="released")
        mac = dict(active, file="EditorLM-Setup-1.2.9.pkg", notarized=True)
        row = dict(version="1.2.10", file="EditorLM-Setup-1.2.10.exe", bytes=987, sha256="c"*64)
        select = dict(userSha256=record_id("desktop-windows-preview:" + USER), baseSha256=active["sha256"],
                      start=int(self.now.timestamp()), windows=row)
        approval = dict(row, platform="windows", approvedBy="fixture", pairedInstallersVerified=True,
                        cleanWindowsVerified=True, bothPlatformsAccessVerified=True,
                        approvedAt=(self.now - timedelta(minutes=1)).isoformat(),
                        expiresAt=(self.now + timedelta(hours=8)).isoformat())
        with TemporaryDirectory() as folder:
            catalog = Path(folder)/"desktop-releases.json"
            catalog.write_text(json.dumps(dict(windows=active, macos=mac)))
            choice = Path(folder)/"desktop-windows-preview.json"
            receipt = Path(folder)/"desktop-windows-preview-approval.json"
            choice.write_text(json.dumps(select))
            receipt.write_text(json.dumps(approval))
            key = Ed25519PrivateKey.generate()
            config = {"EDITORLM_DESKTOP_PUBLIC_TRIAL":"true", "EDITORLM_DESKTOP_RELEASE_CATALOG":str(catalog),
                      "EDITORLM_DESKTOP_LEASE_PRIVATE_KEY":base64.b64encode(key.private_bytes_raw()).decode()}
            with patch.dict(os.environ, config, clear=True), TestClient(site) as lease:
                yield lease, choice, receipt, select, approval

    def test_only_the_selected_native_account_discovers_and_downloads_the_preview(self):
        with self.private_preview() as (lease, choice, receipt, select, approval):
            auth = {"authorization":"Bearer member"}
            regular = available_installers()
            self.assertEqual(regular["windows"]["version"], "1.2.9")
            expected = dict(select["windows"], signatureStatus="unsigned", path="/download?platform=windows")
            for subject in ("someone-else", USER, "someone-else"):
                self.service.provider.verified_user.return_value = {"id":subject, "email":"user@example.test"}
                with self.subTest(subject=subject):
                    data = lease.post("/api/desktop/entitlement", headers=auth).json()
                    row = expected if subject == USER else regular["windows"]
                    self.assertEqual(data["releases"], dict(regular, windows=row))
                    self.assertNotIn(select["userSha256"], json.dumps(data))
                    for platform in ("windows", "macos"):
                        url = "/download?platform=" + platform
                        response = self.client.get(url, headers=auth)
                        self.assertEqual(response.status_code, 303)
                        self.assertEqual(urlsplit(response.headers["location"]).path,
                                         "/desktop-installers/" + data["releases"][platform]["version"] +
                                         "/" + platform + "/" + data["releases"][platform]["file"])
                        self.client.cookies.set(SESSION_COOKIE, "cookie")
                        browser = self.client.get(url)
                        self.assertTrue(urlsplit(browser.headers["location"]).path.endswith("/" + regular[platform]["file"]))
                    self.assertNotIn("1.2.10", self.client.get("/download", headers=auth).text)
                    self.assertEqual(self.client.get("/download?platform=windows&preview=1", headers=auth).status_code, 400)
                    self.assertEqual(available_installers(), regular)

    def test_preview_cannot_replace_entitlement_or_the_download_limit(self):
        with self.private_preview() as (lease, *_):
            auth = {"authorization":"Bearer member"}
            self.billing["desktop_access"] = False
            self.assertEqual(lease.post("/api/desktop/entitlement", headers=auth).status_code, 403)
            self.assertEqual(self.client.get("/download?platform=windows", headers=auth).status_code, 403)
            self.limit.allow.assert_not_called()
            self.billing["desktop_access"] = True
            self.limit.allow.return_value = False
            response = self.client.get("/download?platform=windows", headers=auth)
            self.assertEqual(response.status_code, 429)
            self.assertNotIn("location", response.headers)

    def test_invalid_or_stale_preview_always_returns_the_normal_catalog(self):
        with self.private_preview() as (lease, choice, receipt, select, approval):
            from desktop_downloads import native_installers
            live = available_installers()
            valid = select["windows"]
            def unchanged():
                self.assertEqual(native_installers(live, USER), live)
                self.assertEqual(native_installers({"macos":live["macos"]}, USER), {"macos":live["macos"]})
            for payload in ("{", "[]", "0"*5000, "["*1250 + "]"*1250):
                choice.write_text(payload)
                unchanged()
            for delta in ({"userSha256":"*"}, {"baseSha256":"d"*64}, {"extra":"macos"}, {"start":True},
                          {"start":select["start"]+600}, {"start":select["start"]-21601}):
                choice.write_text(json.dumps(dict(select, **delta)))
                unchanged()
            for delta in ({"version":"1.2.8", "file":"EditorLM-Setup-1.2.8.exe"},
                          {"file":"../test.exe"}, {"bytes":True}, {"bytes":0}, {"sha256":"a"*64},
                          {"signatureVerified":True}, {"version":"new"}, {"path":"/elsewhere"}):
                choice.write_text(json.dumps(dict(select, windows=dict(valid, **delta))))
                receipt.write_text(json.dumps(dict(approval, **delta)))
                unchanged()
            choice.write_text(json.dumps(select))
            for delta in ({"sha256":"f"*64}, {"cleanWindowsVerified":False}, {"bytes":456},
                          {"pairedInstallersVerified":False}, {"bothPlatformsAccessVerified":False},
                          {"expiresAt":self.now.isoformat()}, {"approvedBy":""}):
                receipt.write_text(json.dumps(dict(approval, **delta)))
                unchanged()
            receipt.unlink()
            unchanged()
            auth = {"authorization":"Bearer member"}
            self.assertEqual(lease.post("/api/desktop/entitlement", headers=auth).json()["releases"], live)
            response = self.client.get("/download?platform=windows", headers=auth)
            self.assertTrue(urlsplit(response.headers["location"]).path.endswith("/" + live["windows"]["file"]))
            choice.unlink()
            unchanged()

    def test_invalid_download_guides_browser_and_preserves_api_error(self):
        path = "/download?platform=unknown"
        response = self.client.get(path)
        self.assertEqual(response.status_code, 400)
        self.assertIn('href="/assets/account.css"', response.text)
        self.assertIn('href="/download">View available installers', response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        native = self.client.get(path, headers={"authorization": "Bearer member"})
        self.assertEqual(native.json(), {"error": "unsupported_platform"})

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
