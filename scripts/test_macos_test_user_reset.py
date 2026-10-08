"""Test the reset script only in disposable fixtures; never run it on a Mac user."""
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "installer/macos/Reset-EditorLM-Test-User.command"
BASH = shutil.which("bash") if sys.platform != "win32" else "C:/Program Files/Git/bin/bash.exe"


def shell_path(path):
    value = str(path).replace("\\", "/")
    if sys.platform == "win32":
        value = "/" + value[0].lower() + value[2:]
    return value


@unittest.skipUnless(BASH and Path(BASH).is_file(), "Existing Bash required; do not install one for this test")
class ResetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="editorlm-reset-fixture-")
        self.root = Path(self.temp.name)
        self.home = self.root / "gilad"
        self.home.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def run_shell(self, body):
        # Source definitions, never call main. TARGET_HOME is a disposable fixture.
        env = dict(os.environ, RESET_SCRIPT=shell_path(SCRIPT), FIXTURE_HOME=shell_path(self.home),
                   FIXTURE_OUTSIDE=shell_path(self.root / "outside"))
        return subprocess.run([BASH, "-c", 'source "$RESET_SCRIPT"\nTARGET_HOME="$FIXTURE_HOME"\n' + body],
                              env=env, text=True, capture_output=True, timeout=20)

    def test_syntax(self):
        result = subprocess.run([BASH, "-n", shell_path(SCRIPT)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipIf(sys.platform == "darwin", "Never invoke main on a real Mac")
    def test_apply_refuses_wrong_platform_without_writing(self):
        for args in [[], ["--apply"], ["--preview"]]:
            with self.subTest(args=args):
                result = subprocess.run([BASH, shell_path(SCRIPT), *args], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("only on macOS", result.stderr)

    def test_preview_plan_never_mutates_and_never_includes_project_or_signing_data(self):
        state = self.home / "Library/Application Support/EditorLM/state"
        state.mkdir(parents=True)
        (state / "keep-until-confirmed").write_text("present")
        result = self.run_shell('build_user_plan\nprintf "%s\\n" "${TARGETS[@]}"')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((state / "keep-until-confirmed").exists())
        for forbidden in ["/Documents", "/Desktop", "/Downloads", "/Dropbox", "/Keychains", "/.ssh"]:
            self.assertNotIn(forbidden, result.stdout)
        self.assertIn("/.vscode", result.stdout)
        self.assertIn("/.codex", result.stdout)

    def test_only_reviewed_user_targets_are_removed_and_rerun_is_safe(self):
        targets = ["Library/Application Support/EditorLM", "Library/Application Support/Code", ".vscode", ".codex"]
        for relative in targets:
            directory = self.home / relative
            directory.mkdir(parents=True)
            (directory / "fixture").write_text("app data")
        protected = self.home / "Documents/source.pdf"
        protected.parent.mkdir()
        protected.write_text("preserved original")
        result = self.run_shell('''build_user_plan
for ((i=0; i<${#TARGETS[@]}; i++)); do remove_target "${TARGETS[$i]}" "${KINDS[$i]}"; done
for ((i=0; i<${#TARGETS[@]}; i++)); do remove_target "${TARGETS[$i]}" "${KINDS[$i]}"; done
''')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(protected.read_text(), "preserved original")
        for relative in targets:
            self.assertFalse((self.home / relative).exists())

    def test_unplanned_paths_and_home_itself_are_rejected(self):
        for target in ['"$TARGET_HOME"', '"$TARGET_HOME/Documents"', '"$FIXTURE_OUTSIDE"']:
            result = self.run_shell('build_user_plan\nassert_planned_target ' + target + ' user')
            self.assertNotEqual(result.returncode, 0)

    def test_even_planned_parent_traversal_and_shared_expansion_are_rejected(self):
        for target, kind in [('"$TARGET_HOME/../outside"', 'user'), ('"$TARGET_HOME/.codex/.."', 'user'), ('"/Applications"', 'shared')]:
            result = self.run_shell(f'add_target {target} {kind}\nassert_planned_target {target} {kind}')
            self.assertNotEqual(result.returncode, 0)

    def test_symlinked_leaf_or_parent_cannot_delete_an_outside_fixture(self):
        # Git Bash creates real Windows symlinks when supported, otherwise skip.
        for parent_link in [False, True]:
            result = self.run_shell('''mkdir -p "$FIXTURE_OUTSIDE"
printf preserved > "$FIXTURE_OUTSIDE/evidence"
export MSYS=winsymlinks:nativestrict
ln -s "$FIXTURE_OUTSIDE" "$TARGET_HOME/redirect" || exit 77
test -L "$TARGET_HOME/redirect" || exit 77
''')
            if result.returncode == 77:
                self.skipTest("Native symlink creation unavailable")
            self.assertEqual(result.returncode, 0, result.stderr)
            suffix = "/evidence" if parent_link else ""
            result = self.run_shell(f'add_target "$TARGET_HOME/redirect{suffix}" user\nremove_target "$TARGET_HOME/redirect{suffix}" user')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Symbolic link", result.stderr)
            self.assertEqual((self.root / "outside/evidence").read_text(), "preserved")
            (self.home / "redirect").unlink()

    def test_python_version_accepts_exact_version_and_reported_official_plist(self):
        for version in ["3.12.10", "3.12.10, (c) 2001-2023 Python Software Foundation."]:
            with self.subTest(version=version):
                result = self.run_shell('assert_shared_python_version ' + shlex.quote(version))
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_python_version_rejects_other_versions_and_unrecognized_suffixes(self):
        for version in ["", "3.12", "3.12.9", "3.12.100", "3.12.10rc1", "3.12.10 custom",
                        "3.12.11, (c) 2001-2023 Python Software Foundation.",
                        "3.12.10, (c) 2001-2023 Python Software Foundation. modified",
                        "3.12.10\n"]:
            with self.subTest(version=version):
                result = self.run_shell('assert_shared_python_version ' + shlex.quote(version))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("requires separate inspection", result.stderr)

    def test_execution_requires_interactive_identity_and_two_confirmations(self):
        source = SCRIPT.read_text()
        self.assertIn('TARGET_USER="gilad"', source)
        self.assertIn('[[ "$EUID" -ne 0 ]]', source)
        self.assertIn('[[ "$current_user" == "$TARGET_USER" ]]', source)
        self.assertIn('[[ -t 0 ]]', source)
        self.assertLess(source.index("RESET gilad"), source.index("/usr/bin/sudo -v"))
        self.assertLess(source.index("REMOVE SHARED"), source.index("/usr/bin/sudo -v"))
        self.assertIn('assert_shared_python_version "$version"', source)
        self.assertLess(source.index('assert_shared_python_version "$version"'), source.index('REMOVE_PYTHON=1'))
        self.assertIn("Codex worktrees may contain project files", source)
        self.assertNotIn("delete-keychain", source)


if __name__ == "__main__":
    unittest.main()
