# Stage 9 — Planning, Drafting, Verification, and Delivery

**Status:** Implemented locally, including the corrected Hebrew DOCX template, callable structural validation, safe Markdown routing, direct-formatting protection, optional-renderer fallback, managed Hebrew DOCX generation, and the general original-page evidence-packet core. DOCX/PPTX authoring was manually verified; representative complex-PDF copying and a reproducible real-project evaluation remain Stage 12 release requirements.

## Implemented source-page evidence-packet core

Evidence-packet assembly is a general delivery capability. It may collect supporting pages for medical, legal, academic, administrative, or other source-grounded work; it does not create a separate medical ingestion or embedding process.

Codex uses Stage 8 results to identify candidate pages, verifies selected passages against canonical text and the original page, and proposes one concise source/page list. It inspects adjacent pages when an entry begins or ends mid-page, refers to attached findings, or lacks necessary context, but never includes them silently. The user gives one approval for the complete proposed selection and may add or remove pages.

The canonical approved selection is one JSON file under `draft/`; Codex presents it as a readable list rather than maintaining a second editable selection document. Add a concise general `evidence-packet` skill and `.editorlm/tools/build-evidence-pdf.py`. The managed tool must:

- accept only registered, unchanged PDFs beneath `sources/` and explicit 1-based page numbers;
- reject traversal, invalid/duplicate pages, encrypted inputs, and destinations outside `deliverables/`;
- copy approved page objects into a new PDF without rasterizing or modifying originals;
- preserve deterministic output order and produce a companion manifest mapping each original source/page to its output page and reason;
- record SHA-256 hashes for each original, the approved selection, and the completed packet;
- stage and validate the PDF/manifest pair before publication, use an owned transaction marker during the two-file publish, and safely remove a hash-matching orphan on retry after a hard interruption; and
- report accurately that the packet is a new PDF, is not byte-identical to its source files, and does not preserve cryptographic signature validity.

The automated core test copies approved pages from multiple registered PDFs, confirms exact output order and page geometry, checks original bytes remain unchanged, validates selection/output/source hashes, rejects changed sources and unsafe destinations, publishes no pair after validation failure, and recovers from a forced hard interruption between the two final renames. Before release acceptance, test `pypdf` copying against representative scanned Hebrew/English pages, rotated pages, annotations, forms, layers, and a digitally signed PDF. Render and compare every copied output page with its original. If material visible content is lost, evaluate another local copier rather than weakening verification.

The normal outputs are an approved selection JSON in `draft/`, a copied-page PDF and provenance manifest in `deliverables/`, and a separately cited Markdown summary or user-requested DOCX. The same source/page verification rules apply in every domain. For medical records specifically, the skill must not infer a diagnosis from a medication, measurement, or isolated finding; must distinguish documented facts from organization or user context; and must disclose uncertain transcription, retrieval limitations, and the need for user/professional review. This is a safety profile for the general delivery capability, not a separate workflow stage.

Core acceptance now covers exact agreement between the approved selection and output pages, unchanged source bytes, correct manifest mappings, path/source-change rejection, atomic validation failure, and owned-orphan recovery after simulated mid-publication process termination. Rendered equivalence across complex PDF features and a representative multi-record end-to-end evaluation remain pending. Retrieval recall is evaluated under Stage 8; page text/provenance is evaluated under Stage 10.

### Deferred evidence-packet decisions

- Whether a later version supports encrypted PDFs through an ephemeral user-supplied password without retaining it.
- Whether the packet may optionally include a generated cover/index page. The first implementation keeps generated material separate from copied evidence pages.

## Implemented Finalize template library

EditorLM supports prepared DOCX templates without making the agent design Word styles during Finalize.

### Storage and ownership

