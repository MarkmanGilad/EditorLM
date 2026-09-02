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


if __name__ == "__main__":
    unittest.main()
