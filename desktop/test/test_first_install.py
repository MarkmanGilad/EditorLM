"""Check the actual first-install fixture before ISCC, without running any installer."""
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch


desktop = Path(__file__).resolve().parents[1]
fixture = runpy.run_path(str(desktop / "test/first_install.py"))
verify = fixture["verify"]
read_setup_log = fixture["read_setup_log"]
verify_language = fixture["verify_language"]


class FirstInstallIsolation(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="QA's setup ")
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name).resolve()
        (self.out / "EditorLM.cs").write_text("class TestApp{}", encoding="utf8")
        for src, dst in (("installer.iss", "stable-fixture.iss"),
                         ("windows-entry-point.iss", "windows-entry-point.iss"),
                         ("installer-he.isl", "installer-he.isl")):
            (self.out / dst).write_bytes((desktop / src).read_bytes())
        self.script = self.out / "windows-entry-point.iss"

    def test_fixed_destination_and_real_upgrade_guard(self):
        def inspect(args, **kwargs):
            self.assertEqual(args[:2], ["ISCC", "/DVersion=9.9.3"])
            target = Path(args[-1])
            self.assertEqual(target.parent.parent, self.out)
            app = str(target.parent / "app")
            setup = target.read_text(encoding="utf8")
            code = target.with_name(self.script.name).read_text(encoding="utf8")
            self.assertIn("DefaultDirName=" + app + "\nUsePreviousAppDir=no\n", setup)
            self.assertIn("ViewerUpgrade := (CompareText(ExpandConstant('{app}'), '" +
                          app.replace("'", "''") + "') = 0) and\n"
                          r"      FileExists(ExpandConstant('{app}\EditorLM.exe'));", code)
            self.assertIn("if ViewerUpgrade then begin", code)
            self.assertIn("try RetireViewerIcon(ExpandConstant('{app}'));", code)
            self.assertIn(r"FileExists(ExpandConstant('{app}\desktop-account.bin'))", code)
            for token in ("{userdesktop}", "{userprograms}", "{userappdata}", "{localappdata}",
                          "[Registry]", "[Icons]", "RefreshOwnedShortcuts(ExpandConstant"):
                self.assertNotIn(token.lower(), (setup + code).lower())
            return subprocess.CompletedProcess(args, 0, "", "")

        with patch.object(tempfile, "tempdir", str(self.out)), patch.object(subprocess, "run", side_effect=inspect) as compiler:
            verify(self.out, "ISCC", compile_only=True)
            compiler.assert_called_once()
        self.assertFalse(list(self.out.glob("entry-*")))

    def test_profile_leaks_or_template_drift_stop_before_compilation(self):
        original = self.script.read_text(encoding="utf8")
        guard = r"ExpandConstant('{localappdata}\Programs\EditorLM Desktop')"
        for changed in (original.replace(guard, "'other'"), original + "\n" + guard,
                        original + "\n{LocalAppData}\\another", original + "\n{userappdata}\\another",
                        original + "\n{userdesktop}", original + "\n{userprograms}"):
            with self.subTest(change=changed[-40:]), patch.object(subprocess, "run") as compiler:
                self.script.write_text(changed, encoding="utf8")
                with self.assertRaisesRegex(ValueError, "Unexpected Inno template|Unisolated setup copy"):
                    verify(self.out, "ISCC", compile_only=True)
                compiler.assert_not_called()

    def test_rejects_unsafe_temporary_path(self):
        with tempfile.TemporaryDirectory(prefix="{app}-", dir=self.out) as unsafe:
            with patch.object(tempfile, "tempdir", unsafe), patch.object(subprocess, "run") as compiler:
                with self.assertRaisesRegex(ValueError, "Unsafe Inno fixture directory"):
                    verify(self.out, "ISCC", compile_only=True)
                compiler.assert_not_called()


class SetupLanguages(unittest.TestCase):
    def test_log_and_visible_labels_for_each_language_and_stage(self):
        def labels(lang, fresh):
            name = "installer-he.isl" if lang == "he" else "installer.iss"
            prefix = "" if lang == "he" else lang + "."
            pairs = dict(s.split("=", 1) for s in (desktop / name).read_text(encoding="utf-8-sig").splitlines()
                         if "=" in s and s.startswith(prefix))
            return dict(LANG=lang, CAPTION=pairs[prefix + ("FirstSetup" if fresh else "UpgradeSetup")].replace("%n", "|"),
                        PROGRESS=pairs[prefix + "InstallProgress"].replace("%1%%", "50%"))

        for language in ("en", "fr", "es", "ar", "he"):
            for fresh in (False, True):
                expected = labels(language, fresh)
                wrong = labels("he" if language == "en" else "en", fresh)
                with self.subTest(language=language, fresh=fresh):
                    text = "".join("12:00:00   QA_" + k + "=" + v + "\r\n" for k, v in expected.items())
                    for encoding in ("utf-8", "utf-8-sig", "utf-16"):
                        _, fields = read_setup_log(text.encode(encoding))
                        verify_language(language, fresh, fields)
                    for key in ("CAPTION", "PROGRESS", "LANG"):
                        with self.assertRaises(AssertionError):
                            verify_language(language, fresh, {**expected, key: wrong[key]})
                    with self.assertRaises(AssertionError):
                        verify_language(language, not fresh, expected)
                    with self.assertRaises(AssertionError):
                        verify_language(language, fresh, {**expected, "CAPTION": expected["CAPTION"] + "\ufffd"})


if __name__ == "__main__":
    unittest.main()