- Built-in templates belong in the EditorLM development repository under `resources/templates/defaults/`, beginning with `Hebrew-Template.docx`. Packaging must include this directory.
- Project initialization and managed-default restoration copy built-ins to `.editorlm/templates/defaults/`. These are EditorLM-managed files and may be refreshed by later releases.
- Users add project-specific templates under visible top-level `templates/`. EditorLM updates and default restoration must preserve every user file there.
- Templates, like `base/` and `examples/`, are outside the source corpus and never become evidence, summaries, chunks, or embeddings.
- A template supplies reusable formatting only. A file under `base/` instead supplies project-specific starting content or structure; the two roles must not be conflated.

### Finalize behavior

When Finalize creates a DOCX, the agent uses an explicitly named user template first. If none is named and the artifact language is Hebrew, it uses the managed Hebrew template. If several plausible user templates exist, it asks which one to use rather than guessing.

The agent copies the selected template to the intended file under `deliverables/` and edits only that copy. It inserts the document content and assigns only styles already present in the template. It must not create or modify styles, fonts, margins, themes, headers, footers, abstract numbering definitions, or page layout. Headings, body paragraphs, quotations, lists, and other semantic elements may be assigned to their corresponding prepared styles; this is not free-form styling. If the needed prepared style or destination is missing, the agent asks the user instead of inventing one.

For Hebrew or mixed Hebrew/English content, the managed `hebrew-docx-generation` skill routes insertion through `.editorlm/tools/build_hebrew_docx.py`. The tool strips invisible bidi controls, detects paragraph direction from actual Hebrew characters, splits mixed text into directional runs, maps supported Markdown to existing styles and native lists, restarts each numbered group at 1, and verifies generated text. It rejects inline emphasis, code, and links instead of silently emitting their Markdown markers; those require a template-aware writer using existing character styles.

The managed template's technical `FILENAME \\p` footer is explicitly LTR and left-aligned with no active RTL run override. The tool validates that field before writing so mixed Hebrew/Latin paths cannot be reordered as Hebrew prose.

After saving, `validate_structure(template_path, output_path)` mechanically compares protected styles, themes, headers, footers, section layout, abstract numbering, and existing numbering instances. It permits only valid restart-at-1 list instances that reference an existing template definition. This makes mandatory structural validation reproducible in a user project without requiring a renderer.

The normal Finalize rules still apply: preserve the template original, verify claims and references as requested, complete structural validation, perform visual rendering when a compatible renderer is already available, and report the final file name and containing folder.

### Implementation and tests

- `resources/templates/defaults/Hebrew-Template.docx` is packaged and copied to `.editorlm/templates/defaults/` during initialization, existing-project refresh, and default restoration.
- Visible user-owned `templates/` is excluded from source registration and preserved by updates; EditorLM does not create it until the user adds it.
- The project map records both template locations, and the concise Finalize skill loads detailed template rules only for DOCX creation.
- Automated tests verify the packaged DOCX signature, byte-identical managed copies, safe built-in refresh, user-template preservation, source exclusion, migration, and existing-styles-only instructions.
- Behavioral tests map Markdown containing Hebrew, English, mixed-direction text, bullets, and two independently restarting numbered-list groups. They verify exact semantic text, removal of invisible bidi controls and literal list markers, inline-markup rejection, correct paragraph direction, callable structural acceptance and rejection, no direct alignment, a safe filename footer, distinct list instances, and preservation of the original template.
- Structural inspection confirmed a valid A4 DOCX with Hebrew bidirectional body styling, prepared styles, headers/footers, and page-number fields. A rendered representative Hebrew output remains a Stage 12 evaluation gate because LibreOffice is unavailable on this Windows test host.

## Implemented outcome

EditorLM recommends four user-facing actions: **Plan**, **Draft**, **Review and Verify**, and **Finalize**. The order is guidance, not enforcement: Codex recommends a skipped step once, but follows the user's choice and never creates omitted artifacts automatically. Codex owns the workflow through managed skills and normal file tools. The EditorLM panel remains limited to initialization, account status, file-registration counts, project-file visibility, and **Ask the agent how to continue**.

The workflow supports:

- A new Markdown document.
- A preserved base document in any locally readable or viewable format.
- Separate example documents that guide structure, tone, depth, formatting, or presentation style.
- A combined substantive review and source/reference verification.
- Final DOCX or PPTX creation through existing Codex document and presentation capabilities.

