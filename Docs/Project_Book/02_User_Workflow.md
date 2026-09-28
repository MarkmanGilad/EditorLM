# 2. User Workflow

## Contents

- [Workflow at a glance](#workflow-at-a-glance)
- [1. Install and sign in](#1-install-and-sign-in)
- [2. Create or open a project](#2-create-or-open-a-project)
- [3. The EditorLM panel and working with the agent](#3-the-editorlm-panel-and-working-with-the-agent)
- [4. Define the Project Subject](#4-define-the-project-subject)
- [5. Add sources: what happens automatically](#5-add-sources-what-happens-automatically)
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
  -> get to know the panel and start working with the agent
  -> define the Project Subject
  -> add sources under sources/
       -> automatic registration
       -> automatic local extraction / OCR
       -> canonical text published (usable at once; doubtful pages flagged)
  -> approve a completion scope (agent reviews flagged pages, corrects, describes)
  -> complete unreadable pages when asked
  -> approve an embedding scope (kept current automatically)
  -> choose output: document; internal summaries; medical file if installed
  -> review evidence gaps
  -> plan (optional; only with explicit planning approval)
  -> draft
  -> review and verify
  -> finalize and visually inspect
```

The order is recommended. Defining the subject and adding sources are separate actions: when the direction is clear, define it first; when documents help establish the direction, add them first and then define the subject with the agent. Always briefly offer planning before drafting unless already offered or decided for the document. Create or revise a plan only after an explicit request or approval of planning. Without approval, or when the user declines or requests immediate writing, continue the requested document without a plan or substitute outline. Permission to create a plan is separate from approval of its contents. This also applies to medical arguments. A direct request for a later action is treated as the user's choice to proceed. The agent notes a material omitted prerequisite or evidence limit once and continues without creating unrequested artifacts. Two things run without the agent at all: local registration and extraction of every supported source, and refresh of an embedding scope the user has already selected. Everything that needs judgement or agent tokens waits for a recorded user decision and happens in an agent conversation.

## 1. Install and sign in

The user runs the Windows setup executable. It requires two acknowledgements before anything is installed: that EditorLM's local tools, including embedding and semantic search, may be used for the user's projects, and that embeddings and semantic search consume EditorLM tokens under the user's EditorLM plan. These are accepted once per installation, are stored in `%LOCALAPPDATA%\EditorLM\state\usage-consent.json`, authorize no purchase, and are the standing authorization for every later embedding and semantic-query call. The installer then provisions the private runtimes (Python, Node, Tesseract with English and Hebrew, Pandoc, LibreOffice), the supporting viewer and editor extensions and the EditorLM extension into a dedicated `EditorLM` VS Code profile, and opens that window ([Chapter 8](08_Testing_Build_Installation_and_Operations.md)).

Onboarding continues inside EditorLM. The user enters an e-mail address and chooses **Send sign-in link**; the link opens the account website, which returns the user to the originating window with **Open EditorLM**. Sign-in is passwordless (PKCE with a routed `vscode://editorlm.editorlm/auth-callback` return); tokens are stored in VS Code SecretStorage, never in the project. A verified new account receives 2,000,000 embedding tokens.

There are two independent identities:

- the Codex/ChatGPT or Claude account, handled entirely by the selected agent extension; the user signs in there in the agent's own panel;
- the EditorLM account, used for managed skills, capability packages, the account website and the embedding allowance.

## 2. Create or open a project

The setup page asks for the interface language, chat language and document language (independent choices, English default); the agent host—Codex, Claude Code or both; optional capability packages such as the medical package; and, under *Scans in another language?*, additional OCR language packages beyond the included English and Hebrew. Nothing is downloaded until the user confirms. The user then chooses a local folder with the native VS Code folder dialog, and EditorLM installs the selected capabilities, registers the local MCP server with each selected host and runs an automatic local tool check for it.

For a new folder, EditorLM creates the standard layout. Visible: `sources/`, `work/` and `user Skills/`. Hidden from Explorer: the Codex project defaults under `.codex/`; the host router (`AGENTS.md` for Codex, `CLAUDE.md` and `.mcp.json` for Claude Code); native skill envelopes under `.agents/skills/editorlm-*/` and `.claude/skills/editorlm-*/`; and `.editorlm/` with `PROJECT_MAP.md`, `PROJECT_SETTINGS.md`, `WORK_LOG.md`, managed tools under `tools/`, and state, processed text, knowledge and index folders. `.vscode/settings.json` hides these paths and marks managed files read-only as an accidental-edit safeguard. An existing `.gitignore` is preserved and gains the `.editorlm/` exclusion; EditorLM never initializes Git or commits ([Chapter 3](03_Technical_Architecture_and_Repository.md#generated-user-project-structure)).

For an existing initialized project, opening it refreshes only managed assets and preserves user work; routine startup never moves user files. The explicit command `editorlm.simplifyProjectStructure` previews and performs the supported legacy-layout migration (research material to `sources/`, deliberately excluded documents to `sources/excluded/`, plans and drafts to `work/`), lists every move and each unclassifiable file, and leaves ambiguous files in place.

After setup a static **Getting Started** guide opens (also available from the panel's Help icon). It explains where each file goes—`sources/`, `sources/excluded/`, `sources/starter/`, `sources/examples/`, `sources/templates/`, `work/`, `user Skills/`—and the recommended six-step sequence. It never inspects project artifacts or decides the current stage; the agent does.

## 3. The EditorLM panel and working with the agent

This introduction completes project setup; it is not a recurring stage of document work. Continue the substantive work in conversation with Codex or Claude Code.

Before setup the EditorLM view handles the acknowledgements, sign-in, host and package selection, languages and folder choice. After initialization it deliberately becomes small:

- account state with an expandable embedding-token balance and warnings at exhaustion;
- a prominent **Ask the agent how to continue** direction;
- a **File registration** block with counts: source files, registered, pending registration, registration failures, no built-in converter, conflicting source names, possible files outside `sources`, excluded files;
- footer controls: Settings (components and languages), Account (My Account, Refresh balance, Sign out or change account, and the current project's local agent/embedding token usage), Help (Getting Started).

The panel is not a process manager. It does not show domain states, review queues, approvals or queue positions, does not inspect `PROJECT_SUBJECT.md`, `CORPUS_MAP.md`, plans or drafts, does not choose a stage, list source paths or show named prompts. Those are visible only through the agent (`editorlm_project_status`, `editorlm_get_source_processing_status`) and the generated corpus map. Registration errors surface as a VS Code error message. The user's main working surface remains VS Code plus Codex or Claude Code. The panel's rendering, counters and actions are described in [Chapter 5](05_VS_Code_Extension.md#the-editorlm-panel).

## 4. Define the Project Subject

Document filenames under `work/` follow the **artifact language**, independently of the conversation language. `.editorlm/PROJECT_SETTINGS.md` lists the exact paths and per-document patterns; the Project Map uses those same paths. With Hebrew artifact language, use descriptive Hebrew document names and the mappings below. Format extensions remain unchanged; drafts and exports share a document name. English role filenames elsewhere in this book are the English-language examples, not mandatory names for Hebrew projects.

| Role | Hebrew filename or pattern under `work/` |
| --- | --- |
| Project Subject | `נושא הפרויקט.md` |
| Medical evidence / integrated summary | `ראיות רפואיות.md` / `סיכום רפואי.md` |
| Evidence gaps / unclear pages | `פערי ראיות.md` / `עמודים להשלמה.md` |
| Plan / verification | `<document-id>.תוכנית.md` / `<document-id>.אימות.md` |
| Packet contents / delivery intermediate | `<packet-id>.תוכן עניינים.md` / `<document-id>.להפקה.md` |

The agent substitutes a descriptive Hebrew document or packet name for the placeholder, for example `טיעון לוועדה.תוכנית.md`, `טיעון לוועדה.md` and `טיעון לוועדה.docx`. Configuring a path does not create the document or approve its work. This contract adds no migration or automatic file renaming.


The recommended next step is a compact `work/PROJECT_SUBJECT.md`. It records the intended output, the main question or thesis, the audience or perspective, and how the sources should support the work. Its body is one paragraph, 3–5 sentences, no more than 120 words, without headings, lists, source summaries or detailed requirements; developed requirements belong in the original sources, the plan or another working artifact, and the subject is never expanded during later steps.

The agent (`editorlm-project-subject`) drafts the file as soon as the direction is clear enough, opens it and asks the user to review it; it does not ask separately whether to create it. Approval defines direction only; it approves neither agent processing nor writing.

A user may skip this step. Direct processing of a named source without a subject records `context: "general"`; the agent notes the omitted direction once and continues.

## 5. Add sources: what happens automatically

The user copies original files into `sources/` with Windows or VS Code, at any depth and in any subfolder structure. The direct reserved subtrees `sources/starter/`, `sources/examples/`, `sources/templates/` and `sources/excluded/` are not evidence and are not registered (a same-named folder deeper in another tree is ordinary evidence). `work/` is never scanned. From the moment a supported file is saved, the following runs locally without an agent, without agent tokens and without asking the user.

**Registration.** The watcher batches file events for 750 ms, then registers changed paths in the source registry (schema 2): format, size, modification time and `sourceSha256`. Each source receives a permanent `sourceId` and a content version `v1`, `v2`, …; a saved change at the same path creates a new version of the same identity. Temporary Office files, path ambiguities (two physical names normalizing to one path) and likely misplaced files are reported as counters, not silently merged or moved. Registration never reads source content for processing and makes no model or embedding request.

**Direct text.** Markdown, plain text, code and structured text are their own canonical text and are published in the same registration step. A clean text source finishes extraction with nothing left to review; Markdown with linked images leaves the images as mandatory review items.

**Automatic local extraction and OCR.** Every other registered source that lacks current canonical text is queued for the managed Python tools: `extract-source.py` for HTML, RTF, CSV, XLS/XLSX, DOCX, PPTX and notebooks, `ocr-source.py` for PDFs and images. A PDF keeps its selectable text and OCRs only the pages that need it; OCR languages come from the source's own selection, a prior publication, or the project default (`eng+heb`). At most two heavy operations run at a time per project; a file that is still being written waits and is retried; a missing converter, language pack or dependency, a protected file or an unsupported format leaves the source `failed` with the reason—nothing is installed or downloaded, and external links or attachments are never fetched. Agent requests through `editorlm_extract_source` and `editorlm_start_source_ocr` join the same queue; `queued` means accepted, not started.

**Canonical publication.** Text and location map are committed together as `.editorlm/processed/<slug>--<12hex>/parsed-text.txt` and `location-map.json`, bound to the exact source version, and only if the source bytes have not changed meanwhile. OCR output is published **before** any review and marked unverified. Publication also computes what still needs a human or agent eye: the three OCR reasons (empty output, character noise, more than 20 % of content words below 70 % confidence) and every identified independent image—photograph, illustration, chart—in any format. These are **mandatory review items**; they are counted in the source's completion note and cannot be closed by publication, embedding, a summary or deferral. A decoded text-only scan is not an image obligation, and there is no review of every page.

**Usable unreviewed text.** As soon as current canonical text exists, the source can be read, quoted, summarized, embedded (within a selected scope) and searched, with the pending reviews reported alongside every result. This is the single readiness rule used by every tool. A changed original, a broken fingerprint or an invalid map blocks; a pending review or missing summary does not.

**Four domains per source version.** Every version carries `extraction`, `completion`, `summary` and `embedding`, each `not_required`, `pending`, `processing`, `finished` or `failed` with a short note. After automatic intake a typical scanned PDF shows extraction `finished`, completion `pending` with the count of pages and images to review, summary `not_required` until selected, embedding `pending` awaiting a selected scope. The corpus map at `.editorlm/knowledge/corpus/CORPUS_MAP.md` is regenerated after every saved registry change.

**Renames, moves, replacements and deletions.** A file moved or renamed anywhere under `sources/` keeps its identity, version, approvals, summaries and index rows when its bytes match uniquely. A file deleted and recreated within one minute is a content update. A source missing longer than that moves to the deleted list and becomes ineligible for search and opening from the moment it is missing; a later file with the same name but different content is a new identity. When several candidates match, or content changed after a committed deletion, the source is held as an unresolved identity—no inherited permissions, no extraction, no search—until the user decides through the agent. An extra copy of an existing source is a separate identity; the corpus map marks it `Duplicate of:`. Links in working documents identify document, version and location, so a deleted source reports itself as deleted and a superseded version offers the current document instead of silently opening the wrong page.

## 6. Source Processing with the agent

Local extraction has already happened. Source Processing (`editorlm-source-processing`) is the agent's part: reading current canonical text, completing what the automatic step could not, then handing the approved scope to `editorlm-source-summary` for the description and any required summary.

**Scope and approval.** For an unscoped request the agent proposes the smallest useful set of registered sources for the Project Subject and waits. A direct instruction to process one named source is the approval for that source only. The approval is recorded on the source record through `editorlm_update_source_record` (`fields.approval`: domains, whole-source or bounded locations, contexts, whether it is maintained on later versions, and the user's request quote) *before* the work starts, so an interrupted task resumes after a content change without asking again. A maintained approval includes recurring agent tokens only for the selected domains; it does not authorize web research, unrelated files or drafting. An approved medical task includes its selected classification; an integrated medical summary follows its own selection; an argument requires its own request.

**What the agent does inside the scope.**

- Reads processing status and canonical text; reuses valid extraction and never restarts extraction or OCR merely to follow a route. If extraction is queued or running it waits on status instead of resubmitting.
- Works the review queue (`editorlm_get_source_review_queue`): for each mandatory page it inspects the original page or its OCR snapshot through `editorlm_get_rendered_source_page` (close-ups and rotation as needed) and submits `confirmed`, `corrected` (full transcription) or `unresolved` through `editorlm_submit_source_page_review`; for each independent image it records a visual transcription or description, or leaves it unresolved. Page decisions are published together by `editorlm_complete_source_review`; visual decisions publish immediately. For handwriting, explicitly load `handwriting.transcription`; unresolved content uses `source.resolve-unclear`. Both are declared shared references, not standalone skills. Agent-vision pages need a full transcription or a documented gap; OCR `confirmed` is never accepted for them.
- Publishes corrections and coverage: direct-text errors through `editorlm_correct_source_text` (a derived canonical copy; the original is untouched), unextracted components or alternative-tool results through `editorlm_submit_source_coverage`. Each publication advances the canonical revision, and a summary written afterwards binds to the new revision.
- Reads enough current canonical text to create or validate a concise description, including sources with no visual-review items, then reports completion. Continues selected work; Source Summary handles the approved summary scope (§8). Optional proposals (vector-only drawings, context-specific findings) are offered once and can be declined; declining closes nothing else.

**Maintained sources.** Once a whole-source scope is approved with maintenance, later versions of that source are brought back to the same level: extraction reruns locally, and the approved completion and selected summary work is queued for the **next agent conversation**. At the start of relevant work the agent checks `agentMaintenance` in the processing status and continues a `read_approved_scope` task without renewed approval. A bounded (page-limited) approval after a content change is not mapped automatically: the task is `propose_scope_mapping`, the agent proposes precise current locations, obtains approval once and records the replacement. There is no background agent; the local queue never starts a conversation or writes a summary.

**Optional regulations.** The medical capability installs and registers the retained full regulations copy at `sources/regulations/DisabilityStatue.html` as a legal reference, not patient evidence. The managed copy is identified by its digest and retains its legal-reference description; summaries follow the same explicit selection rule as other sources. Its actual canonical and index readiness are checked before retrieval; registration alone does not prove that it is indexed.

## 7. Review queue and user completion

If a page or image remains unreadable after review, readable current text stays usable but unresolved obligations remain open. Source Processing or Source Summary explicitly loads `source.resolve-unclear` to create or update `work/UNREADABLE_PAGES.md`, grouped by source and page, with original-page links and the text already read. The user supplies only missing text or a clearer original. The agent submits the complete page through the review tools and resumes the approved scope. User-supplied text is `user_supplied_unverified`, remains eligible for embedding and is never presented as verified. Handwriting uses the declared `handwriting.transcription` reference when needed. Neither reference has a standalone activation envelope.

## 8. Summaries and the corpus map

For selected internal summaries, `editorlm-source-summary` creates or refreshes a two- or three-sentence corpus description and the initial combined `GENERAL_SUMMARY.md`, at the exact `summaryPaths.combined` returned by processing status. The document starts with a linked contents list, then general content in meaningful source-order divisions, then a distinct initial-context discussion including all contexts known during initial processing. Each general or context paragraph ends with `[L12]` or `[L12-L25]`, without a source path or original-page link. One `editorlm-source-versions` header maps the source path to the full version returned by the source read. Contents and medical-index navigation links remain. Reuse a current summary when it holds the needed detail, preserving qualifications and scope; read the source again for missing detail, an unchecked exact quotation, doubtful or conflicting content, or requested verification. Original sources remain the evidence.

Long sources are read in canonical ranges and the same file is updated incrementally. The progress marker records the continuously covered final line; it is removed only after coverage checks. Register the summary path and read version with `complete: false` before the first reference check. No section files or separate document map are created. A later new context gets an approved separate `contexts/<id>.md`, preserving previous summaries. Material unclear or implausible text returns to Source Processing for review and any canonical correction, followed by a full summary refresh. A changed source or canonical text marks the combined and context summaries stale. Source Summary starts with the existing summary, retains accurate content and structure, and refreshes it against current text, including every line reference and the version header. Register the read version before checking references and reporting completion. Previously written working documents and deliverables are updated only at the user's request; refreshing summaries alone does not authorize changing them.

Selected medical classification uses `work/MEDICAL_EVIDENCE.md` as its medical-context output, with the user's chosen grouping. When source summarization is also selected, each general summary links to that document and classification stores reciprocal summary paths in hidden comments. Do not create an additional medical-context section or context file. Create `work/MEDICAL_SUMMARY.md` under its own reference rules when that output is selected. Medical sources alone do not activate this task.

A summary is selected by an applicable approval whose domains include `summary`. Without that selection the summary domain is `not_required` with “Summary not selected.” The tool stamps `approvedVersionId`; one-time selection applies to that version, continuing whole-source approval survives content updates, and continuing bounded scope requires explicit mapping after a version change. Existing summary artifacts remain available. No waiver publication path is used.

The generated `CORPUS_MAP.md` lists every registered source with description, four domain states, a state legend, summary selection, duplicate and unresolved-review information, and links to originals, canonical text, location maps and summaries. Read status for the indicated source and continue with one supported action when waiting or failed; do not repeatedly poll unchanged status. The registry is authoritative. Use the record and map tools, never direct registry or map edits.

## 9. Embedding approval and scope

Nothing is embedded merely because a file was added or a source finished. Embedding needs a **user-selected scope**. The agent (`editorlm-embedding`) proposes exact source paths—or page/location ranges within a source—with usable canonical text; the user selects; the selection is recorded as a continuing approval before the first execution. Installation consent authorizes the service calls, not the selection of every source. Current canonical text is eligible before review or summary completion, including unreviewed OCR; embedding never makes a source complete or closes a review.

Once a scope is selected, local **embedding maintenance** owns it: it quotes the changed input internally, sends only chunk text through the embedding gateway, stores 3,072-dimensional vectors in `.editorlm/index.sqlite`, reuses vectors for unchanged text, and refreshes automatically whenever an approved source publishes a new canonical revision—without a new proposal or approval. When the token balance is exhausted the domain waits with the note "Waiting for budget." and resumes when credit returns; it never buys budget or asks again. A scope explicitly limited to one execution is run manually through `editorlm_quote_embedding` and `editorlm_embed_sources`. A bounded scope after a content change waits for the agent's remapping proposal (§6).

Semantic search (`semantic_search_sources`) sends one focused query for embedding, ranks candidates locally and returns compact pointers with version, exact location and review state. It reports partial coverage explicitly (`partialSources`: approved locations only, or missing current chunks) and excluded sources with reasons. Results are navigation, never proof; support claims from a current adequate summary or the source passage under the summary-reuse rule.

When the next output is open, recommend one or more suitable choices in this order: create the requested document, create internal summaries under `.editorlm/knowledge/`, or organize a medical file only if the project has the installed medical capability. The user may select several outputs. A clear request goes directly to its route; do not repeat an already resolved menu.

## 10. Evidence review

Evidence Assessment (`editorlm-evidence-assessment`) identifies material gaps, contradictions and uncertainty before planning or writing. It checks originals, registration metadata for unprocessed candidates, and the complete review queue for the assessed scope using `item_type: all`, `status: all` and all pages of results. Pending or deferred review is not itself a missing piece of evidence; preserve prior decisions and assess whether uncertainty materially affects the requested conclusion.

When material gaps exist, create or update the single `work/EVIDENCE_GAPS.md`. Keep only open gaps. Remove verified resolved entries, reporting closure in chat or `WORK_LOG.md`; never add a no-gaps entry or closure history to the gap document. With no material gaps, report in chat without creating the document. Each gap has supported references and a focused next action. Medical indexes and summaries guide navigation, but conclusions are checked against originals. Unavailable regulations lookup limits only that comparison, not the rest of the assessment; report the limitation separately from evidence gaps. External research requires permission.

## 11. Plan, draft, review and verify, finalize

**Readiness.** At each new writing or revision request, check the relied-on sources and give one concise notice of pending mandatory reviews or missing canonical text. Use available current relevant summary sections with normal file tools and reuse adequate content, preserving qualifications; semantic results only locate passages. Read canonical text for missing detail, unchecked exact quotations, doubt or requested verification. Adding citations does not itself require rechecking summary claims; one passage citation may cover its supported claims. Load `shared.source-references` before creating or changing citations, and `shared.hebrew` for Hebrew or mixed-direction Markdown.

**Plan.** Always briefly offer planning before drafting unless already offered or decided for the document. Create or revise a plan only after an explicit request or approval of planning. Without approval, or when the user declines or requests immediate writing, continue the requested document without a plan or substitute outline. Permission to create a plan is separate from approval of its contents. This also applies to medical arguments. An existing relevant plan is context, not a prerequisite. Review an authorized plan unless review is explicitly waived; never label a waiver as content approval.

**Draft.** Create the requested descriptive Markdown filename under `work/`, preserving its name during revisions and using the same document ID for the plan, verification record and exports. Create a new document fully unless section review was requested. For many corrections to an existing user-facing document, propose one concrete correction at a time and wait, then apply it; a request to apply all corrections authorizes the remaining work together. Plans and internal records are outside this incremental rule. Preserve chosen starters and examples, use their structure/style only, and cite original evidence. Existing non-Markdown documents go directly through Finalize's format route rather than a Markdown round-trip.

**Document Review.** `editorlm-document-review` checks the requested scope against originals and proposes corrections. A review request does not itself authorize edits. `editorlm_check_references` reports technical link and version findings; it never verifies claim support. Create `work/<document-id>.VERIFICATION.md` only for a full review, and report checks and limitations truthfully.

**Finalize.** `editorlm-finalize` produces the requested DOCX, PPTX, PDF or HTML from the working document, with a clean `work/<document-id>.delivery.md` where the tool requires it. Load `finalize.docx-templates` only for the DOCX template route, and relevant shared guidance explicitly. Validate structure and inspect rendered output when available; preserve originals. Open the result, report filename and folder, and ask for review. Finalization is conversion and verification, not a folder move.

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

- **Medical organization** (`editorlm-medical-evidence-classification`). Ask for the grouping if unknown. Under the approved medical task, create `work/MEDICAL_EVIDENCE.md` with linked topic/document contents, stable anchors, separate chronological document entries and hidden source-summary paths. Omit duplicate copies only; preserve repeat visits, updates, normal findings and uncertainty. When an integrated summary is selected, load `medical.topic-summary` and create `work/MEDICAL_SUMMARY.md`. An explicit request permits an earlier partial summary with material gaps stated. The summary retains the parent topic order and owns topic gaps/examination proposals without automatically creating a separate gap document. Statutory matching is conditional on the subject/request: navigate chapter and section lists, verify full provisions and original wording, and preserve dependencies, alternatives and unresolved discrepancies. Attribute diagnoses and prior percentages; do not independently infer diagnosis, percentage or entitlement. Both medical consumers load `medical.regulation-matching` when statutory comparison is relevant. The argument skill uses source evidence and current relevant summaries or classification when available; it needs its own writing instruction and follows the same optional-planning rule.
- **Evidence packets** (`editorlm-evidence-packet`). Create linked `work/<packet-id>.CONTENTS.md` following the parent document's topics; propose grouping if absent. Obtain Markdown approval before building, even when the initial request specifies pages, and retain this editable file. Chronological document rows distinguish titles, findings, date meaning and originals; keep shared-page documents separate and exclude only duplicate copies. Repeat documents across relevant approved topics. The managed tool builds both main and local contents listing every document. Check agreement with originals and parent references, inspect navigation pages visually or report pending review, and obtain renewed approval when the evidence selection changes.
- **Source questions.** Workflow and Corpus route focused questions to current canonical passages and answer in chat unless a document was requested. There is no standalone Research skill. External research still requires permission.
- **Internet source acquisition** (`editorlm-source-acquisition`). Use the host's existing authorized browsing/download/Git tools. Review candidates stay in `work/retrieved/<site>/`; approved complete originals go to `sources/retrieved/<site>/`, preserving existing files. Check for login/error/preview responses and record URL plus acquired SHA-256 through the source-record API; never store credentials. Pin GitHub paths and bytes to an exact commit before downloading, preserve grouped acquisition, and do not fabricate repository metadata for Colab or other sites. Unsupported formats remain acquired but unprocessed. Missing guidance does not block otherwise authorized feasible work.
- **Handwriting and unclear sources.** Source Processing and Document Review load `handwriting.transcription` for handwriting. Source Processing and Source Summary load `source.resolve-unclear` for focused user completion. Preserve uncertainty and originals; these are references rather than standalone skills.
- **Notebooks.** Extract notebooks without executing cells. Stored images and text outputs retain cell locations. Truncated outputs remain explicit gaps; larger supported extraction limits can expose them.
- **User skills.** Relevant procedures under `user Skills/<skill-name>/SKILL.md` may override workflow defaults while preserving source protection, truthful verification and external-action permissions. Updates preserve them.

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
| Internal summary selection | Explicit approved source scope including the `summary` domain |
| Embedding scope selection (whole source or locations) and whether it is maintained | User decision |
| Embedding refresh of a selected scope, including waiting for budget | Automatic |
| Semantic query | Standing installation consent |
| Identity decision for an ambiguous or changed-after-deletion source | User decision |
| Declining an optional review proposal | User decision, recorded |
| Installing an OCR language or changing capability packages | Native confirmation always required |
| Requesting more embedding tokens | User, through My Account; granted manually |
| Web search, download, non-EditorLM provider, package installation, environment change | Separate explicit approval every time |
| Plan | only for explicitly requested or approved planning |
| Evidence-gap document | Assessment finds material open gaps; no no-gaps entry |
| Verification record | Requested full Document Review only |
| Draft or revision | Direct request is the approval for that writing |
| Medical summary | When selected; may use checked evidence before classification is complete |
| Evidence packet | Linked Markdown contents approved before PDF generation; retain the file |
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

| Step | Managed guidance | Technical authority |
| --- | --- | --- |
| Install, account and project setup | Getting Started; workflow | `installer/`, `src/ui/`, `src/project/`, `src/capabilities/` |
| Registration, identity and automatic extraction | MCP descriptions and source status | `src/sources/sourceDiscovery.ts`, `sourceReconciliation.ts`, `basicProcessing.ts`, `automaticSourceExtraction.ts`, `sourceProcessingQueue.ts`; Python tools under `resources/project-shell/tools/` |
| Project direction | `editorlm-project-subject` | `work/PROJECT_SUBJECT.md` |
| Agent source processing | `editorlm-source-processing`; explicit `handwriting.transcription`, `source.resolve-unclear` | Versioned read, review, correction and coverage tools; `src/sources/visualReview.ts`, `src/tools/managedToolService.ts` |
| Source summaries and corpus | `editorlm-source-summary`, `editorlm-corpus` | Source record/status APIs; `src/sources/summaryPolicy.ts`, `sourceRegistry.ts`; generated corpus map and source summaries |
| Embedding and retrieval | `editorlm-embedding` | `src/embedding/`, existing `.editorlm/index.sqlite`, embedding gateway |
| Evidence Assessment | `editorlm-evidence-assessment` | Canonical text/metadata and review queue; `work/EVIDENCE_GAPS.md` |
| Plan, Draft, Document Review | Matching current skills; `shared.source-references`, `shared.hebrew` when needed | `work/<document-id>.*`; `src/sources/referenceChecker.ts` |
| Finalize | `editorlm-finalize`; `finalize.docx-templates` on its route | `finalize-word.py`, `finalize-document.py` and structural validators |
| Evidence packet | `editorlm-evidence-packet`, `shared.source-references` | MCP input contract, `src/tools/evidenceSelection.ts`, `resources/project-shell/tools/evidence_pdf.py` |
| Medical classification, summary and argument | Two medical cores; `medical.topic-summary` at summary stage | `work/MEDICAL_EVIDENCE.md`, `work/MEDICAL_SUMMARY.md`; schedule lookup and original-source extraction |
| Internet acquisition | `editorlm-source-acquisition` | Host tools; `src/sources/acquisition.ts`; `fields.acquisition` in source records |
| Session guidance | `WORKFLOW.md`, native activation envelopes | `get_project_workflow`, core-only `get_skill`, explicit `get_skill_reference`; authenticated manifest and skill store |

[Chapter 4](04_Managed_Skills_and_Agent_Hosts.md) lists the 14 cores and eight references. [Chapter 5](05_VS_Code_Extension.md) and [Chapter 6](06_MCP_and_Local_Tools.md) describe desktop and tool implementation. Technical contracts live in MCP descriptions; the retired Tool Guide is not an active route.


## Copilot candidate — not released

On a new Windows setup Copilot is initially checked and can be deselected; existing host selections are preserved. Unselected agents receive best-effort local conversation-start guidance, while each EditorLM tool request with an unselected host identity is rejected with connection instructions.

[Implementation status and evidence](../Copilot/04_Copilot_Implementation_Verification_HE.md).
