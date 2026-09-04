import unittest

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


if __name__ == "__main__":
    unittest.main()