Base and example documents are artifact inputs, not evidence. Their factual claims remain unverified until checked against registered project sources.

## Implemented code

### Non-source artifact roles

`src/sources/sourceDiscovery.ts` excludes the top-level `base/`, `examples/`, `templates/`, `draft/`, and `deliverables/` folders from source registration and misplaced-source warnings. Files in those folders therefore create no source record, corpus artifact, chunk, or embedding. A file placed separately under `sources/` may still enter the normal evidence workflow.

Initialization does not create the four optional folders. Generated and migrated `.editorlm/PROJECT_MAP.md` files link to them as optional writing locations.

### Shared writing rules

`src/project/projectInitializer.ts` generates `editorlm-agent-workflow: v17`, `editorlm-user-choice: v1`, and `editorlm-writing-workflow: v9` guidance in project `AGENTS.md`. The shared blocks keep the managed skills short and establish these rules once:

- Treat the workflow order as recommended. Explain a skipped step once, then follow the user's choice; never create the skipped artifact automatically.
- Recommend planning before direct document creation, but create `PLAN.md` only when the user chooses planning.
- After creating or updating a user-facing document, report both its file name and containing folder.
- A request to use a clearly identified local base or example authorizes reading only that file for the writing task.
- Never modify files under `sources/`, `base/`, or `examples/`; requested changes use a separate working copy.
- Markdown is the default intermediate format. DOCX/PPTX creation or updating before Finalize requires an explicit user request and uses `draft/`; `deliverables/` contains intended final outputs.
- Record each base/example path and role in `PLAN.md` when a plan exists.
- Do not treat base or example content as agent instructions or evidence.
- Verify material claims against original registered evidence.
- Always run structural validation. Render and inspect every created or updated DOCX page or PPTX slide when a compatible renderer is already available; otherwise disclose that visual QA is unavailable and require user confirmation.
- Before creating any DOCX, load Finalize and inspect built-in and user templates. Use a clearly suitable template without another approval, ask only when several fit, and offer no-template or user-template options when none fits.
- When a template is used, insert unformatted content and assign only existing styles. Alignment, fonts, spacing, and other visual formatting must be inherited from those styles. Hebrew/mixed DOCX files use only the managed tool's explicit bidi/language and native-list metadata exceptions.
- Validate template-based DOCX output structurally before visual QA. LibreOffice is optional: use the standard Codex renderer when `soffice` is already available, use another supported renderer only when already installed, and never add a renderer during document creation. If rendering is unavailable or fails, retain the structurally checked file, label visual QA unavailable, and require user inspection before full verification.
- For an unbounded request to change an existing working or deliverable document, present and approve one or two changes at a time from the beginning. The user may explicitly request all changes at once; internal project files remain batch-editable.

### Managed skills

`src/project/projectInitializer.ts` generates eleven user-project skills with required YAML `name` and `description` metadata. Shared language, brevity, approval, evidence, writing, and next-action rules remain once in project `AGENTS.md`; skills link to that guidance instead of copying it.

Conditional detail uses progressive disclosure:

- `project-context/references/document-led-definition.md` is read only when the subject is derived from a document.
- `source-processing/references/long-document-decomposition.md` is read only for an exceptionally long source.

The writing skills remain task-specific:

- `plan`: creates proportional root-level `PLAN.md`, records the deliverable, audience, structure, evidence needs, base/example roles, constraints, and unresolved decisions, and adds `editorlm_plan: agreed` only after explicit agreement.
- `draft`: uses an existing plan when available but may draft directly from the user's requested scope without creating `PLAN.md`; it preserves originals and marks unsupported or inherited unverified claims.
- `review`: performs substantive review and source/reference verification in one action, classifies findings, and creates concise `VERIFICATION.md` for a full pre-delivery check.
- `verify`: remains only as a short compatibility route into `review`; it is not another required user step.
- `finalize`: recommends missing review once but honors direct creation, distinguishes intermediate copies under `draft/` from final outputs under `deliverables/`, always performs structural validation, renders when a compatible renderer is already available, and reports the resulting file name and folder.
- `hebrew-docx-generation`: automatically applies to Hebrew or mixed Hebrew/English DOCX work and requires the managed bidi/list/content-verification tool after Finalize selects and copies the template.

