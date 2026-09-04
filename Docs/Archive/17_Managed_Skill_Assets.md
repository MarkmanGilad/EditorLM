# Managed Skill Assets and Project Guidance

> **Archived.** Delivered as the packaged-Markdown baseline, then superseded for skill delivery by [Stage 13 — Server Skills and Protected Hosted Assets](../Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md). Its static router and managed Python-tool asset rules remain in force.

**Status:** **Implemented historical baseline, superseded for managed skill delivery by Stage 13 in 1.2.0.** The static router and managed Python-tool asset rules remain active; complete skill bodies now live only in the server source tree and projects receive native activation envelopes.

## Purpose

This stage originally replaced TypeScript string-built default skills and references with packaged Markdown assets. Stage 13 preserves the same standalone Markdown bodies without changing their logic, moves them to the Python service source tree, and packages only native activation envelopes. User-created skills and project settings remain untouched.

This stage also makes the root `AGENTS.md` a small, stable router instead of a file assembled and repeatedly merged by TypeScript.

## Scope and ownership

| Location | Owner | Update behavior |
| --- | --- | --- |
| `resources/project-shell/AGENTS.md` | EditorLM product | Packaged static router; replaced as a whole on every managed refresh or default restoration. |
| `gateway/skill-service/skills/**` | EditorLM server product | Standalone complete Markdown bodies and references; never package in the extension. |
| `resources/project-shell/skills/stubs/**` | EditorLM product | Packaged native activation envelopes; install collision-safely under `.agents/skills/editorlm-*`. |
| `resources/project-shell/PROJECT_MAP.md` and managed tool guidance | EditorLM product | Packaged assets; replace as a whole when refreshed. |
| `.editorlm/PROJECT_SETTINGS.md` | Project setup code | Generated from the selected project settings and preserved on managed refresh. |
| `.editorlm/skills/user/**` | User | Never overwrite, delete, or merge during setup, refresh, migration, or restoration. |

The extension must never present default skills as user-editable. They are managed product files. Normal filesystem access cannot reliably prevent a deliberate manual edit, so refresh and restoration replace their complete contents rather than attempting a merge.

## Static project router and settings

`AGENTS.md` becomes a concise static asset. It directs Codex, before project work, to read:

1. `.editorlm/PROJECT_SETTINGS.md` for conversation language, artifact language, layout compatibility values, and other project-specific settings;
2. `.editorlm/PROJECT_MAP.md` for the canonical project artifacts; and
3. the names and frontmatter of `.editorlm/skills/user/**/SKILL.md` to identify a user skill relevant to the request.

The router must state that a relevant user skill takes priority over an overlapping default-skill procedure. It must also retain the non-waivable requirements for source protection, truthful verification, and approval before external actions. A user skill may customize workflow choice and procedure, but cannot authorize invented evidence, source modification, external use without permission, or a false verification claim.

`PROJECT_SETTINGS.md` is the only dynamic guidance document. It uses small, human-readable Markdown with machine-readable YAML frontmatter, so the extension can update language and compatibility values deterministically while Codex can read the same document. Replace the current project-language/settings record with this file, or retain a private machine-only record only where a non-guidance setting genuinely requires it; no second source of truth for the same setting is allowed.

The static router is a managed product file, not a location for user instructions. Every EditorLM update and default restoration replaces it as a whole from the packaged asset. User customization belongs only in `.editorlm/skills/user/`, and project-specific values belong only in `.editorlm/PROJECT_SETTINGS.md`; therefore no router merge is required.

## Asset layout and installation

Create the package source tree:

```text
resources/project-shell/
  AGENTS.md
  PROJECT_MAP.md
  tools/README.md
  skills/defaults/
    <skill-name>/SKILL.md
    <skill-name>/references/<reference>.md
```

Move the exact current managed default skill bodies and references from `projectInitializer.ts` into this tree. Preserve YAML frontmatter, links, markers needed by agents, and the current workflow semantics. Do not translate or rewrite substantive instructions as part of this structural move.

The initializer copies the asset tree to the corresponding hidden project locations. It may apply a narrow token substitution layer only for documented layout-compatibility placeholders. It must not interpret Markdown, concatenate guidance blocks, or use TypeScript template strings as a second source of skill content. The VSIX packaging test must assert that every asset is included.

