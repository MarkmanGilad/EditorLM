from __future__ import annotations

import argparse
import json
import re
import subprocess
from copy import deepcopy
from pathlib import Path

from skill_store import SkillStore


SERVICE_ROOT = Path(__file__).resolve().parent
REPOSITORY_ROOT = SERVICE_ROOT.parent.parent
MANIFEST_PATH = SERVICE_ROOT / "manifest.json"
MANIFEST_REPOSITORY_PATH = "gateway/skill-service/manifest.json"
SKILLS_REPOSITORY_PREFIX = "gateway/skill-service/skills/"
SHARED_REFERENCES_REPOSITORY_PREFIX = "gateway/skill-service/shared-references/"
WORKFLOW_REPOSITORY_PATH = "gateway/skill-service/workflow/WORKFLOW.md"
SEMVER = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def main() -> None:
    parser = argparse.ArgumentParser(description="Version changed EditorLM server skills before publication.")
    parser.add_argument("--bump-changed", action="store_true", help="Bump changed skill versions and the catalog version.")
    args = parser.parse_args()
    if not args.bump_changed:
        parser.error("--bump-changed is required")

    changed_paths = repository_changes()
    unsupported = sorted(path for path in changed_paths if path not in (MANIFEST_REPOSITORY_PATH, WORKFLOW_REPOSITORY_PATH)
                         and not path.startswith(SKILLS_REPOSITORY_PREFIX)
                         and not path.startswith(SHARED_REFERENCES_REPOSITORY_PREFIX))
    if unsupported:
        raise RuntimeError(
            "The simple skill publisher accepts only skill Markdown and manifest changes. "
            f"Commit service-code changes through the normal development flow first: {unsupported}"
        )
    changed_directories = changed_skill_directories(changed_paths)
    workflow_changed = WORKFLOW_REPOSITORY_PATH in changed_paths
    reference_files = {path.removeprefix("gateway/skill-service/") for path in changed_paths
                       if path.startswith(SHARED_REFERENCES_REPOSITORY_PREFIX) or "/references/" in path}
    if not changed_directories and not workflow_changed and not reference_files:
        raise RuntimeError("No changed managed guidance files were found.")

    base = json.loads(git_output("show", f"HEAD:{MANIFEST_REPOSITORY_PATH}"))
    current_bytes = MANIFEST_PATH.read_bytes()
    current_text = current_bytes.decode("utf-8")
    current = json.loads(current_text)
    expected = build_release_manifest(base, changed_directories, workflow_changed, reference_files)
    if current not in (base, expected):
        raise RuntimeError("manifest.json contains unrelated edits; publish them through the normal development flow first.")

    MANIFEST_PATH.write_text(json.dumps(expected, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    try:
        store = SkillStore(SERVICE_ROOT)
        for name in sorted(store.manifest["skills"]):
            store.load(name)
    except Exception:
        MANIFEST_PATH.write_bytes(current_bytes)
        raise

    published = [name for name, record in expected["skills"].items() if record["version"] != base["skills"][name]["version"]]
    print("Prepared server skill release:")
    for name in published:
        print(f"- {name} {expected['skills'][name]['version']}")
    if workflow_changed:
        print(f"- project workflow {expected['projectWorkflow']['version']}")
    print(f"- skill catalog {expected['skillCatalogRevision']}")


def repository_changes() -> set[str]:
    tracked = git_output("diff", "--name-only", "HEAD", "--", "gateway/skill-service").splitlines()
    untracked = git_output(
        "ls-files", "--others", "--exclude-standard", "--", "gateway/skill-service"
    ).splitlines()
    return {path.strip().replace("\\", "/") for path in tracked + untracked if path.strip()}


def changed_skill_directories(paths: set[str]) -> set[str]:
    directories: set[str] = set()
    for path in paths:
        if not path.startswith(SKILLS_REPOSITORY_PREFIX):
            continue
        remainder = path[len(SKILLS_REPOSITORY_PREFIX):]
        directory, separator, relative = remainder.partition("/")
        if not separator or not relative or not relative.lower().endswith(".md"):
            raise RuntimeError(f"Invalid managed skill path: {path}")
        directories.add(directory)
    return directories


def build_release_manifest(base: dict, changed_directories: set[str], workflow_changed: bool = False,
                           changed_reference_files: set[str] | None = None) -> dict:
    result = deepcopy(base)
    skills = result.get("skills")
    if not isinstance(skills, dict):
        raise RuntimeError("invalid_skill_manifest")
    known_directories = {record.get("directory") for record in skills.values() if isinstance(record, dict)}
    unknown = sorted(changed_directories - known_directories)
    if unknown:
        raise RuntimeError(f"Changed skill directories are absent from manifest.json: {unknown}")
    result["skillCatalogRevision"] = str(int(str(base.get("skillCatalogRevision"))) + 1)
    if workflow_changed:
        workflow = result.get("projectWorkflow")
        if not isinstance(workflow, dict):
            raise RuntimeError("invalid_project_workflow")
        workflow["version"] = bump_patch(str(workflow.get("version")))
    changed_references = {reference_id for reference_id, record in result.get("references", {}).items()
                          if record.get("file") in (changed_reference_files or set())}
    known_files = {record.get("file") for record in result.get("references", {}).values()}
    if (changed_reference_files or set()) - known_files:
        raise RuntimeError("Changed reference files are absent from manifest.json")
    for record in skills.values():
        if record.get("directory") in changed_directories or changed_references.intersection(record.get("references", [])):
            record["version"] = bump_patch(str(record.get("version")))
    return result


def bump_patch(value: str) -> str:
    match = SEMVER.fullmatch(value)
    if not match:
        raise RuntimeError(f"Invalid skill version: {value}")
    major, minor, patch = (int(part) for part in match.groups())
    return f"{major}.{minor}.{patch + 1}"


def git_output(*arguments: str) -> str:
    result = subprocess.run(
        ["git", *arguments],
        cwd=REPOSITORY_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return result.stdout


if __name__ == "__main__":
    main()
