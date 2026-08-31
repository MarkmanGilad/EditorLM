# Managed Skill Assets and Project Guidance

**Status:** **Implemented locally in 0.3.18.** Packaged Markdown assets are now the source of truth; release packaging and installed-project verification are part of the completion checks below.

## Purpose

Replace TypeScript string-built default skills and references with Markdown assets packaged in the extension. A new project receives those managed assets under `.editorlm/`; an EditorLM update replaces every managed asset as a whole. User-created skills and project settings remain untouched.

This stage also makes the root `AGENTS.md` a small, stable router instead of a file assembled and repeatedly merged by TypeScript.

## Scope and ownership

| Location | Owner | Update behavior |
| --- | --- | --- |
| `resources/project-shell/AGENTS.md` | EditorLM product | Packaged static router; replaced as a whole on every managed refresh or default restoration. |
| `resources/project-shell/skills/defaults/**` | EditorLM product | Packaged Markdown assets; replace the complete tree on every managed refresh or default restoration. |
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
- Moving default workflow policy to the optional remote protected-policy service.

## Completion condition

The feature is complete only when packaged Markdown assets are the sole source for every managed default skill and reference, all refresh paths replace those assets deterministically, and user skills plus project settings survive unchanged.

## Implementation test findings (2026-08-31)

Tested the implementation directly against this plan's own acceptance criteria (compile, full test suite, and direct simulation of the two riskiest paths), not just the test suite it ships with. `npx tsc -p .` is clean and `node --test` passes 145/148 (the same 2 pre-existing, unrelated failures -- a PDF-path-traversal test and an `xlwt`-dependent XLS test -- plus 1 skipped; the 4 net-new stage-17 tests all pass).

What works well: `projectInitializer.ts` dropped from 1568 to 549 lines with no `buildDefaultSkill`/`buildDefaultSkillReference`/template-string generator left in it. `resources/project-shell/` contains all 12 skills and 4 references, and `release/editorlm-0.3.18.vsix` was unzipped and confirmed to actually contain the full tree. The placeholder layer (`renderManagedAsset` in `src/project/projectAssets.ts`) uses explicit `{{TOKEN}}` markers and throws on an unresolved one, preventing silent substitution failures. `restoreEditorLmWorkflowDefaults` correctly preserves user skills and `PROJECT_SETTINGS.md` while overwriting deliberately altered defaults (covered by test). Skill-body content and word budgets from the 2026-08-30 readability pass carried over byte-for-byte.

One problem is serious enough to hold this release.

**Real operational rules were dropped, not migrated, while skill files still point at them by name.** The previous `AGENTS.md` (restructured in the 2026-08-30 readability pass) had explicit content for: the numbered workflow order (Add sources -> Project Definition -> Source Processing -> Evidence Review -> Embedding -> Plan/Draft/Review/Finalize); the "Completion gate for source-grounded artifacts" (the specific list of blocked artifact types and the partial-labeling exception); "Base, examples, and templates" (never modify files under `sources/`, `base/`, `examples/`, `templates/`); "File locations" (Markdown as the default editable format, `draft/` vs `deliverables/`, `.editorlm/tmp/` usage); and "Editing an existing document" (the present-one-or-two-changes-and-wait procedure). None of that text exists anywhere in `resources/project-shell/` -- confirmed by grepping the whole tree. Yet `skills/defaults/draft/SKILL.md` and `skills/defaults/review/SKILL.md` still say "the shared writing rules govern... incremental approval for broad revisions" and "follow the shared incremental-edit rule" -- pointing at a rule that is defined nowhere in the packaged assets. This was not caught because the roughly 700 golden-string tests that used to pin that exact wording were deleted along with the old generator rather than used as a preservation checklist during the migration.

Since the whole reason for this workstream was Codex skipping steps and losing track of what to do next, shipping this as-is would plausibly make that exact problem worse, not better -- this is missing operational content with dangling references to it, not a style regression.

Recommendation: do not release 0.3.18 as built. Restore the missing rules either in the router or in an explicit shared reference file that the skills identify directly instead of using a vague shared-rules pointer.
