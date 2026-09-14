# 2. User Workflow

## Contents

- [Workflow at a glance](#workflow-at-a-glance)
- [1. Install and sign in](#1-install-and-sign-in)
- [2. Create or open a project](#2-create-or-open-a-project)
- [3. Add sources and automatic registration](#3-add-sources-and-automatic-registration)
- [4. Define the Project Subject](#4-define-the-project-subject)
- [5. Approve Source Processing](#5-approve-source-processing)
- [6. Convert, OCR, and review](#6-convert-ocr-and-review)
- [7. Summarize and map the corpus](#7-summarize-and-map-the-corpus)
- [8. Embed completed sources](#8-embed-completed-sources)
- [9. Review evidence gaps](#9-review-evidence-gaps)
- [10. Plan, draft, review, and finalize](#10-plan-draft-review-and-finalize)
- [Optional workflows](#optional-workflows)
- [Approval model](#approval-model)
- [What the user sees](#what-the-user-sees)
- [Workflow implementation map](#workflow-implementation-map)

## Workflow at a glance

```text
Install and sign in
  -> initialize a local folder
  -> add sources
  -> automatic local registration
  -> define the project subject
  -> approve a source scope
  -> convert/OCR and review
  -> create source description and, when required, one combined summary
  -> refresh corpus map
  -> embed completed sources automatically
  -> review evidence gaps
  -> plan (when requested)
  -> draft
  -> review and verify
  -> finalize and visually inspect
```

The order is recommended, not enforced. A direct request for a later action is treated as the user's choice to proceed. The agent notes material omitted prerequisites or evidence limits and continues without creating unrequested artifacts.

## 1. Install and sign in

The user installs EditorLM and accepts two acknowledgements: use of the user's selected agent account, and EditorLM embedding/semantic-query usage. The user then creates or signs in to an EditorLM account by e-mail.

There are two independent identities:

- the Codex/ChatGPT or Claude account, handled entirely by the selected agent extension;
- the EditorLM account, used for managed capabilities, the account website, and embedding allowance.

The desktop sign-in uses a passwordless e-mail flow with PKCE and a routed VS Code callback. Tokens are stored in VS Code SecretStorage, not in the project.

## 2. Create or open a project

The setup page asks for interface language, conversation language, artifact language, agent host selection, optional capabilities, and OCR languages. The user chooses a local folder with the native folder picker.

For a new project, EditorLM creates the standard local shell. For an existing initialized project, updates refresh only managed assets and preserve user work. An explicit structure-simplification command can preview and perform the supported legacy-layout migration; routine startup does not silently move user files.

The initialized project contains visible `sources/`, `work/`, and `user Skills/` folders, plus hidden EditorLM state, native skill envelopes, host routers, and managed tools.

## 3. Add sources and automatic registration

The user copies original files into `sources/` using Windows or VS Code. This is followed by **automatic local registration**, the preliminary step that older workflow summaries sometimes omit.

Registration:

- recognizes supported formats;
- rejects temporary Office files and path ambiguities;
- records source format, size, modification state, hashes when required, and processing status;
- directly publishes canonical text for supported plain-text formats;
- updates counts shown in the EditorLM panel;
- refreshes the generated corpus map;
- makes no model or embedding request.

The direct reserved subtrees `sources/starter/`, `sources/examples/`, `sources/templates/`, and `sources/excluded/` are not evidence and are not registered into the corpus. A same-named folder deeper in another source tree is not reserved.

## 4. Define the Project Subject

The recommended next step is a compact `work/PROJECT_SUBJECT.md`. It records the intended output, main question or thesis, audience or perspective, and how sources should support the work. Its body is one paragraph, 3–5 sentences, no more than 120 words.

The agent drafts it as soon as the direction is clear enough and asks the user to review the file. Approval defines direction only; it does not approve source processing or document writing.

A user may directly request processing of one named registered source without a subject. In that case the agent processes only that source under a general context and does not inspect unrelated sources.

## 5. Approve Source Processing

Source Processing is the AI-assisted stage and therefore has an explicit scope. The agent normally proposes the smallest useful set of registered sources for the Project Subject and waits for approval. A direct request to process one existing named source is already approval for that source only.

The approval covers conversion, required visual review, description, the registered summary policy, corpus update, and automatic embedding for that exact scope. It does not authorize web research, processing unrelated files, creating a draft, or creating a medical impairment summary or argument.

## 6. Convert, OCR, and review

Each source follows one route:

- **Direct text:** Markdown, text, and supported code/text formats can receive canonical text during local registration.
- **Convertible:** HTML, RTF, CSV, XLSX/XLS, selectable-text PDF, DOCX, and PPTX are converted locally by managed tools. The output retains usable source locations such as page, slide, heading, paragraph, row, column, sheet, or cell.
- **Visual:** Images and scanned PDFs are rendered and processed with local Tesseract OCR or selected-page agent vision. Every OCR-queued page is visually reviewed by the agent. The agent submits a complete confirmed, corrected, or unresolved result for every queued item before publication.

Originals are never modified. Canonical text, review queues, corrections, render caches, and location maps are stored under `.editorlm/processed/` and `.editorlm/state/`.

If a page remains unreadable, the source is not marked complete. The Resolve Unclear Sources workflow creates or updates `work/UNREADABLE_PAGES.md` so the user can supply only the missing text, after which processing resumes.

## 7. Summarize and map the corpus

Every completed source receives a concise corpus description. Its registered summary policy then determines whether it also needs a combined summary.

For ordinary sources, one `GENERAL_SUMMARY.md` is created under the source's knowledge directory. Long sources are read in canonical line ranges and the same summary is updated incrementally. The summary uses searchable topic/chapter headings and line references, covers the whole source continuously, includes all contexts known during initial processing, and preserves uncertainty. It does not create permanent section summaries or a separate document map.

Eligible laws or regulations can have a current, source-bound summary waiver. A waived source must still have current canonical text, location mappings, a description, corpus registration, and embedding. It has no active summary.

The generated `CORPUS_MAP.md` is the human-readable navigation layer. The source registry remains the structured state authority. Agents must not edit either one directly; MCP operations validate versioned updates and regenerate the map.

## 8. Embed completed sources

After an approved source becomes complete, embedding is an automatic continuation under the installation consent. The agent does not ask for a separate per-source or time-limited approval.

EditorLM creates deterministic chunks with line/page provenance, quotes only changed chunks, sends chunk text through the embedding gateway, and stores vectors in `.editorlm/index.sqlite`. Unchanged vectors are reused. Semantic search sends a focused query for embedding, ranks candidates locally by cosine similarity, and returns compact source pointers. Material claims still need verification against canonical or original evidence.

## 9. Review evidence gaps

The recommended next action is Evidence Review. It identifies what the approved corpus supports, what conflicts, what is uncertain, what registered but unprocessed sources might contain, and what is genuinely missing.

External research is never automatic. If the gap needs web or third-party material, the agent asks for separate permission. A full review may create `work/EVIDENCE_GAPS.md`; ordinary status checks do not create it automatically.

## 10. Plan, draft, review, and finalize

Catalog 62 (deployed at `7e2c399` on 2026-09-14) checks source readiness at each new writing request, applies existing processing approvals without requesting them again, and checks completion separately during review. An outline suffices when purpose, scope and depth are clear; material ambiguity gets a focused question. Deferred actions, return points and approval status live in WORK_LOG and are resumed only at the agreed point. Real-host behavioral acceptance remains open in document-development plan 15.

### Plan

When requested, the agent creates `work/<document-id>.PLAN.md` for one target document. It records purpose, audience, structure, evidence needs, assumptions, and decisions. A draft request does not create a plan automatically.

### Draft

The agent creates or updates user-facing Markdown under `work/`. It uses the corpus map and summaries for navigation, semantic retrieval where helpful, and canonical/original sources for material claims.

For an open-ended request to revise a whole user-facing document, the default is incremental review: propose one or two concrete changes, wait for approval, apply them, and continue. The user can instruct the agent to finish all remaining changes at once.

### Review and verify

Review and evidence verification are one action. The agent checks the document against registered original evidence, corrects unsupported or misleading material, verifies references and links, and records limitations. A requested full review may create `work/<document-id>.VERIFICATION.md`; technical link checking alone is not claim verification.

### Finalize

The finalization workflow produces DOCX, HTML, PDF, or presentation output under `work/`. It uses a separate delivery Markdown copy when required, removes internal reference syntax from the deliverable, validates structure, and visually inspects affected pages or slides when a compatible renderer is available. Originals, starters, examples, and templates remain unchanged.

## Optional workflows

- **Research:** answer a focused question from processed sources; external research requires approval.
- **Evidence packet:** assemble user-approved original PDF pages into a new verified PDF and mapping file.
- **Medical evidence classification:** maintain `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` for approved medical scope.
- **Impairment summary:** create or update `work/IMPAIRMENT_SUMMARY.md` only on explicit request after current processing, embedding, and classification coverage.
- **Medical committee argument:** create source-grounded advocacy when explicitly requested; it does not implicitly authorize a separate impairment summary.
- **User skills:** apply a relevant local user procedure when it does not conflict with source protection, truthful verification, or external-action approval rules.

## Approval model

| Action | Approval rule |
| --- | --- |
| Local source registration/status | Automatic |
| Read status or open a project/source page | No new approval |
| Process a named source | Direct request approves that source |
| Broader processing | Exact scope must be approved |
| OCR review within approved scope | Included in processing approval |
| Embedding completed approved sources | Standing installation consent |
| Semantic query | Standing installation consent |
| Web search, download, or non-EditorLM provider | Separate explicit approval |
| Plan | Create only when requested |
| Draft/revision | Direct request is approval for that writing |
| Full review/verification record | Create only when requested |
| Evidence packet | Exact approved page list |
| Final format | Direct finalization request |
| Capability download/change | Native confirmation is always required |

## What the user sees

Before setup, the EditorLM view handles acknowledgements, account access, component selection, languages, and folder choice. After initialization it deliberately becomes small: account state/balance, concise source-registration counts, a prominent direction to ask the agent how to continue, and Settings, Account, and Help controls.

The panel does not inspect plans or workflow milestones, choose the next stage, display source paths, or duplicate the agent chat. The user's main working surface remains VS Code plus Codex or Claude Code.

## Workflow implementation map

| File | Workflow responsibility and implementation |
| --- | --- |
| `src/extension.ts` | Activates the setup/resume lifecycle, watchers, account refresh, host bridge, commands, and panel updates. |
| `src/project/projectInitializer.ts` | Creates layout-version-2 folders/settings/templates and invokes managed-asset installation without overwriting user work. |
| `src/project/projectAssets.ts` | Renders host routers and project map, installs managed tool/envelope assets, and applies ownership-aware updates. |
| `src/sources/sourceDiscovery.ts` | Performs preliminary local discovery, reserved-tree exclusion, format classification, and placement warnings. |
| `src/sources/basicProcessing.ts` | Automatically registers sources, directly publishes safe text formats, versions records, and refreshes the corpus map. |
| `src/sources/sourceRegistry.ts` | Owns registration, completion/currentness rules, summary policy, lock/backup behavior, and corpus-map generation. |
| `src/tools/managedToolService.ts` | Runs approved conversion, OCR, rendering, evidence-packet, and finalization operations through fixed private runtimes. |
| `src/sources/sourceText.ts` | Supplies bounded canonical reading/search, versioned locations, and non-destructive direct-text correction. |
| `src/embedding/projectCorpus.ts` | Selects only current complete registered sources for embedding and enforces explicit scope for partial corpora. |
| `src/embedding/embeddingService.ts` | Continues approved processing into quote/embedding, reuses unchanged work, and provides local semantic retrieval. |
| `src/mcp/server.ts` | Exposes the workflow's named operations and schemas to Codex/Claude while enforcing capability visibility and argument bounds. |
| `gateway/skill-service/workflow/WORKFLOW.md` | Supplies the common recommended sequence, approval boundaries, direct-user-choice behavior, and completion gates. |
| `gateway/skill-service/skills/project-subject/SKILL.md` | Implements the immediate compact Project Subject drafting/review path. |
| `gateway/skill-service/skills/source-processing/SKILL.md` | Implements scope approval, route selection, description/summary completion, registry update, and automatic embedding handoff. |
| `gateway/skill-service/skills/evidence-review/SKILL.md` | Implements support/conflict/uncertainty/gap analysis and permission before external research. |
| `gateway/skill-service/skills/plan/SKILL.md` | Creates a plan only on request. |
| `gateway/skill-service/skills/draft/SKILL.md` | Implements source-grounded drafting and bounded/incremental revision behavior. |
| `gateway/skill-service/skills/review/SKILL.md` | Implements combined review and evidence/reference verification. |
| `gateway/skill-service/skills/finalize/SKILL.md` | Implements format-specific delivery, structural validation, and visual-QA requirements. |
| `resources/project-shell/tools/extract-source.py` | Performs local format-aware conversion and canonical/location publication. |
| `resources/project-shell/tools/ocr-source.py` | Performs asynchronous OCR/vision preparation, reviewed-page intake, and atomic canonical publication. |
| `resources/project-shell/tools/finalize-document.py`, `resources/project-shell/tools/finalize-word.py` | Produce HTML/PDF and Word deliverables while validating role, structure, renderer output, and protected originals. |

Chapter 4 describes every managed workflow; Chapters 5 and 6 contain the exhaustive desktop and tool file maps.
