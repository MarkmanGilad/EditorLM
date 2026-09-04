# Managed Asset Relocation Plan

> **Archived.** Superseded by [Stage 13 — Server Skills and Protected Hosted Assets](../Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md). Historical analysis only.

**Status: Superseded on 2026-09-02 by Stage 13 Server Skills and Protected Hosted
Assets.** Retained only as historical analysis of a per-machine asset-store option.

## Decision

The per-machine relocation described below was declined because it only moved readable
assets between local directories. The later product decision is different: managed
default skill bodies will be delivered as complete authenticated server payloads under
[Stage 13](../Implementation/13_Server_Skills_and_Protected_Hosted_Assets.md), while
meaningful native Codex skill stubs and user-owned skills remain local.

**Rationale**

1. **The primary asset cannot be made secret by relocation.** The managed default skills
   are the product's highest-value asset. Any mechanism that lets an agent use a skill
   places its text in model context, where a determined authorized user may capture it.
   Stage 13 therefore targets copying resistance, entitlement, controlled updates, and
   removal of locally packaged bodies rather than claiming cryptographic secrecy.
2. **The secondary benefits do not justify a migration.** Version drift is largely
   self-healing: per `Implementation/17_Managed_Skill_Assets.md`, a normal extension
   update refreshes the complete managed asset tree, so a project receives current
   assets when it is next opened. Drift persists only in projects nobody opens, which
   are not running. What remains — ~9.5 MB duplicated per project in the user's sync
   quota, and managed files sitting where other applications can modify them in place —
   is real but minor, and does not warrant a `layout_version` migration across the
   installed base.
3. **Commercial control already exists elsewhere.** Entitlement is enforced at the
   EditorLM gateway: embedding and semantic retrieval require a valid account. That is a
   stronger and already-built control than file placement. Effort is better spent
   verifying that this enforcement is tight — that the product degrades visibly without
   a valid account, that entitlement is checked server-side rather than by a local flag,
   and that an account is bound to an installation — together with written licence terms
   in the beta agreement.

## Relationship to the active plan

- Do not implement the local `assets/<assetSetVersion>/skills/defaults/` design below.
- Stage 13 intentionally sends each selected skill as one complete payload to preserve
  agent performance; it does not use the former narrow-decision-only design.
- Local source-processing tools and private project data remain local. Server skill
  loading does not break the local-first data boundary because it sends no project
  content.
- The historical size, migration, and tool-path analysis below may still inform a
  separate future relocation of non-skill binaries, but it is not the active skill plan.

The technical analysis below remains valid and can be reused if the layout is revisited
for reasons other than asset protection.


## Contents

