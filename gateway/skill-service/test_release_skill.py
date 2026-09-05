import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, MagicMock

import release_skill
from release_skill import build_release_manifest, bump_patch


class ReleaseSkillTests(unittest.TestCase):
    def test_changed_skills_receive_one_idempotent_release_version(self) -> None:
        base = {
            "skillCatalogRevision": "7",
            "skills": {
                "editorlm-draft": {"directory": "draft", "version": "1.2.3"},
                "editorlm-review": {"directory": "review", "version": "2.0.0"},
            },
        }
        result = build_release_manifest(base, {"draft"})
        self.assertEqual(result["skillCatalogRevision"], "8")
        self.assertEqual(result["skills"]["editorlm-draft"]["version"], "1.2.4")
        self.assertEqual(result["skills"]["editorlm-review"]["version"], "2.0.0")
        self.assertEqual(base["skills"]["editorlm-draft"]["version"], "1.2.3")

    def test_unknown_skill_directory_is_rejected(self) -> None:
        base = {"skillCatalogRevision": "1", "skills": {}}
        with self.assertRaisesRegex(RuntimeError, "absent from manifest"):
            build_release_manifest(base, {"unknown"})

    def test_changed_workflow_receives_a_release_version(self) -> None:
        base = {
            "skillCatalogRevision": "7",
            "projectWorkflow": {"version": "1.2.3"},
            "skills": {"editorlm-draft": {"directory": "draft", "version": "1.2.3"}},
        }
        result = build_release_manifest(base, set(), workflow_changed=True)
        self.assertEqual(result["skillCatalogRevision"], "8")
        self.assertEqual(result["projectWorkflow"]["version"], "1.2.4")
        self.assertEqual(base["projectWorkflow"]["version"], "1.2.3")

    def test_invalid_semver_is_rejected(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "Invalid skill version"):
            bump_patch("v1")

    def test_manifest_output_is_lf_and_validation_failure_preserves_original_bytes(self) -> None:
        base = {"skillCatalogRevision": "1", "skills": {
            "editorlm-draft": {"directory": "draft", "version": "1.0.0"}}}
        for ending in ("\n", "\r\n"):
            for fail in (False, True):
                with self.subTest(ending=repr(ending), fail=fail), tempfile.TemporaryDirectory() as temporary:
                    manifest = Path(temporary) / "manifest.json"
                    original = (json.dumps(base, indent=4) + "\n").replace("\n", ending).encode()
                    manifest.write_bytes(original)
                    store = MagicMock()
                    store.manifest = base
                    with patch.object(release_skill, "MANIFEST_PATH", manifest), \
                         patch.object(release_skill, "repository_changes", return_value={"gateway/skill-service/skills/draft/SKILL.md"}), \
                         patch.object(release_skill, "git_output", return_value=json.dumps(base)), \
                         patch.object(release_skill, "SkillStore", return_value=store, side_effect=RuntimeError("fixture_validation_failed") if fail else None), \
                         patch("sys.argv", ["release_skill.py", "--bump-changed"]), \
                         contextlib.redirect_stdout(io.StringIO()):
                        if fail:
                            with self.assertRaisesRegex(RuntimeError, "fixture_validation_failed"):
                                release_skill.main()
                            self.assertEqual(manifest.read_bytes(), original)
                        else:
                            release_skill.main()
                            self.assertNotIn(b"\r", manifest.read_bytes())
                            self.assertEqual(json.loads(manifest.read_bytes())["skillCatalogRevision"], "2")


if __name__ == "__main__":
    unittest.main()