## Refresh, restoration, and migration

1. **New project:** create the hidden folders, write `PROJECT_SETTINGS.md`, and copy the static router and all managed assets.
2. **Normal extension update:** replace `AGENTS.md` and refresh the complete managed asset tree. Preserve `PROJECT_SETTINGS.md`, all user skills, project sources, knowledge, work artifacts, and workspace settings.
3. **Restore EditorLM Workflow Defaults:** use the same complete managed-asset refresh. It restores defaults but preserves user skills and settings.
4. **Existing project migration:** migrate settings from the existing record into `PROJECT_SETTINGS.md`, replace the legacy root `AGENTS.md` with the packaged router, and replace all managed default skills. Because older releases described `AGENTS.md` as potentially editable, keep a one-time archival copy of the pre-migration file under `.editorlm/migrations/`; it is not active guidance. Future updates overwrite the router without another backup or merge.
5. **Corrupt or missing managed assets:** repair by re-copying the affected managed file or tree. Do not merge its contents. Missing user skills and settings are never recreated with guessed values.

Managed files use unconditional whole-file or whole-tree replacement. They have no per-skill version markers and no supported in-place customization; a customized workflow must be created as a separate user skill.

## Required code changes

- Add a small asset-copy module used by initialization, managed refresh, and default restoration.
- Delete `buildDefaultSkill`, `buildDefaultSkillReference`, and the default-skill string registries from `projectInitializer.ts` after the assets become the sole source of truth.
- Reduce `projectInitializer.ts` to directory creation, copying, settings generation, and narrow compatibility substitution.
- Replace generated `AGENTS.md`, `PROJECT_MAP.md`, and managed tools-readme string builders with copied static assets where they contain no project-specific data.
- Change settings read/write functions to use the canonical Markdown settings file and its frontmatter.
- Replace plain-text compatibility matching with explicit placeholders such as `{{SOURCES_FOLDER}}`; substitutions may occur only at declared placeholders.
- Replace generated-string and word-budget assertions with asset validation, copy, refresh, precedence, and packaging tests.
- Ensure `.vscodeignore` includes the new resource tree in the VSIX.
- Keep `.editorlm/skills/user/` untouched by every refresh path.

## Tests and acceptance criteria

1. Every packaged default skill and reference is copied byte-for-byte into a new project except for declared placeholder substitutions.
2. The VSIX contains the complete `resources/project-shell/` tree.
3. A managed refresh and **Restore EditorLM Workflow Defaults** replace a deliberately altered default skill and reference, while preserving a deliberately altered `PROJECT_SETTINGS.md` and every user skill file.
4. A user skill is discoverable through the static router and has explicit precedence over a matching default procedure, subject to the non-waivable safeguards.
5. The initializer contains no default-skill Markdown bodies or template-string skill generator.
6. Installing an update into an existing project replaces its root `AGENTS.md` with the packaged router. The first migration archives the legacy file once and is idempotent; subsequent updates perform a direct replacement.
7. After migration, the active `AGENTS.md` contains only the new packaged router and never both the legacy embedded guidance and the new router.
8. Existing initialization, source processing, embedding, and project-visibility tests continue to pass.
9. The version is incremented for a local VSIX, and release packaging retains only the newest VSIX.

## Out of scope

- A second skill runtime, skill editor, or workflow UI.
- Automatically translating the packaged English assets into arbitrary languages.
- Filesystem ACLs intended to stop a user from manually editing managed project files.
- Migrating the packaged defaults to the approved Stage 13 server-skills architecture; Stage 17 remains the implemented local baseline until that migration passes separate Codex and Claude parity evaluations.

## Completion condition

The feature is complete only when packaged Markdown assets are the sole source for every managed default skill and reference, all refresh paths replace those assets deterministically, and user skills plus project settings survive unchanged.

## Skill wording and flow review (2026-08-31)

Reviewed the current `resources/project-shell/AGENTS.md` and all 13 default skills after the workflow rewrite. The agent now receives one numbered ten-stage workflow and the same names in the routing table. Plan is deliberately the sole non-skippable artifact: the user may decline to help, but the agent creates `work/PLAN.md` before Draft. Resolve Unclear Sources now receives only failed visual-processing records; queued pages, low OCR confidence, or missing canonical records return to visual processing rather than becoming user-facing “unreadable” pages.

