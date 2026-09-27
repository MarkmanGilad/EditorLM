from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass

import tiktoken
from pathlib import Path


ROOT = Path(__file__).resolve().parent
NAME_PATTERN = re.compile(r"^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_BODY_CHARACTERS = 131_072
RESPONSE_TOKEN_BUDGET = 9_500
WORKFLOW_CHARACTER_LIMIT = 9_500
GUIDANCE_LINE_LIMIT = 2_000

def utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2

def validate_guidance_lines(text: str) -> None:
    if any(utf16_length(line) > GUIDANCE_LINE_LIMIT for line in text.splitlines()):
        raise RuntimeError("guidance_line_too_long")



@dataclass(frozen=True)
class LoadedProjectWorkflow:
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
        self.validate_catalog()

    def capability_for(self, name: str) -> str:
        record = self.manifest.get("skills", {}).get(name)
        if not NAME_PATTERN.fullmatch(name) or not isinstance(record, dict):
            raise KeyError("skill_not_found")
        owner = record.get("capability")
        if not isinstance(owner, str) or not re.fullmatch(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*", owner):
            raise RuntimeError("invalid_skill_manifest")
        return owner

    def load(self, name: str) -> LoadedSkill:
        self.capability_for(name)
        return self._skills[name]

    def reference_capability_for(self, name: str, reference_id: str) -> str:
        self.capability_for(name)
        record = self.manifest["references"].get(reference_id)
        if record is None:
            raise KeyError("skill_reference_not_found")
        if reference_id not in self.manifest["skills"][name]["references"]:
            raise KeyError("skill_reference_not_declared")
        return record["capability"]

    def load_references(self, name: str, version: str, reference_ids: list[str]) -> tuple[list[dict], list[str]]:
        skill = self.load(name)
        if version != skill.version:
            raise ValueError("skill_binding_stale")
        if not reference_ids or len(reference_ids) != len(set(reference_ids)):
            raise ValueError("invalid_reference_ids")
        # Validate the entire scope before returning any content, including the
        # tail that does not fit this response. Never skip a large reference.
        for reference_id in reference_ids:
            self.reference_capability_for(name, reference_id)
        used = 512  # single-body response metadata, identifiers and MCP keys
        result = []
        for index, reference_id in enumerate(reference_ids):
            reference, cost = self._references[reference_id]
            if used + cost > RESPONSE_TOKEN_BUDGET:
                return result, reference_ids[index:]
            result.append(dict(reference))
            used += cost
        return result, []

    def validate_catalog(self) -> None:
        """Release/health validation; requests use the immutable startup cache."""
        skills = self.manifest.get("skills")
        references = self.manifest.get("references")
        if not isinstance(skills, dict) or not skills or not isinstance(references, dict):
            raise RuntimeError("invalid_skill_manifest")
        encoder = tiktoken.get_encoding("o200k_base")
        loaded_skills = {}
        loaded_references = {}
        consumers = set()
        declared_files = set()
        for name, record in skills.items():
            self.capability_for(name)
            declared = record.get("references")
            if declared != [] and (not isinstance(declared, dict) or not declared
                    or any(not isinstance(condition, str) or not condition.strip() for condition in declared.values())):
                raise RuntimeError("invalid_skill_manifest")
            if "includedReferences" in record or any(reference_id not in references for reference_id in declared):
                raise RuntimeError("invalid_skill_manifest")
            consumers.update(declared)
            directory = record.get("directory")
            version = record.get("version")
            minimum = record.get("minimumClientVersion", self.manifest.get("minimumClientVersion"))
            if not isinstance(directory, str) or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", directory):
                raise RuntimeError("invalid_skill_manifest")
            if not all(isinstance(v, str) and re.fullmatch(r"\d+\.\d+\.\d+", v) for v in (version, minimum)):
                raise RuntimeError("invalid_skill_manifest")
            body, digest = self._read_unit(f"skills/{directory}/SKILL.md", encoder)
            loaded_skills[name] = LoadedSkill(name, version, minimum, digest, body)
        for reference_id, record in references.items():
            if (not isinstance(reference_id, str) or not re.fullmatch(r"[a-z][a-z0-9.-]*", reference_id)
                    or not isinstance(record, dict) or reference_id not in consumers
                    or not isinstance(record.get("capability"), str)
                    or not re.fullmatch(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*", record["capability"])):
                raise RuntimeError("invalid_skill_manifest")
            filename = record.get("file")
            if not isinstance(filename, str) or not re.fullmatch(r"(?:shared-references/|skills/[a-z0-9-]+/references/)[^\\]+\.md", filename):
                raise RuntimeError("invalid_skill_manifest")
            resolved = (self.root / filename).resolve()
            if resolved in declared_files:
                raise RuntimeError("invalid_skill_manifest")
            declared_files.add(resolved)
            body, digest = self._read_unit(filename, encoder)
            reference = {"id": reference_id, "sha256": digest, "body": body}
            # Count each body once, including its own JSON metadata/escaping.
            cost = len(encoder.encode_ordinary(json.dumps(reference, ensure_ascii=False)))
            if cost + 512 > RESPONSE_TOKEN_BUDGET:
                raise RuntimeError("skill_body_too_large")
            loaded_references[reference_id] = (reference, cost)
        actual_files = {p.resolve() for p in (self.root / "shared-references").rglob("*.md")}
        actual_files.update(p.resolve() for p in (self.root / "skills").glob("*/references/**/*.md"))
        if actual_files != declared_files:
            raise RuntimeError("invalid_skill_manifest")
        self._skills = loaded_skills
        self._references = loaded_references
        owners = {record["capability"] for record in skills.values()}
        for host in ("codex", "claude-code", "github-copilot"):
            self.load_project_workflow(owners, host)
            self.load_project_workflow(set(), host)

    def _read_unit(self, filename: str, encoder) -> tuple[str, str]:
        resolved = (self.root / filename).resolve()
        if self.root not in resolved.parents or not resolved.is_file():
            raise RuntimeError("skill_body_unavailable")
        raw = resolved.read_bytes()
        body = raw.decode("utf-8")
        if not body.strip() or len(body) > MAX_BODY_CHARACTERS or len(encoder.encode_ordinary(body)) + 512 > RESPONSE_TOKEN_BUDGET:
            raise RuntimeError("skill_body_too_large")
        validate_guidance_lines(body)
        return body, hashlib.sha256(raw).hexdigest()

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
            f"EditorLM project workflow for authenticated host `{host}` and authorized capabilities.\n\n"
            f"{capability_sections(read_exact_text(workflow_path), capabilities or set())}\n"
        )
        validate_guidance_lines(body)
        if utf16_length(body) > WORKFLOW_CHARACTER_LIMIT:
            raise RuntimeError("project_workflow_too_large")
        return LoadedProjectWorkflow(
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


def read_exact_text(path: Path) -> str:
    return path.read_bytes().decode("utf-8")
