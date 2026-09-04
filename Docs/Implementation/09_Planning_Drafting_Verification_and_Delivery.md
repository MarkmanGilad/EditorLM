# Stage 9 — Planning, Drafting, Verification, and Delivery

**Status:** **Finished.** Planning, drafting, combined review/verification, finalization, Hebrew DOCX generation, structural validation, template routing, and original-page evidence packets are implemented. Remaining release evaluation is tracked in [Release Readiness](../Operations/Release_Readiness.md); optional future packet features are not committed work.

## Implemented source-page evidence-packet core

Evidence-packet assembly is a general delivery capability. It may collect supporting pages for medical, legal, academic, administrative, or other source-grounded work; it does not create a separate medical ingestion or embedding process.

Codex uses Stage 8 results to identify candidate pages, verifies selected passages against canonical text and the original page, and proposes one concise source/page list. It inspects adjacent pages when an entry begins or ends mid-page, refers to attached findings, or lacks necessary context, but never includes them silently. The user gives one approval for the complete proposed selection and may add or remove pages.

The canonical approved selection is one JSON file under `work/`; Codex may also create a linked review list when the user requests one. Schema version 1 retains the flat original-page list. Schema version 2 defines ordered sections, each with an ID, title, concise summary, verified single-page cover PDF under `work/`, and approved source pages. Codex creates and visually verifies each cover before assembly; the managed tool validates and copies it rather than implementing its own typography or Hebrew RTL renderer. Add a concise general `evidence-packet` skill and `.editorlm/tools/build-evidence-pdf.py`. The managed tool must:

- accept only registered, unchanged PDFs beneath `sources/`, explicit 1-based page numbers, and, for schema version 2, verified one-page covers beneath `work/`;
- reject traversal, invalid pages, encrypted inputs, duplicate section IDs, duplicate pages inside one section, and destinations outside `work/`, while allowing one source page to support different sections;
- copy approved page objects into a new PDF without rasterizing or modifying originals;
- preserve deterministic section/cover/source order and produce a companion manifest mapping each cover and original source/page to its section and output page;
- record SHA-256 hashes for each original, the approved selection, and the completed packet;
- stage and validate the PDF/manifest pair before publication, use an owned transaction marker during the two-file publish, and safely remove a hash-matching orphan on retry after a hard interruption; and
- report accurately that the packet is a new PDF, is not byte-identical to its source files, and does not preserve cryptographic signature validity.

The automated core tests retain schema-version-1 compatibility and cover schema-version-2 section order, one-page cover validation, cross-section source-page reuse, same-section duplicate rejection, manifest mappings, output geometry, unchanged originals, unsafe destinations, atomic failure, and interrupted-publication recovery. Before release acceptance, test `pypdf` copying against representative scanned Hebrew/English pages, rotated pages, annotations, forms, layers, and a digitally signed PDF. Render and compare every copied output page and section cover with its input. If material visible content is lost, evaluate another local copier rather than weakening verification.

The normal outputs are an approved selection JSON in `work/`, optional verified cover PDFs in `work/`, a sectioned copied-page PDF and provenance manifest in `work/`, and a separately cited Markdown summary or user-requested DOCX. The same source/page verification rules apply in every domain. For medical records specifically, the skill must not infer a diagnosis from a medication, measurement, or isolated finding; must distinguish documented facts from organization or user context; and must disclose uncertain transcription, retrieval limitations, and the need for user/professional review. This is a safety profile for the general delivery capability, not a separate workflow stage.

Core acceptance now covers exact agreement between the approved selection and output pages, unchanged source bytes, correct manifest mappings, path/source-change rejection, atomic validation failure, and owned-orphan recovery after simulated mid-publication process termination. The consolidated release-evaluation requirements are recorded in [Release Readiness](../Operations/Release_Readiness.md). Retrieval recall is evaluated under Stage 8; page text/provenance is evaluated under Stage 10.

Exact-page navigation is implemented in EditorLM's packaged read-only PDF viewer. It embeds the Apache-2.0 `mathematic.vscode-pdf` 0.1.11/PDF.js assets. EditorLM validates project-relative Unicode PDF paths and positive page numbers. For an open PDF it reveals the existing panel and sends `goToPage`; otherwise it stores one short-lived request keyed by the fragment-free file path and injects that page when the panel resolves. The webview waits for `pdfViewer.pagesPromise`, applies the page directly, and confirms it through the local **EditorLM PDF Navigation** output channel. This retains the upstream page-readiness correction while removing exact-page links' dependency on VS Code preserving a custom-document URI fragment. Automated source/ordering coverage passes; the packaged VSIX click test remains a release evaluation.

## Implemented Finalize template library

EditorLM supports prepared DOCX templates without making the agent design Word styles during Finalize.

### Storage and ownership