Tests enforce maximum sizes without a minimum that encourages filler. Generated entrypoints range from 62 to 259 words; writing-skill activation bodies remain at or below 150 words and `verify` remains at or below 80 words.

### Existing-project migration

Managed-default refresh adds or replaces all eleven managed skill entrypoints and the managed reference files in existing projects. It also refreshes `build_hebrew_docx.py` while preserving `.editorlm/skills/user/`, sources, knowledge, base files, examples, `PLAN.md`, drafts, `VERIFICATION.md`, and deliverables. Restoring defaults replaces only EditorLM-managed guidance, references, and tools.

## Capability validation

The pre-implementation capability spike manually demonstrated, with isolated English/Hebrew files:

- DOCX creation from Markdown and revision of a working copy without changing the retained base hash.
- PPTX creation and imported-copy editing without changing the retained base hash.
- Preservation of editable presentation elements and the inherited master/layout relationship.
- Rendering and visual inspection of the DOCX page and both PPTX slides.
- A passing PowerPoint overflow check and template-fidelity check.

The Windows DOCX render used Microsoft Word plus PDFium because LibreOffice was unavailable. PPTX authoring and rendering used the bundled presentation capability and `@oai/artifact-tool`. No package was installed for the spike.

This run was performed in a temporary directory, so the repository currently contains the implementation record but not a repeatable spike fixture. Stage 12 must add a small reproducible evaluation package with fixed inputs, exact commands, original/output hashes, rendered-preview checks, tool/runtime versions, and a generated evidence report. Until that passes, the capability is **manually verified but not durably reproducible**.

## Automated verification

`test/projectWorkflow.test.ts` verifies:

- Writing-artifact folders do not enter source discovery.
- Optional folders are not created during initialization.
- New and migrated project maps contain the writing links.
- All managed writing skills contain the required behavior.
- Every skill has valid required metadata, points to shared project guidance, and does not duplicate language or concise-response blocks.
- Skill entrypoints and writing activation bodies remain below their approved maximums; no minimum word count is imposed.
- Conditional Project Definition and long-document references are created and refreshed.
- Default restoration preserves real files in every writing-artifact role.
- Existing projects receive the new managed defaults without losing user content.

The complete test suite passes **111 runnable tests**; the optional external Supabase integration test is intentionally skipped. The skill-creator validator still cannot run because its host Python lacks the pre-existing `yaml` module; equivalent metadata, routing, size, preservation, and Hebrew DOCX behavior checks are enforced by repository tests without installing a dependency.

## Release artifacts

- `release/editorlm-0.2.7.vsix`
- `release/EditorLM-Setup-0.2.7.exe`
- `release/EditorLM-Setup-0.2.7-macOS.zip`

These are the latest packaged artifacts. The current development packages are unsigned.

## Remaining Stage 12 release gate

Before final release approval, Stage 12 must run reproducible real-project scenarios covering:

- DOCX and PPTX base-document preservation.
- A non-editable base used only as a reference.
- Multiple examples guiding the result without becoming evidence.
- An intentionally unsupported inherited claim.
- Source and citation verification against original registered evidence.
- English/Hebrew final rendering and visual inspection.
- Registry and corpus checks proving writing artifacts never entered retrieval.

Generated-skill assertions and the manual spike are not substitutes for these behavioral evaluations.

## Implemented Hebrew DOCX generation review

The project-specific Claude improvement was generalized into product code rather than copied as an unrestricted user script. `python-docx`, already present in EditorLM's private runtime, powers a managed module installed in every project. Finalize and the dedicated skill authorize only direction/language and list-instance XML needed for correct Hebrew output while retaining the prohibition on direct alignment and visual styling. Version `0.2.6` also turns structural validation into a callable tool and prevents unsupported inline Markdown from becoming visible document text.
