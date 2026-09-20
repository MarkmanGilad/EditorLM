# 2. User Workflow

## Contents

- [Workflow at a glance](#workflow-at-a-glance)
- [1. Install and sign in](#1-install-and-sign-in)
- [2. Create or open a project](#2-create-or-open-a-project)
- [3. Add sources: what happens automatically](#3-add-sources-what-happens-automatically)
- [4. The EditorLM panel](#4-the-editorlm-panel)
- [5. Define the Project Subject](#5-define-the-project-subject)
- [6. Source Processing with the agent](#6-source-processing-with-the-agent)
- [7. Review queue and user completion](#7-review-queue-and-user-completion)
- [8. Summaries and the corpus map](#8-summaries-and-the-corpus-map)
- [9. Embedding approval and scope](#9-embedding-approval-and-scope)
- [10. Evidence review](#10-evidence-review)
- [11. Plan, draft, review and verify, finalize](#11-plan-draft-review-and-verify-finalize)
- [12. Delivery](#12-delivery)
- [Optional workflows](#optional-workflows)
- [Approval model](#approval-model)
- [Supported formats](#supported-formats)
- [Workflow implementation map](#workflow-implementation-map)

## Workflow at a glance

```text
Install and sign in
  -> initialize a local folder
  -> add sources under sources/
       -> automatic registration
       -> automatic local extraction / OCR
       -> canonical text published (usable at once; doubtful pages flagged)
  -> define the Project Subject
  -> approve a completion scope (agent reviews flagged pages, corrects, describes, summarizes)
  -> complete unreadable pages when asked
  -> approve an embedding scope (kept current automatically)
  -> review evidence gaps
  -> plan (when requested)
  -> draft
  -> review and verify
  -> finalize and visually inspect
```

The order is recommended, not enforced. A direct request for a later action is treated as the user's choice to proceed. The agent notes a material omitted prerequisite or evidence limit once and continues without creating unrequested artifacts. Two things run without the agent at all: local registration and extraction of every supported source, and refresh of an embedding scope the user has already selected. Everything that needs judgement or agent tokens waits for a recorded user decision and happens in an agent conversation.

## 1. Install and sign in

The user runs the Windows setup executable. It requires two acknowledgements before anything is installed: that EditorLM's local tools, including embedding and semantic search, may be used for the user's projects, and that embeddings and semantic search consume EditorLM tokens under the user's EditorLM plan. These are accepted once per installation, are stored in `%LOCALAPPDATA%\EditorLM\state\usage-consent.json`, authorize no purchase, and are the standing authorization for every later embedding and semantic-query call. The installer then provisions the private runtimes (Python, Node, Tesseract with English and Hebrew, Pandoc, LibreOffice), the supporting viewer and editor extensions and the EditorLM extension into a dedicated `EditorLM` VS Code profile, and opens that window ([Chapter 8](08_Testing_Build_Installation_and_Operations.md)).

Onboarding continues inside EditorLM. The user enters an e-mail address and chooses **Send sign-in link**; the link opens the account website, which returns the user to the originating window with **Open EditorLM**. Sign-in is passwordless (PKCE with a routed `vscode://editorlm.editorlm/auth-callback` return); tokens are stored in VS Code SecretStorage, never in the project. A verified new account receives 2,000,000 embedding tokens.

There are two independent identities:

- the Codex/ChatGPT or Claude account, handled entirely by the selected agent extension; the user signs in there in the agent's own panel;
- the EditorLM account, used for managed skills, capability packages, the account website and the embedding allowance.

## 2. Create or open a project

The setup page asks for the interface language, chat language and document language (independent choices, English default); the agent host—Codex, Claude Code or both; optional capability packages such as the medical package; and, under *Scans in another language?*, additional OCR language packages beyond the included English and Hebrew. Nothing is downloaded until the user confirms. The user then chooses a local folder with the native VS Code folder dialog, and EditorLM installs the selected capabilities, registers the local MCP server with each selected host and runs an automatic local tool check for it.

For a new folder, EditorLM creates the standard layout. Visible: `sources/`, `work/` and `user Skills/`. Hidden and managed: the host router (`AGENTS.md` for Codex, `CLAUDE.md` and `.mcp.json` for Claude Code), native skill envelopes under `.agents/skills/editorlm-*/` and `.claude/skills/editorlm-*/`, and `.editorlm/` with `PROJECT_MAP.md`, `PROJECT_SETTINGS.md`, `WORK_LOG.md`, managed tools under `tools/`, and state, processed text, knowledge and index folders. `.vscode/settings.json` hides managed paths from Explorer and marks them read-only as an accidental-edit safeguard. An existing `.gitignore` is preserved and gains the `.editorlm/` exclusion; EditorLM never initializes Git or commits ([Chapter 3](03_Technical_Architecture_and_Repository.md#generated-user-project-structure)).

For an existing initialized project, opening it refreshes only managed assets and preserves user work; routine startup never moves user files. The explicit command `editorlm.simplifyProjectStructure` previews and performs the supported legacy-layout migration (research material to `sources/`, deliberately excluded documents to `sources/excluded/`, plans and drafts to `work/`), lists every move and each unclassifiable file, and leaves ambiguous files in place.

After setup a static **Getting Started** guide opens (also available from the panel's Help icon). It explains where each file goes—`sources/`, `sources/excluded/`, `sources/starter/`, `sources/examples/`, `sources/templates/`, `work/`, `user Skills/`—and the recommended six-step sequence. It never inspects project artifacts or decides the current stage; the agent does.

## 3. Add sources: what happens automatically

The user copies original files into `sources/` with Windows or VS Code, at any depth and in any subfolder structure. The direct reserved subtrees `sources/starter/`, `sources/examples/`, `sources/templates/` and `sources/excluded/` are not evidence and are not registered (a same-named folder deeper in another tree is ordinary evidence). `work/` is never scanned. From the moment a supported file is saved, the following runs locally without an agent, without agent tokens and without asking the user.

**Registration.** The watcher batches file events for 750 ms, then registers changed paths in the source registry (schema 2): format, size, modification time and `sourceSha256`. Each source receives a permanent `sourceId` and a content version `v1`, `v2`, …; a saved change at the same path creates a new version of the same identity. Temporary Office files, path ambiguities (two physical names normalizing to one path) and likely misplaced files are reported as counters, not silently merged or moved. Registration never reads source content for processing and makes no model or embedding request.

**Direct text.** Markdown, plain text, code and structured text are their own canonical text and are published in the same registration step. A clean text source finishes extraction with nothing left to review; Markdown with linked images leaves the images as mandatory review items.

**Automatic local extraction and OCR.** Every other registered source that lacks current canonical text is queued for the managed Python tools: `extract-source.py` for HTML, RTF, CSV, XLS/XLSX, DOCX, PPTX and notebooks, `ocr-source.py` for PDFs and images. A PDF keeps its selectable text and OCRs only the pages that need it; OCR languages come from the source's own selection, a prior publication, or the project default (`eng+heb`). At most two heavy operations run at a time per project; a file that is still being written waits and is retried; a missing converter, language pack or dependency, a protected file or an unsupported format leaves the source `failed` with the reason—nothing is installed or downloaded, and external links or attachments are never fetched. Agent requests through `editorlm_extract_source` and `editorlm_start_source_ocr` join the same queue; `queued` means accepted, not started.

**Canonical publication.** Text and location map are committed together as `.editorlm/processed/<slug>--<12hex>/parsed-text.txt` and `location-map.json`, bound to the exact source version, and only if the source bytes have not changed meanwhile. OCR output is published **before** any review and marked unverified. Publication also computes what still needs a human or agent eye: the three OCR reasons (empty output, character noise, more than 20 % of content words below 70 % confidence) and every identified independent image—photograph, illustration, chart—in any format. These are **mandatory review items**; they are counted in the source's completion note and cannot be closed by publication, embedding, a summary or deferral. A decoded text-only scan is not an image obligation, and there is no review of every page.

**Usable unreviewed text.** As soon as current canonical text exists, the source can be read, quoted, summarized, embedded (within a selected scope) and searched, with the pending reviews reported alongside every result. This is the single readiness rule used by every tool. A changed original, a broken fingerprint or an invalid map blocks; a pending review or missing summary does not.

**Four domains per source version.** Every version carries `extraction`, `completion`, `summary` and `embedding`, each `not_required`, `pending`, `processing`, `finished` or `failed` with a short note. After automatic intake a typical scanned PDF shows extraction `finished`, completion `pending` with the count of pages and images to review, summary `pending`, embedding `pending` awaiting a selected scope. The corpus map at `.editorlm/knowledge/corpus/CORPUS_MAP.md` is regenerated after every saved registry change.

**Renames, moves, replacements and deletions.** A file moved or renamed anywhere under `sources/` keeps its identity, version, approvals, summaries and index rows when its bytes match uniquely. A file deleted and recreated within one minute is a content update. A source missing longer than that moves to the deleted list and becomes ineligible for search and opening from the moment it is missing; a later file with the same name but different content is a new identity. When several candidates match, or content changed after a committed deletion, the source is held as an unresolved identity—no inherited permissions, no extraction, no search—until the user decides through the agent. An extra copy of an existing source is a separate identity; the corpus map marks it `Duplicate of:`. Links in working documents identify document, version and location, so a deleted source reports itself as deleted and a superseded version offers the current document instead of silently opening the wrong page.

## 4. The EditorLM panel

Before setup the EditorLM view handles the acknowledgements, sign-in, host and package selection, languages and folder choice. After initialization it deliberately becomes small:

- account state with an expandable embedding-token balance and warnings at exhaustion;
- a prominent **Ask the agent how to continue** direction;
- a **File registration** block with counts: source files, registered, pending registration, registration failures, no built-in converter, conflicting source names, possible files outside `sources`, excluded files;
- footer controls: Settings (components and languages), Account (My Account, Refresh balance, Sign out or change account, and the current project's local agent/embedding token usage), Help (Getting Started).

The panel is not a process manager. It does not show domain states, review queues, approvals or queue positions, does not inspect `PROJECT_SUBJECT.md`, `CORPUS_MAP.md`, plans or drafts, does not choose a stage, list source paths or show named prompts. Those are visible only through the agent (`editorlm_project_status`, `editorlm_get_source_processing_status`) and the generated corpus map. Registration errors surface as a VS Code error message. The user's main working surface remains VS Code plus Codex or Claude Code. The panel's rendering, counters and actions are described in [Chapter 5](05_VS_Code_Extension.md#the-editorlm-panel).

## 5. Define the Project Subject

The recommended next step is a compact `work/PROJECT_SUBJECT.md`. It records the intended output, the main question or thesis, the audience or perspective, and how the sources should support the work. Its body is one paragraph, 3–5 sentences, no more than 120 words, without headings, lists, source summaries or detailed requirements; developed requirements belong in the original sources, the plan or another working artifact, and the subject is never expanded during later steps.

The agent (`editorlm-project-subject`) drafts the file as soon as the direction is clear enough, opens it and asks the user to review it; it does not ask separately whether to create it. Approval defines direction only; it approves neither agent processing nor writing.

A user may skip this step. Direct processing of a named source without a subject records `context: "general"`; the agent notes the omitted direction once and continues.

## 6. Source Processing with the agent

Local extraction has already happened. Source Processing (`editorlm-source-processing`) is the agent's part: reading current canonical text, completing what the automatic step could not, and producing the description and the summary the registered policy requires.

**Scope and approval.** For an unscoped request the agent proposes the smallest useful set of registered sources for the Project Subject and waits. A direct instruction to process one named source is the approval for that source only. The approval is recorded on the source record through `editorlm_update_source_record` (`fields.approval`: domains, whole-source or bounded locations, contexts, whether it is maintained on later versions, and the user's request quote) *before* the work starts, so an interrupted task resumes after a content change without asking again. The approval includes the recurring agent tokens for completion and summary; it does not authorize web research, unrelated files, drafting, or a medical impairment summary.

**What the agent does inside the scope.**

- Reads processing status and canonical text; reuses valid extraction and never restarts extraction or OCR merely to follow a route. If extraction is queued or running it waits on status instead of resubmitting.
- Works the review queue (`editorlm_get_source_review_queue`): for each mandatory page it inspects the original page or its OCR snapshot through `editorlm_get_rendered_source_page` (close-ups and rotation as needed) and submits `confirmed`, `corrected` (full transcription) or `unresolved` through `editorlm_submit_source_page_review`; for each independent image it records a visual transcription or description, or leaves it unresolved. Page decisions are published together by `editorlm_complete_source_review`; visual decisions publish immediately. Handwriting follows the included handwriting-transcription rules. Agent-vision pages need a full transcription or a documented gap; OCR `confirmed` is never accepted for them.
- Publishes corrections and coverage: direct-text errors through `editorlm_correct_source_text` (a derived canonical copy; the original is untouched), unextracted components or alternative-tool results through `editorlm_submit_source_coverage`. Each publication advances the canonical revision, and a summary written afterwards binds to the new revision.
- Registers the source description and, when required, the combined summary (§8), then reports completion. Optional proposals (vector-only drawings, context-specific findings) are offered once and can be declined; declining closes nothing else.

**Maintained sources.** Once a whole-source scope is approved with maintenance, later versions of that source are brought back to the same level: extraction reruns locally, and the completion and summary work is queued for the **next agent conversation**. At the start of relevant work the agent checks `agentMaintenance` in the processing status and continues a `read_approved_scope` task without renewed approval. A bounded (page-limited) approval after a content change is not mapped automatically: the task is `propose_scope_mapping`, the agent proposes precise current locations, obtains approval once and records the replacement. There is no background agent; the local queue never starts a conversation or writes a summary.

**Optional regulations.** With the medical capability, the agent may propose adding the retained impairment regulations as a legal reference source (`sources/regulations/DisabilityStatue.html`). That needs explicit scope approval; the copy is registered, extracted through the HTML route, auto-waived from summarization, described, mapped and embedded, and identified as legal reference, not patient evidence.

## 7. Review queue and user completion

If a page or image stays unreadable after the agent's review, the source is not marked complete, but its readable text remains usable. The **Resolve Unclear Sources** workflow (`editorlm-resolve-unclear-sources`) creates or updates `work/UNREADABLE_PAGES.md` as an editable completion document grouped by source and page, with identity-bound page links and the transcription already read, so the user completes only the gaps or supplies a clearer original. The agent then submits the full page through the review tools. User-supplied text is stored as `user_supplied_unverified`: it does not block embedding, is flagged beside every reference that relies on it, and is never presented as verified. Processing then resumes in the approved scope.

## 8. Summaries and the corpus map

Every completed source receives a concise description recorded in the registry and shown in the corpus map. Its registered summary policy then decides whether it also needs a combined summary.

For ordinary sources, one `GENERAL_SUMMARY.md` is created under `.editorlm/knowledge/documents/<slug>--<12hex>/`: a short opening description, then searchable Markdown headings by chapter, witness or topic in source order, each with the relevant supporting, contrary, qualifying and uncertain findings and `[L120-L245]` line references into the canonical text. Long sources are read in canonical line ranges and the same file is updated incrementally with a progress marker; there is no word cap, no section files and no separate document map. The summary includes every context known during initial processing; a context introduced only later gets a separate `contexts/<id>.md` with user approval, and earlier summaries are preserved. A summary may be written while a mandatory review is still open; it states the gap and qualifies dependent conclusions, and it does not close the review. Summary completion is validated by the tool (current text, description, context, in-bounds references, no progress marker); truth and coverage are the agent's responsibility.

Laws and regulations receive a summary waiver by default (agent-classified from the first canonical lines, bound to the exact source bytes); a managed regulations copy is waived by digest; the user may waive or revoke for any source, and a user decision follows the source identity across versions. A waived source still has current canonical text, locations, a description, corpus registration and embedding—only the summary obligation is removed.

The generated `CORPUS_MAP.md` is the human-readable navigation layer: every registered source, processed or not, with its description, state, summary policy, `Duplicate of:` line when applicable, unresolved-page counts and links to original, canonical text, location map and summaries. The registry is the structured authority. Neither is edited by hand or by the agent; `editorlm_update_source_record` validates versioned updates and regenerates the map, and `editorlm_update_corpus_map` re-renders it after a failed refresh.

## 9. Embedding approval and scope

Nothing is embedded merely because a file was added or a source finished. Embedding needs a **user-selected scope**. The agent (`editorlm-embedding`) proposes exact source paths—or page/location ranges within a source—with usable canonical text; the user selects; the selection is recorded as a continuing approval before the first execution. Installation consent authorizes the service calls, not the selection of every source. Current canonical text is eligible before review or summary completion, including unreviewed OCR; embedding never makes a source complete or closes a review.

Once a scope is selected, local **embedding maintenance** owns it: it quotes the changed input internally, sends only chunk text through the embedding gateway, stores 3,072-dimensional vectors in `.editorlm/index.sqlite`, reuses vectors for unchanged text, and refreshes automatically whenever an approved source publishes a new canonical revision—without a new proposal or approval. When the token balance is exhausted the domain waits with the note "Waiting for budget." and resumes when credit returns; it never buys budget or asks again. A scope explicitly limited to one execution is run manually through `editorlm_quote_embedding` and `editorlm_embed_sources`. A bounded scope after a content change waits for the agent's remapping proposal (§6).

Semantic search (`semantic_search_sources`) sends one focused query for embedding, ranks candidates locally and returns compact pointers with version, exact location and review state. It reports partial coverage explicitly (`partialSources`: approved locations only, or missing current chunks) and excluded sources with reasons. Results are navigation, never proof; material claims are verified against canonical text or the original page.

## 10. Evidence review

The recommended action before planning or substantive writing is Evidence Review (`editorlm-evidence-review`). It identifies what the corpus supports with linked passages, what conflicts, what is uncertain, and what is genuinely missing. Before calling evidence missing, the agent checks the registration metadata of unprocessed sources—a registered but unprocessed source is unexamined information, not proof of a gap—and offers processing of an exact source. A blocking gap gets one recommended action: add a source, approve processing, supply text, or approve focused research.

External research is never automatic; web or third-party material needs separate permission. `work/EVIDENCE_GAPS.md` is created only when its creation is requested; otherwise the review is answered in chat.

## 11. Plan, draft, review and verify, finalize

**Draft readiness.** At every new writing or revision request the agent checks the processing status of the sources the request relies on and gives **one concise notice** of pending mandatory reviews in those sources, distinguishing missing required summaries and missing or stale canonical text from text that is valid but unreviewed. It then continues from valid canonical text with qualifications where uncertainty affects a claim. The notice does not block writing, does not require approval for partial material, is not repeated per section within the same request, and is refreshed at the next request. Required processing inside an already-approved scope is completed first; processing outside it is proposed once and awaited; writing approval survives resumption of the same task, and a later stop or change instruction wins. An outline suffices when the section's purpose, scope and depth are clear; deferred actions and their return points are recorded in `.editorlm/WORK_LOG.md`.

**Plan.** When planning is requested, the agent (`editorlm-plan`) creates `work/<document-id>.PLAN.md` for one target document: purpose, audience, structure, per-section evidence needs, assumptions and decisions. A draft request does not create a plan, and approval of a plan's structure is not a writing instruction; "approve and continue to writing" is.

**Draft.** The agent (`editorlm-draft`) creates or updates a named Markdown file under `work/`, reading passages only through the canonical text and page tools, and grounds every material claim with a precise reference (`[sources/<path>#L120-L245]`, with a readable label and hidden exact reference where a document is meant for delivery). It drafts one section, or proposes one or two broad revisions, and asks for review before continuing—unless the user asked for all-at-once work. Examples and starters guide structure and tone only; a starter is copied to `work/` before editing. Markdown is the editable intermediate format; DOCX or PPTX is produced only on explicit request through Finalize. After creating or updating a user-facing file the agent opens it and reports its path.

**Review and verify.** Review and evidence verification are one action (`editorlm-review`). The agent checks the document against the original registered evidence, corrects unsupported or misleading material, checks references technically with `editorlm_check_references` (valid, broken, not evidence, stale version, unverifiable, not checked), and records limitations. Technical link checking alone is not claim verification. `work/<document-id>.VERIFICATION.md` is created only for a requested full review. For broad revisions the agent applies one or two approved changes at a time unless asked to complete all.

**Finalize.** The agent (`editorlm-finalize`) offers DOCX, PPTX, PDF or HTML, creates `work/<document-id>.delivery.md` with readable source labels and no internal reference syntax, and produces the deliverable under `work/` (§12). Originals, starters, examples and templates remain unchanged; finalization is a conversion and verification action, not a folder move.

## 12. Delivery

| Output | Tool | What it does |
| --- | --- | --- |
| Word (`.docx`) | `editorlm_finalize_word` → `finalize-word.py`, `docx_creation.py`, `docx_validation.py` | Converts the delivery copy through installed Word (Hebrew template by default for Hebrew content) or the Pandoc fallback with the selected template; validates structure, template, references and text direction before publication; renders review page images; `render_only` validates and renders an existing DOCX from any generator. |
| HTML and PDF | `editorlm_finalize_document` → `finalize-document.py`, `document_validation.py` | Creates HTML with the RTL-aware template and PDF through headless LibreOffice; `validate` checks an existing file (anchors, page structure, local destinations) without output; PDF review images for visual inspection. |
| Presentation (`.pptx`) | The agent host's own presentation capability, then structural validation | Created only on explicit request; originals preserved. |
| Evidence packet (`.pdf`) | `editorlm_build_evidence_pdf` → `build-evidence-pdf.py`, `evidence_pdf.py` | Assembles approved original PDF pages with a generated contents page and section covers, clickable links and bookmarks, verifies the written file, and stores a manifest under `.editorlm/knowledge/evidence/`. |
| Cross-document links | `local_document_links.py` (all three validators) | Checks links between `work/` deliverables: file existence, unique HTML anchors, DOCX bookmarks, explicit PDF page bounds. |

Both finalization tools accept only `work/<document-id>.delivery.md` and reject leftover active references, version metadata or work anchors. Every affected page or slide is rendered and inspected when a compatible renderer is available; when it is not, the agent says so and asks the user for visual confirmation before claiming full verification. The actual content-verification status is always reported truthfully, and the agent asks for review of the result after delivery.

## Optional workflows

- **Medical organization by impairment** (medical capability, `editorlm-medical-evidence-classification`). Used only when the task requires organization by impairment, never merely because a source is medical. Within an approved medical processing scope the agent maintains the visible evidence index `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`: one section per impairment with a stable anchor, a candidate schedule provision found through `search_impairment_schedule` (the request carries only the query, never patient text), and a dated chronological entry for every visit, test or event with exact source references; the approved scope and per-source coverage are recorded at the top of the file. `work/IMPAIRMENT_SUMMARY.md` is written only on an explicit request that includes it, one impairment at a time, after full classification coverage. `editorlm-medical-committee-argument` prepares the advocacy document; an argument request never authorizes a separate summary. Without the capability the agent asks the user to enable it; it never guesses provisions or substitutes web research.
- **Evidence packets** (`editorlm-evidence-packet`). A general delivery action: the user's exact, complete page list is the approval (otherwise the agent shows a reasoned list and waits); the agent writes one selection file under `.editorlm/tmp/` and builds the packet (§12). Cover and index text needs no prior approval; the user reviews the result. An unreviewed packet is never presented as fully verified.
- **Research** (`editorlm-research`). Answers a focused question from processed sources, ending as a chat answer or a findings document under `work/` on request; external research only with approval.
- **GitHub projects** (`editorlm-github-projects`). Inspects public repositories and, after approval and using the host's network permission, saves approved complete files under `sources/retrieved/github.com/<owner>-<repo>/` with commit-pinned provenance recorded through `fields.acquisition`. Public Colab notebooks are saved under `sources/retrieved/colab/` the same way.
- **Handwriting** (`editorlm-handwriting-transcription`, included in Source Processing, Review and Resolve Unclear Sources). Faithful transcription from the original page or OCR snapshot at a useful level of detail, with inline uncertainty markers (`[word?]`, `[UNREAD: …]`, `[MISSING FROM SCAN: …]`), no translation and no invented confidence.
- **Notebooks.** Jupyter and Colab `.ipynb` files are extracted automatically without executing cells; text outputs and stored images receive cell locations; truncated outputs are explicit gaps that the agent can widen through `editorlm_extract_source` with larger output limits.
- **User skills.** A relevant procedure under `user Skills/<skill-name>/SKILL.md` takes precedence over an overlapping default when it does not conflict with source protection, truthful verification or the external-action rules. User skills are preserved across updates and can be copied to another project.

## Approval model

| Action | Rule |
| --- | --- |
| Registration, identity reconciliation (unique match, rename, restore), version allocation | Automatic |
| Local extraction and OCR, including re-extraction after an OCR-language change | Automatic; no conversation approval |
| Canonical publication before review; mandatory-review detection; corpus-map refresh | Automatic |
| Reading status, canonical text, a rendered page, or opening a project or source page | No approval; reads never write |
| First completion scope for a source, or any completion outside a recorded scope | User decision (a direct request naming the source is the approval) |
| Re-running an approved maintained completion or summary scope on a new version | Automatic continuation in the next agent conversation |
| Mapping a bounded scope after a content change | User approval of the agent's precise proposal |
| First summary; an additional later-context summary | User decision |
| Summary waiver or its revocation | User decision (laws and regulations are waived by default) |
| Embedding scope selection (whole source or locations) and whether it is maintained | User decision |
| Embedding refresh of a selected scope, including waiting for budget | Automatic |
| Semantic query | Standing installation consent |
| Identity decision for an ambiguous or changed-after-deletion source | User decision |
| Declining an optional review proposal | User decision, recorded |
| Installing an OCR language or changing capability packages | Native confirmation always required |
| Requesting more embedding tokens | User, through My Account; granted manually |
| Web search, download, non-EditorLM provider, package installation, environment change | Separate explicit approval every time |
| Plan; evidence-gap document; verification record | Created only when requested |
| Draft or revision | Direct request is the approval for that writing |
| Impairment summary | Explicit request that includes it |
| Evidence packet | Exact approved page list |
| Final format | Direct finalization request |

## Supported formats

| Format | Route | Locations captured | Mandatory review items |
| --- | --- | --- | --- |
| Markdown, plain text, code, structured text | Direct text at registration | Line, heading, paragraph | Linked images in Markdown |
| CSV | `extract-source.py` | Row, column | — |
| XLSX, XLS | `xlsx_source.py` | Workbook, sheet, row, column, cell | Charts, images and objects by occurrence |
| HTML | `html_source.py` (static; no scripts, no resource loading) | Block, anchor | Images and objects by occurrence |
| RTF | `extract-source.py` | Paragraph, footnote, header/footer, byte range | Pictures by occurrence |
| PDF | `pdf_source.py` + `ocr-source.py` | Physical page, line | Pages with an OCR reason; independent raster images |
| DOCX | `docx_source.py` (with OOXML inventory of headers, footers, notes, charts, SmartArt) | Paragraph, table, row | Images and objects by occurrence |
| PPTX | `pptx_source.py` | Slide, shape, table row, notes | Visuals by occurrence |
| Jupyter / Colab notebooks | `notebook_source.py` (cells never executed) | Cell, output | Stored images |
| Images (PNG, JPEG, BMP, TIFF, WebP) | `ocr-source.py` (OCR or agent vision) | Page/frame | The whole image when OCR reasons apply or it is an independent picture |

Reading aids for review: `editorlm_get_rendered_source_page` renders a page, region or DOCX/XLSX/PPTX derivative image with rotation and up to six close-ups, or a numbered contact sheet of up to ten pages for navigation; `editorlm_open_source_page` opens the exact original PDF page in the viewer. Formats without a built-in converter are counted in the panel and left unprocessed. See [Chapter 6](06_MCP_and_Local_Tools.md#mcp-tool-catalog) for every tool and its parameters.

## Workflow implementation map

| Step | Skills and guidance | Tools | Code and files |
| --- | --- | --- | --- |
| Install and sign in | — | — | `installer/EditorLM.iss`, `installer/Install-EditorLM.ps1`, `src/core/usageConsent.ts`, `src/ui/welcome.ts`, `src/ui/signInForm.ts`, `src/gateway/accountService.ts`, `src/gateway/signInState.ts`, `src/gateway/desktopCallback.ts` |
| Create or open a project | Getting Started guide | `editorlm.initializeProject`, `editorlm.simplifyProjectStructure`, `editorlm.gettingStarted` | `src/ui/capabilitySetup.ts`, `src/project/projectInitializer.ts`, `src/project/projectAssets.ts`, `src/core/projectLayout.ts`, `src/capabilities/manager.ts`, `resources/project-shell/PROJECT_MAP.md`, `resources/project-shell/AGENTS.md`, `src/ui/gettingStarted.ts` |
| Registration and identity | `WORKFLOW.md` §Default stages (Add Sources) | — | `src/sources/sourceDiscovery.ts`, `src/sources/sourceReconciliation.ts`, `src/sources/basicProcessing.ts`, `src/sources/sourceIdentity.ts`, `src/sources/sourceRegistry.ts`, `src/shared/sourceState.ts`, `resources/project-shell/tools/source_state.py`, `registry_state.py` |
| Automatic extraction and OCR | `TOOL_GUIDE.md` (queue and version contract) | `editorlm_extract_source`, `editorlm_start_source_ocr`, `editorlm_get_source_processing_status` | `src/sources/automaticSourceExtraction.ts`, `src/sources/sourceProcessingQueue.ts`, `src/sources/sourceOperationRegistry.ts`, `src/sources/sourceStatePublication.ts`, `src/sources/canonicalTextReadiness.ts`, `src/tools/managedToolService.ts`, `resources/project-shell/tools/extract-source.py`, `ocr-source.py`, `pdf_source.py`, `docx_source.py`, `xlsx_source.py`, `pptx_source.py`, `html_source.py`, `notebook_source.py`, `source_coverage.py` |
| Panel | — | `editorlm.myAccount`, `editorlm.signOut`, `editorlm.manageCapabilities` | `src/ui/panel.ts`, `src/ui/accountPage.ts`, `src/ui/accountUsage.ts`, `src/usage/usageService.ts` |
| Project Subject | `editorlm-project-subject` | `editorlm_open_project_file` | `gateway/skill-service/skills/project-subject/SKILL.md`, `work/PROJECT_SUBJECT.md` |
| Source Processing (agent) | `editorlm-source-processing` with references `convertible-sources.md`, `visual-sources.md`, `docx-sources.md`, `xlsx-sources.md`, `pptx-sources.md`, `notebook-sources.md`, `corpus-map.md`; `editorlm-handwriting-transcription` | `editorlm_update_source_record` (approvals, description, completion), `editorlm_read_source_text`, `editorlm_get_source_review_queue`, `editorlm_get_rendered_source_page`, `editorlm_open_source_page`, `editorlm_submit_source_page_review`, `editorlm_complete_source_review`, `editorlm_submit_source_coverage`, `editorlm_correct_source_text`, `editorlm_add_ocr_language` | `gateway/skill-service/skills/source-processing/`, `src/sources/visualReview.ts`, `src/sources/pdfReview.ts`, `src/sources/linkedImageReview.ts`, `src/sources/retainedVisualEvidence.ts`, `src/sources/sourceText.ts`, `src/tools/renderedSourcePage.ts`, `resources/project-shell/tools/render-source-page.py`, `office_renderer.py` |
| Review queue and user completion | `editorlm-resolve-unclear-sources` | `editorlm_get_source_review_queue` (`status: unresolved`), `editorlm_submit_source_page_review`, `editorlm_complete_source_review` | `gateway/skill-service/skills/resolve-unclear-sources/SKILL.md`, `work/UNREADABLE_PAGES.md` |
| Summaries and corpus map | `editorlm-corpus`, `source-processing/references/corpus-map.md` (summary policy, resume a summary) | `editorlm_update_source_record` (`summaryComplete`, `contextSummary`, `summaryRequirement`), `editorlm_update_corpus_map` | `src/sources/summaryPolicy.ts`, `src/sources/sourceRegistry.ts` (corpus rendering), `.editorlm/knowledge/documents/<id>/GENERAL_SUMMARY.md`, `.editorlm/knowledge/corpus/CORPUS_MAP.md` |
| Embedding and search | `editorlm-embedding`, `WORKFLOW.md` §Valid portions of sources | `editorlm_project_status`, `editorlm_quote_embedding`, `editorlm_embed_sources`, `editorlm_embedding_status`, `semantic_search_sources` | `src/embedding/sourceEmbeddingMaintenance.ts`, `src/embedding/embeddingService.ts`, `src/embedding/scopedChunks.ts`, `src/embedding/projectCorpus.ts`, `src/embedding/indexStore.ts`, `src/embedding/models.ts`, `gateway/supabase/functions/embedding-gateway/` |
| Evidence review | `editorlm-evidence-review` (+ `references/legal-and-disability.md`) | `editorlm_read_source_text`, `semantic_search_sources` | `gateway/skill-service/skills/evidence-review/`, `work/EVIDENCE_GAPS.md` |
| Plan | `editorlm-plan` | `editorlm_open_project_file` | `gateway/skill-service/skills/plan/SKILL.md`, `work/<document-id>.PLAN.md` |
| Draft | `editorlm-draft`, `draft/references/source-references.md`, `finalize/references/hebrew-html.md` | `editorlm_get_source_processing_status`, `editorlm_read_source_text`, `editorlm_check_references`, `editorlm_open_project_file` | `gateway/skill-service/skills/draft/`, `src/shared/markdownReferences.ts` |
| Review and verify | `editorlm-review` | `editorlm_check_references`, `editorlm_read_source_text`, `editorlm_get_rendered_source_page` | `gateway/skill-service/skills/review/SKILL.md`, `src/sources/referenceChecker.ts`, `src/sources/pdfEvidenceLink.ts`, `work/<document-id>.VERIFICATION.md` |
| Finalize and delivery | `editorlm-finalize` with `docx-templates.md`, `hebrew-docx.md`, `hebrew-html.md` | `editorlm_finalize_word`, `editorlm_finalize_document`, `editorlm_build_evidence_pdf` | `resources/project-shell/tools/finalize-word.py`, `docx_creation.py`, `docx_validation.py`, `finalize-document.py`, `document_validation.py`, `local_document_links.py`, `build-evidence-pdf.py`, `evidence_pdf.py`, `src/tools/evidenceSelection.ts` |
| Medical organization | `editorlm-medical-evidence-classification` (+ `references/impairment-schedule.md`), `editorlm-medical-committee-argument` | `search_impairment_schedule`, `editorlm_check_references` | `gateway/skill-service/skills/medical-*/`, `.editorlm/law/impairment-schedule/`, `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`, `work/IMPAIRMENT_SUMMARY.md` |
| Research; GitHub | `editorlm-research`, `editorlm-github-projects` | `semantic_search_sources`, `editorlm_update_source_record` (`fields.acquisition`) | `gateway/skill-service/skills/research/`, `gateway/skill-service/skills/github-projects/`, `sources/retrieved/` |
| Session guidance | `WORKFLOW.md`, Tool Policy and Topic Index | `get_project_workflow`, `get_project_tool_guide` (optional `topic`), `get_skill` | `gateway/skill-service/workflow/WORKFLOW.md`, `gateway/skill-service/tool-guide/`, `gateway/skill-service/manifest.json`, `resources/project-shell/skills/stubs/` |

[Chapter 4](04_Managed_Skills_and_Agent_Hosts.md) describes every managed skill; [Chapter 5](05_VS_Code_Extension.md) and [Chapter 6](06_MCP_and_Local_Tools.md) contain the exhaustive desktop and tool file maps.