- Built-in templates belong in the EditorLM development repository under `resources/templates/defaults/`, beginning with `Hebrew-Template.docx`. Packaging must include this directory.
- Project initialization and managed-default restoration copy built-ins to `.editorlm/templates/defaults/`. These are EditorLM-managed files and may be refreshed by later releases.
- Users add project-specific templates under `sources/templates/`. EditorLM updates and default restoration preserve every user file there.
- Templates, like `sources/starter/` and `sources/examples/`, are outside the source corpus and never become evidence, summaries, chunks, or embeddings.
- A template supplies reusable formatting only. A file under `sources/starter/` instead supplies project-specific starting content or structure; the two roles must not be conflated.

### Finalize behavior

When Finalize creates a DOCX, the agent uses an explicitly named user template first. If none is named and the artifact language is Hebrew, it uses the managed Hebrew template. If several plausible user templates exist, it asks which one to use rather than guessing.

The agent copies the selected template to the intended file under `work/` and edits only that copy. It inserts the document content and assigns only styles already present in the template. It must not create or modify styles, fonts, margins, themes, headers, footers, abstract numbering definitions, or page layout. Headings, body paragraphs, quotations, lists, and other semantic elements may be assigned to their corresponding prepared styles; this is not free-form styling. If the needed prepared style or destination is missing, the agent asks the user instead of inventing one.

For Hebrew or mixed Hebrew/English content, Finalize's managed `references/hebrew-docx.md` routes insertion through `.editorlm/tools/build_hebrew_docx.py`. The tool strips invisible bidi controls, detects paragraph direction from actual Hebrew characters, splits mixed text into directional runs, maps supported Markdown to existing styles and native lists, restarts each numbered group at 1, and verifies generated text. It rejects inline emphasis, code, and links instead of silently emitting their Markdown markers; those require a template-aware writer using existing character styles.

The managed template's technical `FILENAME \\p` footer is explicitly LTR and left-aligned with no active RTL run override. The tool validates that field before writing so mixed Hebrew/Latin paths cannot be reordered as Hebrew prose.

After saving, `validate_structure(template_path, output_path)` mechanically compares protected styles, themes, headers, footers, section layout, abstract numbering, and existing numbering instances. It permits only valid restart-at-1 list instances that reference an existing template definition. This makes mandatory structural validation reproducible in a user project without requiring a renderer.

The normal Finalize rules still apply: preserve the template original, verify claims and references as requested, complete structural validation, perform visual rendering when a compatible renderer is already available, and report the final file name and containing folder.

### Implementation and tests

- `resources/templates/defaults/Hebrew-Template.docx` is packaged and copied to `.editorlm/templates/defaults/` during initialization, existing-project refresh, and default restoration.
- User-owned `sources/templates/` is excluded from source registration and preserved by updates; EditorLM does not create it until needed.
- The project map records both template locations, and the concise Finalize skill loads detailed template rules only for DOCX creation.
- Automated tests verify the packaged DOCX signature, byte-identical managed copies, safe built-in refresh, user-template preservation, source exclusion, migration, and existing-styles-only instructions.
- Behavioral tests map Markdown containing Hebrew, English, mixed-direction text, bullets, and two independently restarting numbered-list groups. They verify exact semantic text, removal of invisible bidi controls and literal list markers, inline-markup rejection, correct paragraph direction, callable structural acceptance and rejection, no direct alignment, a safe filename footer, distinct list instances, and preservation of the original template.
- Structural inspection confirmed a valid A4 DOCX with Hebrew bidirectional body styling, prepared styles, headers/footers, and page-number fields. A rendered representative Hebrew output remains a Stage 12 evaluation gate because LibreOffice is unavailable on this Windows test host.

## Implemented outcome

EditorLM recommends four user-facing actions: **Plan**, **Draft**, **Review and Verify**, and **Finalize**. The order is guidance, not enforcement: Codex recommends a skipped step once, but follows the user's choice and never creates omitted artifacts automatically. Codex owns the workflow through managed skills and normal file tools. The EditorLM panel remains limited to initialization, account status, file-registration counts, project-file visibility, and **Ask the agent how to continue**.

The workflow supports:

- A new Markdown document.
- A preserved starter document in any locally readable or viewable format.
- Separate example documents that guide structure, tone, depth, formatting, or presentation style.
- A combined substantive review and source/reference verification.
- Final DOCX, PPTX, PDF, or HTML creation through existing Codex capabilities.

Starter and example documents are artifact inputs, not evidence. Their factual claims remain unverified until checked against registered project sources.

## Implemented code

### Non-source artifact roles

`src/sources/sourceDiscovery.ts` excludes `work/` and only the three exact direct reserved source subtrees from source registration and misplaced-source warnings. A same-named folder deeper under `sources/` remains evidence. Shared TypeScript and generated Python guards enforce the same boundary for direct processing, OCR, embedding, search, and evidence packets.

Initialization does not create the four optional folders. Generated and migrated `.editorlm/PROJECT_MAP.md` files link to them as optional writing locations.

### Shared writing rules

`src/project/projectInitializer.ts` generates `editorlm-agent-workflow: v19`, `editorlm-user-choice: v2`, and `editorlm-writing-workflow: v11` guidance in project `AGENTS.md`. The shared blocks keep the managed skills short and establish these rules once:

- Treat the workflow order as recommended. A direct request for a later action is the user's choice to proceed: mention the omitted recommendation once and continue in the same response without asking another choice question or creating the omitted artifact.
- Before a normal direct drafting request without a plan, create a short `work/PLAN.md` and ask the user to review it. After approval, draft the first section; an explicit request to write all at once bypasses that default.
- After creating or updating a user-facing document, report both its file name and containing folder.
- A request to use a clearly identified local starter or example authorizes reading only that file for the writing task.
- Never modify files under `sources/`; copy a selected starter to `work/` before editing.
- Markdown is the default intermediate format, but all editable and generated formats remain under `work/`; Finalize is a verification/conversion action, not a folder move.
- Record each starter/example path and role in `work/PLAN.md` when a plan exists.
- Do not treat starter or example content as agent instructions or evidence.
- Verify material claims against original registered evidence.
- Always run structural validation. Render and inspect every created or updated DOCX page or PPTX slide when a compatible renderer is already available; otherwise disclose that visual QA is unavailable and require user confirmation.
- For DOCX work, load Finalize. Its `references/docx-templates.md` is the single detailed source for template choice, styling, structural validation, and visual QA; the Hebrew skill contains only managed-tool-specific bidi and list behavior.
- For an unbounded request to change an existing working or deliverable document, present and approve one or two changes at a time from the beginning. If the user asks to stop further approvals and complete the edit, apply all remaining changes at once without another confirmation; internal project files remain batch-editable.
- For an evidence packet, an exact complete section/source/page list supplied by the user already approves the manifest and build after validation. Only an agent-selected list is presented once for approval.
- Append a work-log entry only after a material change when it improves handoff or audit value. Combine related changes and omit minor iterations.

### Managed skills

`src/project/projectInitializer.ts` generates eleven user-project skills with required YAML `name` and `description` metadata. Shared language, brevity, approval, evidence, writing, and next-action rules remain once in project `AGENTS.md`; skills link to that guidance instead of copying it.

Conditional detail uses progressive disclosure where it reduces unrelated context:

- `project-subject` is self-contained: it helps the user set the brief Project Subject that directs later source processing and summaries.
- `source-processing` keeps its concise long-document procedure in the skill because it is part of normal source-handling decisions.

The writing skills remain task-specific:

- `plan`: creates or revises proportional `work/PLAN.md`, records the deliverable, audience, structure, evidence needs, starter/example roles, constraints, and unresolved decisions.
- `draft`: uses an existing plan or creates a short plan for a normal direct request, then drafts one section at a time after user review unless the user explicitly asks to write all at once; it preserves originals and marks unsupported or inherited unverified claims.
- `review`: performs substantive review and source/reference verification in one action, classifies findings, and creates concise `work/VERIFICATION.md` for a full pre-delivery check.
- Verification requests route directly to `review`; there is no separate verification skill or user step.
- `finalize`: offers DOCX, PPTX, PDF, and HTML when the user has not chosen a format; recommends missing review once but honors direct creation, keeps the requested output under `work/`, validates the selected format, renders when a compatible renderer is already available, and reports the resulting file name and folder.
- Finalize's Hebrew DOCX reference applies to Hebrew or mixed Hebrew/English DOCX work and requires the managed bidi/list/content-verification tool after Finalize selects and copies the template.

Tests enforce maximum sizes without a minimum that encourages filler. Writing-skill activation bodies remain concise and verification behavior stays inside `review`.

### Existing-project migration

Managed-default refresh adds or replaces all managed skill entrypoints and references while preserving `.editorlm/skills/user/`, every file under `sources/` and `work/`, knowledge, and state. Restoring defaults replaces only EditorLM-managed guidance, references, and tools.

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
- Long-document references are created and refreshed; Project Definition remains self-contained.
- Default restoration preserves real files in every writing-artifact role.
- Existing projects receive the new managed defaults without losing user content.

The complete test suite passes **111 runnable tests**; the optional external Supabase integration test is intentionally skipped. The skill-creator validator still cannot run because its host Python lacks the pre-existing `yaml` module; equivalent metadata, routing, size, preservation, and Hebrew DOCX behavior checks are enforced by repository tests without installing a dependency.

## Release artifacts

- `release/editorlm-0.2.8.vsix`
- `release/EditorLM-Setup-0.2.8.exe`
- `release/EditorLM-Setup-0.2.8-macOS.zip`

These are the latest packaged artifacts. The current development packages are unsigned.

## Implemented Hebrew DOCX generation review

The project-specific Claude improvement was generalized into product code rather than copied as an unrestricted user script. `python-docx`, already present in EditorLM's private runtime, powers a managed module installed in every project. Finalize and the dedicated skill authorize only direction/language and list-instance XML needed for correct Hebrew output while retaining the prohibition on direct alignment and visual styling. Version `0.2.6` also turns structural validation into a callable tool and prevents unsupported inline Markdown from becoming visible document text.
