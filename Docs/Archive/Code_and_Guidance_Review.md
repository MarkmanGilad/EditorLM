# Code and Guidance Review — outstanding items

> **Archived.** A dated review snapshot taken after release 1.2.1. Anything still outstanding belongs in a stage document or [Release Readiness](../Operations/Release_Readiness.md), not here.

**Status: current state as of 2026-09-03, after release 1.2.1.** The findings that were
accepted and implemented in 1.1.4 have been removed from this document along with the
review discussion, verdicts, and open questions that produced them;
`Docs/Implementation/ImplementationLog.md` holds the dated record. What remains below is
the current state of the codebase and the items that are still open.

## Contents

- [Resolved and closed](#resolved-and-closed)
- [Open — managed guidance](#open--managed-guidance)
- [Open — code structure](#open--code-structure)
- [Decided against](#decided-against)
- [Current measurements](#current-measurements)

## Resolved and closed

Recorded only so the same findings are not re-raised. Each was verified against the
working tree, not against the log.

- **Source-path validation** is now one rule in two languages.
  `require_evidence_source` and `canonicalEvidenceSourcePath` perform the same checks in
  the same order, reject `.`, `..` and empty components, reject a leading `/` and a drive
  prefix without depending on host platform behaviour, and return the same canonical
  string. `isReservedSourceMaterialPath` now uses `canonicalSourcePathParts`, so the two
  functions no longer disagree about what `sources` means. Invalid legacy registry keys
  fail visibly rather than being skipped silently.
- **Managed Python assets** — all eight tools are LF-pinned raw assets under
  `resources/project-shell/tools/`, installed by byte copy through `refreshManagedTools`
  in all three initializer flows, never through `renderManagedAsset()`. All seven
  TypeScript builders are deleted; `src/project/` is four files. `py_compile` and
  installed-byte coverage exist.
- **Webview hardening** — nonce-bound CSP on both scripted webviews, with rendered
  styling and interaction verified.
- **Dead code** — `workArtifactPaths` and `assessEmbeddingAllowance` removed;
  `currentProjectLayoutVersion` is now used in the default parameters rather than
  duplicated as a literal.
- **`atomicWrite`** consolidated; `normalizeRelativePath` reduced to one definition.
- **PDF-link contract** — the literal agent instruction is retained with contract
  coverage against the builder and parser semantics.

## Open — managed guidance

### G1. The `work/retrieved/` conflict is unresolved

`AGENTS.md` states: *"Keep `work/` for user-facing documents and requested deliverables.
Put temporary internal files under `.editorlm/tmp/`."*

`gateway/skill-service/skills/research/SKILL.md:14` still states: *"Save downloaded
candidates under `work/retrieved/<site>/`; they are not evidence."*

Unapproved web downloads that are explicitly not evidence and not deliverables match the
router's description of internal files. Either move the skill to
`.editorlm/tmp/retrieved/<site>/`, or name retrieved candidates as a permitted exception
in `AGENTS.md`. The skill now lives on the skill service, so the change ships through the
service rather than through the VSIX.

### G2. Two cross-skill reference links resolve nowhere

`skill_store.load()` bundles only `<skill>/references/**`. Two skills link outside their
own directory:

- `draft/SKILL.md:20` → `../finalize/references/hebrew-html.md`
- `medical-committee-argument/SKILL.md:10` → `../medical-evidence-classification/references/impairment-schedule.md`

Neither skill has a `references/` directory, and the local default bodies were removed in
1.2.0, so the agent is told to read a file that is neither in the payload nor on disk.
Draft loses the Hebrew RTL print-CSS instruction; Medical Committee Argument loses the
impairment-schedule reference. Either bundle cross-referenced files into the payload, or
rewrite the two links to direct the agent to `get_skill` for the owning skill.

### G3. `get_skill` failure has a prohibition but no instruction

`AGENTS.md` says *"Never infer or substitute a missing managed procedure"* and does not
say what the agent should do or report instead. With no local full-body fallback, failure
is a normal operational state — offline, expired token, service unreachable, unconfigured
URL — so the user-facing behaviour is currently model-dependent.

### G4. The citation rule is restated in six places, with drift

The rule *ground material claims in original sources, give each a direct precise link,
never cite a summary or invent one* appears in `AGENTS.md` and in five skills. The
repetition is deliberate — an agent reading one skill should not depend on the router
having been attended to — but the six statements are not identical: only Draft and Review
mention summaries, only the medical skills require exact page and location, and only
Draft names quotations, pages, links and references individually.

The action is alignment, not deletion. Divergent redundancy means each skill teaches a
slightly different rule and the strictest version applies only where it happens to be
written.

### G5. Draft carries a finalization concern

`draft/SKILL.md` establishes Markdown as the default and Finalize as the owner of
DOCX/PPTX, then instructs Draft to include managed RTL print CSS in user-facing Hebrew
Markdown. This is why working Markdown begins with a `<style>` block containing
`@media print` rules.

Retained deliberately, because direct Markdown preview and print are supported outputs.
Listed here so the coupling is a recorded decision rather than an accident.

### G6. `tools/README.md` still duplicates the skills

At 4,950 bytes it remains the largest managed asset. Its Evidence PDF, Hebrew DOCX, and
HTML/PDF sections restate what the corresponding skill says and then link back to that
skill, producing a skill → README → skill loop. Reducing it to invocation syntax plus
approval level, with behaviour left to the skills, would remove roughly a third.

`AGENTS.md` has already been trimmed: the duplicated workflow list and routing table are
gone.

## Open — code structure

### C1. `extension.ts` is 703 lines

Down from 803 — Microsoft Welcome handling and source reconciliation were extracted
without changing runtime order or timing. The remaining concerns still share one file:
activation and command registration, the gateway connectivity test, welcome-panel
rendering and refresh (the largest block), project folder and file visibility, Codex
sidebar, and workspace and initialization helpers. Most destination modules already
exist. The target is an `activate` that only wires: construct services, register
commands, register providers, delegate.

### C2. Small helper duplication remains

| Helper | Copies |
|---|---:|
| `isRecord` | **5** — `embeddingContract`, `embeddingGatewayClient`, `skillGatewayClient`, `schedule`, `projectInitializer` |
| `exists` / `pathExists` | **4** — `projectCorpus`, `projectStructureMigration`, `extension`, `projectInitializer` |

Low risk, and deliberately deferred: the standing decision is to share only non-trivial
or byte-identical copies rather than create a generic utility bucket. Recorded so the
count is known. Note that `skillGatewayClient` added a fifth `isRecord` in 1.2.0, so the
count grows with each new module.

### C3. Webview markup remains in TypeScript

`ui/welcome.ts` and `ui/panel.ts` hold roughly 121 lines of HTML, CSS and inline
JavaScript in template literals. CSP and nonces are now enforced, which was the security
half. Extracting the static assets to `media/*.html|css|js` loaded through
`webview.asWebviewUri` was deliberately left until afterwards and has not been done.

### C4. SQL convention is split

`indexStore.ts::migrate` holds a 45-line `CREATE TABLE` block with further statements at
lines 119 and 191, while the gateway keeps its schema in real `.sql` files under
`gateway/supabase/migrations/`. Inline SQL in a data-access layer is normal and no change
is recommended; recorded only because the two conventions surprise a new reader.

## Decided against

Not open items. Listed so they are not re-proposed.

- **Moving managed assets to `%LOCALAPPDATA%`** — see `Managed_Asset_Relocation_Plan.md`.
- **Extracting `PROJECT_SETTINGS.md` to a packaged asset** — it is a dynamic typed
  serializer, not a static asset.
- **Generating the PDF-link instruction through `renderManagedAsset()`** — an unnecessary
  architectural dependency.
- **Verbatim unification of skill instructions** — the differences are mostly
  task-specific and justified. G4 asks for alignment of one rule, not uniform text.

## Current measurements

For orientation when judging the items above.

| Measure | Value |
|---|---|
| `src/` TypeScript | 46 files; `src/project/` reduced to 4 |
| Longest file | `extension.ts`, 703 lines |
| Managed Python | 8 raw assets, LF-pinned, byte-copied |
| Managed Markdown in the VSIX | `AGENTS.md`, `PROJECT_MAP.md`, `tools/README.md`, 13 skill envelopes |
| Skill bodies and references | 20 files, server-only under `gateway/skill-service/skills/` |
