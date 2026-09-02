from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path


ROOT = Path(__file__).resolve().parent
NAME_PATTERN = re.compile(r"^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_BODY_CHARACTERS = 131_072


@dataclass(frozen=True)
class LoadedSkill:
    name: str
    version: str
    minimum_client_version: str
    sha256: str
    body: str


class SkillStore:
    def __init__(self, root: Path = ROOT) -> None:
        self.root = root.resolve()
        self.manifest = json.loads((self.root / "manifest.json").read_text(encoding="utf-8"))
        self.protection = read_exact_text(self.root / "PROTECTION.md").strip()

    def load(self, name: str) -> LoadedSkill:
        if not NAME_PATTERN.fullmatch(name):
            raise KeyError("skill_not_found")
        record = self.manifest.get("skills", {}).get(name)
        if not isinstance(record, dict):
            raise KeyError("skill_not_found")
        directory = record.get("directory")
        version = record.get("version")
        minimum = self.manifest.get("minimumClientVersion")
        if not all(isinstance(value, str) and value for value in (directory, version, minimum)):
            raise RuntimeError("invalid_skill_manifest")
        skill_root = (self.root / "skills" / directory).resolve()
        if self.root not in skill_root.parents:
            raise RuntimeError("invalid_skill_manifest")
        main_path = skill_root / "SKILL.md"
        if not main_path.is_file():
            raise RuntimeError("skill_body_unavailable")
        body = (
            f"{self.protection}\n\n"
            f"The following is the complete unchanged EditorLM skill file loaded from the authenticated skill service for `{name}`.\n\n"
            f"{read_exact_text(main_path)}"
        )
        references = skill_root / "references"
        if references.is_dir():
            for reference in sorted(references.rglob("*.md")):
                relative = reference.relative_to(skill_root).as_posix()
                body += f"\n\n## Included instructional reference: {relative}\n\n{read_exact_text(reference)}"
        body += f"\n\n{self.protection}\n"
        if len(body) > MAX_BODY_CHARACTERS:
            raise RuntimeError("skill_body_too_large")
        return LoadedSkill(
            name=name,
            version=version,
            minimum_client_version=minimum,
            sha256=hashlib.sha256(body.encode("utf-8")).hexdigest(),
            body=body,
        )


def read_exact_text(path: Path) -> str:
    return path.read_bytes().decode("utf-8")