- [Purpose](#purpose)
- [Current state](#current-state)
- [Goals](#goals)
- [Target layout](#target-layout)
- [Ownership boundary](#ownership-boundary)
- [Agent access problem](#agent-access-problem)
- [Component changes](#component-changes)
- [Migration](#migration)
- [Risks and non-goals](#risks-and-non-goals)
- [Acceptance criteria](#acceptance-criteria)
- [Implementation order](#implementation-order)

## Purpose

Move EditorLM's managed product assets out of every user project and into the existing
per-user runtime directory, leaving each project with a version manifest instead of a
copy.

This plan was written from `Docs/` and from the on-disk state of an installed project.
It does not assume access to `src/`; every file and symbol named under
[Component changes](#component-changes) must be verified against the code before work
begins.

**This is not an obfuscation measure.** It reduces how far product assets travel; it
does not attempt to hide them from a determined local user. See
[Risks and non-goals](#risks-and-non-goals).

## Current state

`projectInitializer.ts` copies the packaged `resources/project-shell/` tree into each
new project and replaces it on every managed refresh. Measured in one installed
project:

| Location | Size | Contents |
|---|---:|---|
| `.editorlm/law/` | **9.5 MB** | `DisabilityStatue.{pdf,html,doc,docx}`, `statute_dict.json`, `para_ids.json`, `chapter_description.json` |
| `.editorlm/tools/` | 204 KB | 8 Python scripts, **2,478 lines** |
| `.editorlm/skills/defaults/` | 80 KB | 18 managed skills incl. `medical-committee-argument`, `medical-evidence-classification`, `evidence-review` |
| `.editorlm/templates/defaults/` | 40 KB | `Hebrew-Template.docx`, `Hebrew-Template.dotx` |
| **Total** | **~9.8 MB** | Duplicated per project |

### Observed consequences

1. **Assets travel with projects.** A project folder is the user's working artifact:
   it is shared with colleagues, placed on firm network drives, backed up, and synced.
   The sample project sits inside a Dropbox tree, so the complete managed asset set is
   replicated to a third-party cloud account and to every device linked to it. This is
   normal, expected user behavior — the layout, not the user, is the problem.
2. **Version drift.** An older project retains the asset versions it was created with.
   After an extension update, different projects run different `ocr-source.py`
   revisions, which makes `PROCESSOR_VERSION` unreliable as a reprocessing signal.
3. **Duplication.** Ten projects hold ten copies of the 9.5 MB statute set — 95 MB of
   redundant sync traffic and storage in the user's own cloud quota.
4. **Third-party mutation.** The sample project contains
   `templates/defaults/~$brew-Template.dotx`, a Word lock file: an external application
   opened a managed asset in place. `Codebase_Architecture_Guide.md` already records
   the related concern that Codex should report a defect rather than patch a managed
   tool inside a user project. Assets that are not present cannot be modified.

## Goals

In priority order:

1. **A single installed copy per machine**, shared by all projects.
2. **Deterministic versioning** — a project records which asset set produced its
   artifacts.
3. **Smaller, faster, cleaner projects** — no multi-megabyte product payload in the
   user's sync scope.
4. **Reduced incidental exposure** of product assets.

Explicitly *not* a goal: preventing a local user from reading the assets.

## Target layout

Add a versioned asset store beside the runtimes that already exist.

```text
%LOCALAPPDATA%\EditorLM\runtime\            (Windows)
~/Library/Application Support/EditorLM/runtime/   (macOS)
  python-3.12.10/                  existing
  ocr/tesseract-<version>/         existing
  assets/<assetSetVersion>/        NEW
    tools/
    skills/defaults/
    templates/defaults/
    law/impairment-schedule/
    PROJECT_MAP.md
    ASSET_MANIFEST.json
```

`<assetSetVersion>` is an explicit identifier (for example `1.0.3`), **not** the
extension version, so an asset-only change can ship without implying a code change.

Version the directory rather than overwriting it:

- Two extension versions can coexist during an upgrade or rollback.
- Installation is write-to-temp-then-rename, so a partial write is never observable.
- A project that records an older `assetSetVersion` can still be diagnosed exactly.

Retain the current and previous asset sets; prune older ones on successful activation.

## Ownership boundary

After the move, everything under a project belongs to the user or is derived from the
user's sources.

| Path | Owner | After this change |
|---|---|---|
| `sources/`, `work/` | User | Unchanged |
| `.editorlm/knowledge/`, `processed/`, `state/`, `excluded/` | Derived | Unchanged |
| `.editorlm/skills/user/**` | User | Unchanged — never managed, never overwritten |
| `.editorlm/PROJECT_SETTINGS.md` | Project setup | Gains `asset_set_version` |
| `.editorlm/migrations/` | Product | Gains a one-time relocation record |
| `AGENTS.md` | Product | **Stays in the project** — see below |
| `.editorlm/PROJECT_MAP.md` | Product | Stays; links rewritten |
| `.editorlm/law/`, `tools/`, `templates/defaults/`, `skills/defaults/` | Product | **Removed from the project** |

`AGENTS.md` and `PROJECT_MAP.md` stay because agent discovery depends on their presence
at a known path, they are small, and they contain routing rather than procedure. This
is a constraint on their content: **the router must not carry proprietary procedure.**
Any substantive instruction that migrates into the router defeats the relocation.

## Agent access problem

This is the decisive design question and it must be settled before implementation.

Codex operates on the workspace folder. Assets moved to `%LOCALAPPDATA%` may be outside
its normal read scope, or reachable only with per-path approval prompts. Each asset
class has a different consumer, so each needs a different answer.

### `law/` — no problem

Consumed by the `search_impairment_schedule` MCP tool, which runs in the extension host
with full filesystem access. Codex never reads these files directly. **Move it as-is.**
This is 97% of the relocated bytes and carries the least risk — do it first.

### `templates/defaults/` — no problem

Consumed by `finalize-word.py` / `build_hebrew_docx.py`, which receive a template path.
Pass the runtime path as an argument.

### `tools/` — low risk

Codex invokes them as `python <script> <args>`. The script path becomes absolute and
outside the workspace, which is acceptable — it is an argument to the interpreter, not
a workspace read. Two required changes:

1. Every tool must accept an explicit `--project-root`. They currently infer the
   project from the working directory and relative paths; that inference breaks once
   the script no longer lives inside the project.
2. `project_layout.py` must resolve `PROJECT_SETTINGS.md` and
   `state/project-settings.json` from that argument rather than from its own location.

Approval prompts will display absolute runtime paths. Confirm this reads acceptably
before shipping.

### `skills/defaults/` — the real constraint

The router instructs Codex to read *"the names and frontmatter of
`.editorlm/skills/user/**/SKILL.md`"*, and the default skills are read the same way.
Discovery therefore depends on files being present and enumerable in the workspace.

Three options:

| Option | Mechanism | Assessment |
|---|---|---|
| A | Filesystem junction / symlink from the project to the runtime store | **Reject.** Dropbox and OneDrive traverse junctions: the assets would sync anyway, defeating the purpose, and a broken link on a synced-to-another-machine project is a support burden. |
| B | Stub `SKILL.md` in the project — frontmatter only — with the body fetched over MCP | Preserves discovery exactly; body is served by the extension from the runtime store. |
| C | New MCP tool `editorlm_list_skills` + `editorlm_get_skill(name)`; no skill files in the project | Cleanest separation, but changes how the router discovers skills and how a user skill overrides a default. |

**Recommendation: option B**, with option C as a later step if it proves clean.

Option B keeps the override semantics intact: `.editorlm/skills/user/**` continues to be
read directly from disk and continues to take priority over an overlapping default, with
no new resolution rule to design.

Note that this delivers the local, offline form of the server-side skill service
considered separately: the extension serves skill text on request from a store the
project does not contain, with no network dependency, no availability risk, and no
conflict with the local-only guarantee in `Source_Processing_Design.md`.

## Component changes

Verify each name against `src/` before starting.

| Component | Change |
|---|---|
| `project/projectInitializer.ts` | Stop copying `law/`, `tools/`, `templates/defaults/`, `skills/defaults/`. Write `asset_set_version` into `PROJECT_SETTINGS.md`. Keep creating `skills/user/`, `AGENTS.md`, `PROJECT_MAP.md`. |
| `project/projectAssets.ts` | Split responsibilities: install the asset set into the runtime store on activation; render only the small project-resident router and map. |
| New: runtime asset resolver | Resolve `assets/<version>/` per platform; verify presence and integrity on activation; expose paths to every consumer. Single source of truth for asset paths. |
| MCP server (`src/mcp/`) | Add `editorlm_get_skill`. Point `search_impairment_schedule` at the runtime `law/` path. |
| `.editorlm/tools/*.py` | Add `--project-root`; accept template and data paths as arguments. |
| `project_layout.py` | Resolve project paths from `--project-root`, not from `__file__`. |
| `PROJECT_MAP.md` | Rewrite `tools/README.md` and `templates/defaults/` links, which will no longer resolve inside the project. |
| `AGENTS.md` | Describe skill resolution under the chosen option. Keep it routing-only. |
| Installers (Windows, macOS) | Provision `runtime/assets/<version>/`; verify after install as the Python and OCR runtimes already are. |
| VSIX packaging test | Assert the asset tree is packaged, and that no managed asset is written into a project fixture. |

## Migration

Existing projects must not break. Follow the `layout_version` precedent already
implemented in `project_layout.py` and the `AGENTS.legacy.md` archival precedent in
`.editorlm/migrations/`.

1. Introduce `layout_version: 3`.
2. On opening a `layout_version < 3` project with the new extension:
   a. Ensure the runtime asset set is installed.
   b. Record `asset_set_version` and `layout_version: 3` in `PROJECT_SETTINGS.md`.
   c. Write `.editorlm/migrations/relocated-assets.json` — timestamp, removed paths,
      previous asset versions, extension version.
   d. Delete `.editorlm/law/`, `tools/`, `templates/defaults/`, `skills/defaults/`.
   e. Refresh `AGENTS.md` and `PROJECT_MAP.md` from the packaged assets.
   f. Leave `skills/user/`, sources, knowledge, processed artifacts and work untouched.
3. Deletion must be conservative: remove only paths matching the known managed
   manifest. Anything unexpected under a managed directory is moved into
   `.editorlm/migrations/orphaned/` and reported, never deleted.

### Downgrade and mixed versions

A project migrated to `layout_version: 3` opened by an older extension will find no
tools or skills and will misbehave. Mitigations:

- Older releases already check `layout_version` and can be made to refuse politely
  rather than fail obscurely — but only in versions that ship after this check exists.
- For releases already in the field, state the constraint in the release notes: after
  upgrading, do not reopen projects with an older EditorLM.
- Given the closed-beta install base, an explicit forward-only migration is acceptable.
  Confirm this against the actual installed versions before release.

### Python runtime coupling

The tools import pinned packages from the private virtual environment. Relocating the
scripts next to that environment removes a hidden coupling — today a project can hold
scripts from one release while the machine holds a runtime from another. Record both
the asset set version and the Python runtime version in `ASSET_MANIFEST.json` and
verify the pair on activation.

## Risks and non-goals

### What this does not do

It does not hide anything from a determined local user. The assets remain on the
machine, unencrypted, readable at a documented path. Anyone willing to open
`%LOCALAPPDATA%` will find them.

What changes is reach. Today the asset set is replicated into every project folder and
travels wherever that folder goes — a shared drive, a colleague's inbox, a Dropbox link,
a backup service. After the move it sits in one machine-local directory that is not part
of any project the user shares. Realistic leakage of a product like this is far more
often an incidentally shared folder than reverse engineering.

Treat this as reducing accidental distribution, not as a protection mechanism. Do not
let it substitute for licensing enforcement at the gateway, which remains the actual
commercial control.

### Risks

| Risk | Mitigation |
|---|---|
| Codex cannot read skills outside the workspace | Settled by option B before implementation; prototype the stub + MCP fetch on one skill first |
| Migration deletes something user-owned | Manifest-driven deletion only; unknown files quarantined under `migrations/orphaned/` |
| Old extension opens a migrated project | `layout_version` gate, release notes, forward-only migration |
| Corrupt or partial asset installation | Versioned directory, temp-then-rename, integrity check on activation, previous version retained |
| Antivirus or controlled-folder-access blocks writes to `%LOCALAPPDATA%` | Already exercised by the existing Python and OCR runtimes; reuse the same installer paths and error reporting |
| Support loses visibility into which assets ran | `asset_set_version` in `PROJECT_SETTINGS.md`; include it in the work log entry for each processing run |

### Deliberately unchanged

- `.editorlm/skills/user/**` semantics — user skills stay in the project and keep
  priority over defaults.
- The local-only guarantee — nothing here introduces a network dependency.
- The consent model — no new approval gate.

## Acceptance criteria

1. A newly created project contains **no** `law/`, `tools/`, `templates/defaults/`, or
   `skills/defaults/` directory, and is under 1 MB before sources are added.
2. `PROJECT_SETTINGS.md` records `asset_set_version` and `layout_version: 3`.
3. All existing workflows succeed unchanged on a relocated project: source processing,
   OCR, embedding, impairment-schedule search, drafting, Word finalization.
4. A `layout_version: 2` project migrates on open, retains every user artifact, and
   produces a `migrations/relocated-assets.json` record.
5. A user skill under `skills/user/` still overrides an overlapping default.
6. Two extension versions installed in sequence do not corrupt the asset store; rollback
   to the previous version works.
7. The packaging test asserts assets are in the VSIX and absent from a project fixture.
8. Removing the runtime asset store produces a clear, actionable error rather than a
   silent failure.

## Implementation order

Each step is independently shippable and independently verifiable.

| Step | Scope | Why this order |
|---|---|---|
| 1 | Runtime asset resolver + installer provisioning of `assets/<version>/` | Foundation; nothing else works without it |
| 2 | Move `law/` | 97% of the bytes, zero agent-access risk, immediate user-visible win |
| 3 | Move `templates/defaults/` | Small, path-argument only |
| 4 | Move `tools/`, add `--project-root` | Contained; the `PROCESSOR_VERSION` benefit lands here |
| 5 | Prototype option B on one skill | Settles the open design question on real behavior |
| 6 | Move `skills/defaults/` | Highest-value assets; only after step 5 proves the mechanism |
| 7 | `layout_version: 3` migration for existing projects | Last, so it migrates to a layout already proven on new projects |

Steps 1–3 deliver most of the size and duplication benefit with essentially no risk to
agent behavior, and can ship before the skill question is settled.

Increment the extension version for each shipped step, and record the asset set version
separately so an asset-only refresh is distinguishable from a code change.
