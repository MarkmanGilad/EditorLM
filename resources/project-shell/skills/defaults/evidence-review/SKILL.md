---
name: evidence-review
description: Find material evidence gaps before planning or writing without reading unapproved sources.
---

# Evidence Review

Read and follow the shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS.md`.

<!-- editorlm-evidence-gap-review: v4 -->
On **Review Evidence Gaps**:

1. Compare `work/PROJECT_SUBJECT.md`, `CORPUS_MAP.md`, relevant summaries, and `.editorlm/state/source-registry.json`. The corpus-wide completion marker may include exclusions; use exact per-source processing records.
2. Identify material evidence needed for the subject but unavailable. Before calling it missing, check whether a registered but unprocessed source may contain it, using only its path, filename, type, and status. Do not read it automatically.
3. If such a source may help, briefly offer normal approved Source Processing. Otherwise ask the user to add the material, authorize a focused web search, or proceed with the recorded limitation.

Recommend resolving material gaps before writing, but follow the shared user-choice rule if the user chooses to proceed.

