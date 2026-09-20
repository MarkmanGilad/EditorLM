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
class LoadedProjectWorkflow:
    version: str
    minimum_client_version: str
    sha256: str
    body: str


@dataclass(frozen=True)
class LoadedProjectToolGuide:
    topic: str | None
    version: str
    minimum_client_version: str
    sha256: str
    body: str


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

    def capability_for(self, name: str) -> str:
        record = self.manifest.get("skills", {}).get(name)
        if not NAME_PATTERN.fullmatch(name) or not isinstance(record, dict):
            raise KeyError("skill_not_found")
        owner = record.get("capability")
        if not isinstance(owner, str) or not re.fullmatch(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*", owner):
            raise RuntimeError("invalid_skill_manifest")
        return owner

    def load(self, name: str) -> LoadedSkill:
        if not NAME_PATTERN.fullmatch(name):
            raise KeyError("skill_not_found")
        record = self.manifest.get("skills", {}).get(name)
        if not isinstance(record, dict):
            raise KeyError("skill_not_found")
        directory = record.get("directory")
        version = record.get("version")
        minimum = record.get("minimumClientVersion", self.manifest.get("minimumClientVersion"))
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
        included_references: set[Path] = set()
        references = skill_root / "references"
        if references.is_dir():
            for reference in sorted(references.rglob("*.md")):
                body = append_reference(body, reference, skill_root, included_references)
        declared_references = record.get("includedReferences", [])
        if not isinstance(declared_references, list) or not all(isinstance(value, str) for value in declared_references):
            raise RuntimeError("invalid_skill_manifest")
        skills_root = (self.root / "skills").resolve()
        for relative_reference in declared_references:
            reference = (skill_root / relative_reference).resolve()
            if skills_root not in reference.parents or reference.suffix.lower() != ".md" or not reference.is_file():
                raise RuntimeError("invalid_skill_manifest")
            body = append_reference(body, reference, skill_root, included_references)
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

    def load_project_workflow(self, capabilities: set[str] | None = None, host: str = "codex") -> LoadedProjectWorkflow:
        record = self.manifest.get("projectWorkflow")
        if not isinstance(record, dict):
            raise RuntimeError("invalid_project_workflow_manifest")
        minimum = record.get("minimumClientVersion", self.manifest.get("minimumClientVersion"))
        if not isinstance(minimum, str) or not minimum:
            raise RuntimeError("invalid_project_workflow_manifest")
        relative_file = record.get("file")
        version = record.get("version")
        if not isinstance(relative_file, str) or not isinstance(version, str) or not relative_file or not version:
            raise RuntimeError("invalid_project_workflow_manifest")
        workflow_path = (self.root / relative_file).resolve()
        if self.root not in workflow_path.parents or workflow_path.suffix.lower() != ".md" or not workflow_path.is_file():
            raise RuntimeError("project_workflow_unavailable")
        body = (
            f"{self.protection}\n\n"
            f"The following is the complete EditorLM project workflow for the validated `{host}` request context and authorized active capabilities. The current workflow text is shared by both hosts.\n\n"
            f"{capability_sections(read_exact_text(workflow_path), capabilities or set())}\n\n{self.protection}\n"
        )
        if len(body) > MAX_BODY_CHARACTERS:
            raise RuntimeError("project_workflow_too_large")
        return LoadedProjectWorkflow(
            version=version,
            minimum_client_version=minimum,
            sha256=hashlib.sha256(body.encode("utf-8")).hexdigest(),
            body=body,
        )
    def load_project_tool_guide(self, platform: str, capabilities: set[str] | None = None, host: str = "codex",
                                topic: str | None = None) -> LoadedProjectToolGuide:
        guide_record = self.manifest.get("projectToolGuide")
        if not isinstance(guide_record, dict):
            raise RuntimeError("invalid_project_tool_guide_manifest")
        topics = guide_record.get("topics")
        if not isinstance(topics, dict) or not topics:
            raise RuntimeError("invalid_project_tool_guide_manifest")
        record = guide_record
        if topic is not None:
            candidate = topics.get(topic)
            if candidate is None:
                raise RuntimeError("project_tool_guide_topic_unknown")
            if not isinstance(candidate, dict):
                raise RuntimeError("invalid_project_tool_guide_manifest")
            record = candidate
        minimum = guide_record.get("minimumClientVersion", self.manifest.get("minimumClientVersion"))
        relative_file = record.get("file")
        version = record.get("version")
        if not all(isinstance(value, str) and value for value in (minimum, relative_file, version)):
            raise RuntimeError("invalid_project_tool_guide_manifest")
        guide_path = (self.root / relative_file).resolve()
        if self.root not in guide_path.parents or guide_path.suffix.lower() != ".md" or not guide_path.is_file():
            raise RuntimeError("invalid_project_tool_guide_manifest" if topic is not None else "project_tool_guide_unavailable")
        command, fence = platform_rendering(platform)
        guide = read_exact_text(guide_path).replace("{{PRIVATE_PYTHON_COMMAND}}", command).replace("{{PRIVATE_PYTHON_CODE_FENCE}}", fence)
        guide = capability_sections(guide, capabilities or set())
        if "{{" in guide:
            raise RuntimeError("project_tool_guide_unavailable")
        body = (
            f"{self.protection}\n\n"
            f"The following is the complete EditorLM project {'tool-guide topic `' + topic + '`' if topic else 'tool policy and topic index'} for the validated `{host}` request context and authorized active capabilities. The current text is shared by both hosts.\n\n"
            f"{guide}\n\n{self.protection}\n"
        )
        if len(body) > MAX_BODY_CHARACTERS:
            raise RuntimeError("project_tool_guide_too_large")
        return LoadedProjectToolGuide(
            topic=topic,
            version=version,
            minimum_client_version=minimum,
            sha256=hashlib.sha256(body.encode("utf-8")).hexdigest(),
            body=body,
        )

def capability_sections(body: str, capabilities: set[str]) -> str:
    pattern = r"<!-- capability:([a-z][a-z0-9.-]*):start -->\r?\n([\s\S]*?)<!-- capability:\1:end -->\r?\n?"
    result = re.sub(pattern, lambda match: match[2] if match[1] in capabilities else "", body)
    if "<!-- capability:" in result:
        raise RuntimeError("invalid_capability_section")
    return result


def platform_rendering(platform: str) -> tuple[str, str]:
    if platform == "windows":
        return ('& "$env:LOCALAPPDATA\\EditorLM\\runtime\\python-3.12.10\\Scripts\\python.exe"', "powershell")
    if platform == "macos":
        return ('"$HOME/Library/Application Support/EditorLM/runtime/python-3.12.10/bin/python3"', "bash")
    if platform == "linux":
        return ("python3", "bash")
    raise RuntimeError("invalid_project_tool_guide_platform")

def read_exact_text(path: Path) -> str:
    return path.read_bytes().decode("utf-8")


def append_reference(body: str, reference: Path, skill_root: Path, included: set[Path]) -> str:
    resolved = reference.resolve()
    if resolved in included:
        return body
    included.add(resolved)
    relative = resolved.relative_to(skill_root, walk_up=True).as_posix()
    return body + f"\n\n## Included instructional reference: {relative}\n\n{read_exact_text(resolved)}"