**Selective handoffs — implemented.** Evidence Review now directs resolved gaps to Plan, and Review directs resolved corrections to Finalize. Other skills continue to rely on the numbered workflow unless they have an exceptional branch.

**Medical Committee Argument structure — implemented.** The skill now uses five short numbered sections for preparation, case definition, law/evidence comparison, grounding, and delivery. The same safeguards remain without the former dense paragraphs.

**Specialized-action boundary — implemented.** `AGENTS.md` now states once that specialized actions support the required workflow and do not replace a required stage.

**Project Subject naming — implemented.** The stage, routing-table action, skill, and `work/PROJECT_SUBJECT.md` now use the same term: Project Subject.

## Managed Python tool assets — implementation review (2026-09-02)

The managed-asset scope now includes executable tools, not only Markdown. This section
records the implementation verification and its resolved follow-up findings.

**Scope change to record here.** The asset layout above lists only `tools/README.md`.
`resources/project-shell/tools/` now also contains eight Python files —
`project_layout.py`, `ocr-source.py`, `extract-source.py`, `extract-html.py`,
`build-evidence-pdf.py`, `build_hebrew_docx.py`, `finalize-word.py`,
`finalize-document.py` — and all seven TypeScript builders that previously returned them
as string literals have been deleted. `src/project/` is down to four files.

### Verified correct

- **Python assets are byte-copied, Markdown is rendered.** `refreshManagedTools()` uses
  `fs.copyFile` for the eight `.py` files, while `tools/README.md` continues through
  `copyRenderedAsset()`. This is the right split: `renderManagedAsset()` throws on any
  unresolved `{{NAME}}`, and a Python f-string emitting a literal `{NAME}` is written
  `{{NAME}}`. Routing Python through the renderer would have failed at project creation
  time, not at build time.
- **Installation is wired into all three initializer flows** (`projectInitializer.ts`
  lines 37, 54, 138), so there is one installation path rather than a temporary second
  one.
- **All eight assets are LF-only**, so byte comparisons are stable across platforms.
- **`py_compile` coverage exists** (`test/projectWorkflow.test.ts:155`), giving the
  Python direct syntax validation for the first time.
- **Extraction fidelity.** Four of the eight assets are byte-identical to the output the
  old builders produced. The four that differ — `ocr-source.py`, `project_layout.py`,
  `extract-source.py`, `extract-html.py` — differ only by the intended OCR-triage and
  path-validation changes. This matters because `project_layout.py` and
  `extract-source.py` came from plain template literals with doubled backslashes, where a
  source-text copy rather than a builder-output copy would have corrupted the escaping.
  It did not.
- **Path validation is now one rule in two languages.** `require_evidence_source` and
  `canonicalEvidenceSourcePath` perform the same checks in the same order, both reject
  `.`, `..` and empty components, both reject a leading `/` and a drive prefix without
  relying on host-platform behaviour, and both return the same canonical string. The
  earlier platform-dependent `path.isAbsolute` divergence and the `.`-component bypass of
  the reserved-folder rule are closed. `extract-html.py` now delegates instead of
  repeating the checks.

### Follow-up resolution

`isReservedSourceMaterialPath` did retain the older, permissive normalization. It now
uses the same canonical source-path parser as `canonicalEvidenceSourcePath`, including
the exact lowercase `sources` component and rejection of `.`, `..`, empty, rooted, and
drive-prefixed forms. Dedicated tests cover canonical, backslash, layout-version, case,
dot-component, repeated-separator, and rooted inputs.

The suggestion to canonicalize legacy registry keys automatically was not adopted.
Stopping embedding on a noncanonical or unsafe key is intentional: continuing would
silently create a partial corpus, while rewriting a key can collide with an existing
canonical key and leave corpus-map and processed-artifact references inconsistent. A
full source rescan now removes every registry entry absent from the canonical filesystem
walk before registering the current canonical paths. This makes the visible instruction
to re-register effective without guessing how to rewrite legacy state; a regression test
covers replacement of a differently cased legacy key.
