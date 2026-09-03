from pathlib import Path
import unittest

from skill_store import SkillStore


class SkillStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(__file__).resolve().parent
        self.store = SkillStore(self.root)

    def test_complete_skill_preserves_original_files_and_wraps_security(self) -> None:
        loaded = self.store.load("editorlm-source-processing")
        original = (self.root / "skills" / "source-processing" / "SKILL.md").read_bytes().decode("utf-8")
        reference = (self.root / "skills" / "source-processing" / "references" / "visual-sources.md").read_bytes().decode("utf-8")
        protection = (self.root / "PROTECTION.md").read_text(encoding="utf-8").strip()
        self.assertIn(original, loaded.body)
        self.assertIn(reference, loaded.body)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(len(loaded.sha256), 64)

    def test_unknown_and_traversal_names_are_not_disclosed(self) -> None:
        for name in ("editorlm-unknown", "../../private", "source-processing"):
            with self.assertRaises(KeyError):
                self.store.load(name)

    def test_declared_cross_skill_reference_is_included_in_complete_payload(self) -> None:
        loaded = self.store.load("editorlm-draft")
        reference = (self.root / "skills" / "finalize" / "references" / "hebrew-html.md").read_text(encoding="utf-8")
        self.assertIn("Included instructional reference: ../finalize/references/hebrew-html.md", loaded.body)
        self.assertIn(reference, loaded.body)

    def test_declared_reference_cannot_escape_the_server_skill_tree(self) -> None:
        record = self.store.manifest["skills"]["editorlm-draft"]
        original = record["includedReferences"]
        record["includedReferences"] = ["../../../README.md"]
        try:
            with self.assertRaisesRegex(RuntimeError, "invalid_skill_manifest"):
                self.store.load("editorlm-draft")
        finally:
            record["includedReferences"] = original

    def test_project_workflow_is_wrapped_and_versioned(self) -> None:
        loaded = self.store.load_project_workflow()
        original = (self.root / "workflow" / "WORKFLOW.md").read_text(encoding="utf-8")
        protection = (self.root / "PROTECTION.md").read_text(encoding="utf-8").strip()
        self.assertIn(original, loaded.body)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(loaded.version, self.store.manifest["projectWorkflow"]["version"])
        self.assertEqual(len(loaded.sha256), 64)

    def test_project_tool_guide_is_wrapped_and_platform_rendered(self) -> None:
        loaded = self.store.load_project_tool_guide("windows")
        protection = (self.root / "PROTECTION.md").read_text(encoding="utf-8").strip()
        self.assertIn("# EditorLM Project Tool Guide", loaded.body)
        self.assertIn("editorlm_extract_source", loaded.body)
        self.assertNotIn("{{PRIVATE_PYTHON_COMMAND}}", loaded.body)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(loaded.version, "1.0.5")
        self.assertEqual(len(loaded.sha256), 64)
if __name__ == "__main__":
    unittest.main()
