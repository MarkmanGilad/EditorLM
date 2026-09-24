> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Correction 10 — Optional summaries and a source-based workflow

Date: 23 September 2026.
Status: implementation explicitly approved and released as client 2.5.17 / catalog 164; automated checks passed, with one Windows cleanup retry. Osmo and all four requested small-file route experiments are complete; results and coverage limits are recorded in [10B](10B_Implementation_Verification.md). Number 10 is intentional; do not create Correction 09.

**Authority:** this English document is the source of truth. The [Hebrew copy](10_Optional_Summaries_Workflow_Plan_HE.md) mirrors it. [Correction 10A](10A_Exact_Managed_Skill_Changes.md) specifies the exact proposed English edits to managed guidance. These documents record the approved implementation scope; local implementation is not a deployed release.

## A. Subject, evidence and decision

EditorLM will separate preparation of usable sources from production of knowledge and writing artifacts. Conversion, visual corrections, image descriptions and retained locations prepare the evidence; embedding helps locate it. The user then chooses, in this display order: create a document, create internal (hidden) evidence summaries, or organize a medical file when the medical capability was included in this project's installation. Current existing summaries can support any route. This is a product decision to give the user control over intermediate outputs; the experiment demonstrates feasibility, not a causal saving or equivalent completeness.

The empirical basis is [08C — Osmo direct RAG writing experiment](08C_Osmo_Direct_RAG_Experiment.md), particularly Interpretation and Retrospective quality, time and cost comparison. The experiment produced a useful letter directly from sources and semantic retrieval, without first producing source summaries or medical classification. It shows that intermediate summaries can sometimes be omitted while still obtaining a useful result. It does not establish that summaries are unnecessary in every project or that the direct route exhausts the evidence.

Findings relevant to this plan:

- Preparation and writing took approximately 27 minutes, including about 20 minutes of writing. Against Osmo 16, total model tokens were 13.549 versus 13.683 million, but output including reasoning was 19,345 versus 85,357 and uncached input was 278,971 versus 800,392. At the common historical rates (USD 10/1/50 per million uncached/cached/output tokens), agent-use equivalents were USD 17.01 versus USD 25.07; Osmo 15 was USD 34.44. Fewer generated artifacts accompanied much less output, and reduced uncached input also contributed materially to the difference. This is an observed cost-composition difference, not a controlled attribution to removing summaries, a current price or an observed bill. Scope and source review differed.
- The retrospective comparison recorded in 08C examined the letter against earlier letters and found it independently useful and careful about uncertainty, alongside concrete omissions. It was not a comprehensive claim-by-claim clinical/legal audit. Do not describe the letter as fully verified or all omissions as minor. The product decision does not depend on a new full audit as a prerequisite.
- Twenty-five pages still required OCR review, and an actual text omission was found. A finished document does not establish completed source processing.
- All seven inspected guidance bodies were delivered in full; one status output was clipped. The separate [Correction 11](../../Corrections/11_Tool_Result_Aggregation_Plan.md) addresses aggregation of tool responses. It is outside this plan's implementation scope.
- The original-regulation tool failure occurred in the experimental bridge; a separate real-bridge diagnostic succeeded. This does not establish a production-server failure.
- Repeated work over months was not tested. The summary route and reuse of existing summaries remain available.

### Positive wording in managed guidance

Instructions will describe actions: choose an output, locate evidence, write and use available artifacts. Proposed shared wording:

> Find evidence through the Corpus Map, text search and semantic retrieval within the selected scope. If a current, relevant summary exists, use its content and links when they provide the needed detail. Return to the source for missing detail, an unchecked exact quotation, doubtful or conflicting content, or requested verification. Preserve recorded qualifications and scope.

Do not repeat disclaimers such as “a summary is not required” across skills. Positive selection and use of available inputs replace the assumption that a summary has already been produced. Before/after explanations in this plan are not instructions to copy into skills.

## B. Workflow at a glance

1. **Install, sign in and initialize a local folder.** Unchanged.
2. **Add sources under `sources/`.** Unchanged.
3. **Define the Project Subject.** Unchanged.
4. **Complete an approved source scope.** Unchanged.
5. **Embed a selected scope and use RAG.** Unchanged.
6. **Choose the next action.** When the next output is open, recommend one or more suitable options based on the Project Subject, in the following order.
   1. **Create a document requested by the user.** Establish the output and desired organization; apply the existing Evidence Assessment recommendation before Plan and Draft. The requested document may itself be a visible evidence summary organized as the user chooses. An additional summary document is created when included in the request.
   2. **Create internal (hidden) evidence summaries.** Propose which sources to summarize and apply the existing source-summary procedure to the chosen scope. Summaries remain at their existing internal locations under `.editorlm/knowledge/` for later agent use; this choice does not produce a visible summary document under `work/`.
   3. **Organize a medical file — only when the medical capability was included in this project's installation.** Check installed project capabilities before showing this option. Ask for the grouping: medical topics, impairments, specified regulations or another user choice. Create the selected classification output. An integrated medical summary is an additional output the user may choose. Show only the first two options in projects without the installed medical capability.
7. **Evidence Assessment.** Unchanged.
8. **Plan → Draft → Review and Verify → Finalize.** Unchanged.

Multiple outputs may be selected together. A clear existing request goes directly to its route. Present the choice only when it is unresolved; do not repeat a menu at the end of every response.

## C. Changes from the current workflow

| Area | Current active files | Planned behavior |
| --- | --- | --- |
| Handoff after source completion | Source Processing sends each ready source to Source Summary. | Publish completion state and a short description, then continue embedding or another selected action. |
| Source summaries | Part of the recommended path; required by default with waiver policy. | Create and maintain summaries within the user's recorded selection, using the existing summary method. |
| Project Subject | — | Unchanged. |
| Medical classification and summary | Classification is coupled to source summarization; an integrated summary follows unless declined. | Classification follows selection; an integrated medical summary follows its own selection. |
| Writing | Draft can use canonical text but starts navigation from summaries; Committee Argument assumes an existing medical summary. | Current text supplies evidence; the Corpus Map, RAG and existing artifacts help find and organize it. |
| Unselected summary state | Can remain pending and affect aggregate completion. | Does not appear as unfinished work; completion and embedding obligations retain their own states. |

### Decisions superseded

Correction 10 explicitly replaces the previous defaults that (1) `MEDICAL_SUMMARY.md` is created after classification unless declined, and (2) Committee Argument routes a missing medical summary to preparation before writing. Each output now follows the user's selection; existing medical artifacts may be reused. These are intentional product changes, not descriptions of unchanged behavior.

### Scope boundaries

| Area | Change |
| --- | --- |
| Project Subject definition, procedure and position | Unchanged. |
| Canonical text, metadata, locations, source identities and versions | Unchanged. |
| Visual review, image interpretation and source protection | Unchanged. |
| Local retrieval engine and citation contracts | Unchanged. |
| Plan and its review/approval rules | Unchanged. |
| Existing coverage and verification procedures | Unchanged. |

Do not introduce replacement OCR/RAG engines, additional agents, a workflow-selection UI or a context-management runtime. Align contradictory documentation and routers with the approved policy during implementation.

## D. Guidance and skill updates

Use the active product files under `gateway/skill-service/`, not Correction 06's historical replacement proposals. Inspect them as product code; do not activate these skills in the development repository. Exact edits are in [10A](10A_Exact_Managed_Skill_Changes.md).

### D.1 Shared workflow — `workflow/WORKFLOW.md`

**Today:** the default sequence includes Source Summary after completion, instructs summary-first reading and continuation of pending summary work.

**Change:** adopt section B; present document creation first, internal summaries second and the medical file option last, conditional on installation in this project. Continue selected summary work and maintenance. Use the positive evidence-use wording. Preserve separate source usability, source completion and embedding eligibility, and each skill's ownership.

### D.2 All 14 active skills

Paths are relative to `gateway/skill-service/skills/`.

| Skill | Current behavior | Required update |
| --- | --- | --- |
| `project-subject/SKILL.md` | — | Unchanged. |
| `source-processing/SKILL.md` | Completes approved source items and sends every ready source to Source Summary. | Publish completion state and a short source description; continue the selected action. Route selected summaries to Source Summary. Record approved domains and scope explicitly. |
| `source-summary/SKILL.md` | Produces a description and combined summary as the processing handoff; invokes classification for a medical task. | Operate on selected internal summaries at their existing locations. Coordinate classification when also selected; reuse or update the short description. |
| `corpus/SKILL.md` | Navigates the map, source state and artifacts. | Describe available summaries as navigation aids; choose continuation from the selected action and current obligations. Match the new summary-state semantics. |
| `embedding/SKILL.md` | Embeds selected current canonical text and maintains approved scopes. | State the canonical publication includes corrections and visual descriptions; return to the selected task or Workflow's ordered choices. Reuse current summaries positively when supporting claims. |
| `evidence-assessment/SKILL.md` | Finds material gaps in sources and review queues; refers to medical-summary gaps. | Positively reuse relevant gap findings in existing documents and verify against sources. |
| `plan/SKILL.md` | — | Unchanged. |
| `draft/SKILL.md` | Starts navigation from summaries and has a separate missing/waived-summary route. | One positive evidence route through the map, canonical text and RAG, using current summaries when available. |
| `medical-evidence-classification/SKILL.md` | Classifies alongside source summaries and creates a medical summary afterward unless declined. | Show the medical option last only for a project with the installed capability. Classify when selected, using the user's grouping and source evidence, with available summaries as aids. Offer a next output and load the summary reference when that output is selected. |
| `medical-committee-argument/SKILL.md` | Assumes `MEDICAL_SUMMARY.md`, offers to create it if absent and builds an explicitly approved plan from it. | Build the argument and plan from the request and located evidence; use relevant existing classification/summary artifacts. Make existing regulation guidance available to the direct argument route. |
| `document-review/SKILL.md` | — | Unchanged. |
| `finalize/SKILL.md` | — | Unchanged. |
| `evidence-packet/SKILL.md` | — | Unchanged. |
| `source-acquisition/SKILL.md` | — | Unchanged. |

### D.3 Regulations and references

Move the existing regulation-lookup and dependency procedure out of `medical-evidence-classification/references/topic-summary.md` into one shared reference, `medical.regulation-matching`, at `gateway/skill-service/shared-references/medical-regulation-matching.md`. Both Medical Evidence Classification (when producing a statutory topic summary) and Medical Committee Argument declare and explicitly load it. Retain the existing lookup procedure; the change is its ownership and accessibility, not a new regulation-checking stage.

The topic-summary reference keeps only its document-specific grouping/link instructions and the shared-reference handoff. The argument core keeps only its activation/handoff. Remove copied lookup prose from both consumers. Register the new reference with capability `medical.il-disability` and declare it under both cores in `manifest.json`; exact content and JSON additions are in 10A.

- `medical.topic-summary`: selected output and handoff to shared matching.
- `evidence.medical-gaps`: positive reuse of available medical artifacts.
- `source.resolve-unclear`: resume the selected action after source completion.
- `shared.source-references`: Unchanged.
- `handwriting.transcription`: Unchanged.
- `shared.hebrew`: Unchanged.
- `finalize.docx-templates`: Unchanged.

## E. Other updates — implementation, tools, documentation and tests

### E.1 Decision: selection is an approval in the `summary` domain

Use one source of truth: a valid, applicable source approval whose `domains` includes `summary`. Do not add a separate selection flag or summary-requirement/waiver decision. Record selection through `editorlm_update_source_record.fields.approval`, including source identity, exact scope, contexts, maintenance choice and the user's request quote.

`maintenanceApprovals` and `agentMaintenanceTasks` already recognize domain approvals, but `maintenanceApprovals` filters out `maintainOnUpdate: false`. Therefore a shared applicability check must include one-time selection for the authorized source version as well as maintained selection. Use it consistently in initialization, `synchronizeSummaryState`, aggregate completion, status/map rendering and publication validation. A mere approval record for another source, superseded scope or version is not applicable permission.

For new approval records, stamp the verified current `approvedVersionId` in the record-writing transaction, alongside the existing source identity and timestamp; this is applicability metadata, not another selection mechanism. The agent does not supply or infer it. A one-time approval applies to that source version; continuing whole-source approval applies to later versions. Bounded continuing approval on a changed version remains a scope-mapping task until replacement approval. Preserve exact locations and contexts; never widen bounded approval to the whole source. Do not backfill historical records or introduce migration work.

| State | Required behavior |
| --- | --- |
| No applicable `summary` approval | `summary: not_required`, with the note `Summary not selected.`; no summary obligation in aggregate completion. |
| Applicable selected scope awaiting work | `summary: pending`; work and completion are evaluated for that scope and context. |
| Selected summary is in progress, failed or current | Preserve truthful `processing`, `failed` or `finished`; do not reset a valid finished summary to pending merely because approval exists. |
| Selected summary becomes stale | Return to `pending` only within applicable approval; maintained work follows existing maintenance scope rules. |
| Bounded maintained scope needs mapping | Report the mapping task; do not execute old locations against the new version. |
| Existing summary outside a current selection | Preserve its file, links and validity/staleness record; selection governs work obligations, not whether an artifact may be reused. |

Change the default in `src/shared/sourceState.ts`; remove the unconditional required-summary fallback in `src/sources/sourceStatePublication.ts`. Update `registeredComplete`, `checkSourceComplete`, `updateSourceRecord` and related gates in `src/sources/sourceRegistry.ts` so the summary check depends on this same applicable approval. Retain canonical, location, description and review checks. A bounded summary is not reported as full-source summary coverage.

Retire active `summaryRequirement` decisions as a second authority: remove agent `law_default` waivers, automatic `managed_source` waivers and the user required/waived route from current MCP publication and readiness decisions. Update `summaryPolicy.ts` and its callers accordingly. The managed regulations' identity and source description remain source metadata; their registration must not create a summary waiver or retire valid summaries. Preserve existing files and recorded evidence; do not convert old waiver records into fabricated user approval. No migration, historical rewrite or bulk deletion is included.

### E.2 Source descriptions and the Corpus Map

Keep a grounded short description as a completion requirement. Approved Source Processing includes sufficient canonical reading to create or validate the two- or three-sentence description, including sources with no visual-review items. Publish it through `editorlm_update_source_record` before reporting aggregate source completion. Reuse a current accurate description.

Automatic extraction may finish earlier. A source not yet read by the agent is displayed through registration metadata; pending description is reported accurately and does not trigger a background agent. Current canonical text remains usable under the existing rules. Description creation is part of the approved completion scope, not deferred to a later optional summary or embedding step.

### E.3 Tools and test infrastructure

- **Conversion, OCR, review, correction, embedding and citation tool structures:** Unchanged.
- **Record tools and MCP descriptions:** implement E.1: approval-based selection, automatic approval-version binding and removal of active waiver publication. No new tool is planned.
- **Experiment harness — separate test-infrastructure work:** track original-regulation module loading independently. It is not a product change or a mandatory Correction 10 completion item. Verify the product through a working supported bridge; report unavailable test coverage rather than treating a harness failure as a product failure.

### E.4 Documentation, routers and managed assets

- Update Workflow, skill descriptions and reference declarations together. Keep Codex/Claude envelopes and bootstrap assets concise and routed to full guidance rather than duplicating the choice procedure.
- Update `resources/project-shell/PROJECT_MAP.md`, active orientation/Getting Started assets and relevant tool text. The agent conversation owns workflow selection; do not add a panel selector.
- During implementation update both Project Book editions, principally chapters 1–4 and 6, plus chapters 8, 10 and 11 according to tests, files and release scope. Distinguish source preparation, summary selection, text usability and embedding.
- Reconcile contradictory repository/router guidance, including older Plan wording, with the approved policy. Keep experiment and historical documents as records of what happened.
- Update `Docs/Repository_Context.md` for added or repurposed Markdown. Once implemented, move verified current-state behavior into the book and update this plan's status.

### E.5 Acceptance tests

1. **Choice order and direct route:** document creation first, internal hidden summaries second, medical file last only when installed for the project. Without that capability, medical sources alone must not show the third option. Test the ordered choices after the existing source-preparation flow in a dedicated test project. Produce only selected artifacts; report each source obligation separately.
2. **Selected summaries:** propose sources; summarize only the chosen scope with the existing procedure at internal `.editorlm/knowledge/` locations. This choice does not create a visible summary under `work/`. Preserve range, progress, link, version and maintenance checks.
3. **Existing summaries:** reuse relevant current summaries and links; handle stale summaries through the current rules. Preserve existing files.
4. **Medical classification:** select grouping, classify and check coverage. Classification alone does not create the integrated summary. A combined request proceeds to both without repeating approval of the same scope.
5. **Direct medical argument:** preserve plan approval; exercise the existing structured regulation lookup and its semantic fallback, full-provision and original-source inspection from ordinary guidance, without experimental prompt additions. Preserve the existing evidence-handling rules.
6. **OCR and image correction:** publish corrected text and visual descriptions with locations, refresh maintained embeddings, retrieve current content and recheck affected conclusions within approved work. Respect existing documents' editing authorization.
7. **Partial source:** continue writing from valid portions with appropriate qualifications. Finished writing does not close a review obligation or establish full coverage.

8. **Selection semantics:** no summary approval gives `not_required`; one-time and maintained approvals activate only their applicable scope/version/context; stale selected work becomes pending; bounded changed-version scope requires mapping. Check that retired waiver routes cannot override selection or delete artifacts.
9. **Description and shared reference:** a source with no visual obligations still receives a grounded description within approved completion. Both medical consumers load the same declared regulation reference; no lookup-body copy remains in their cores or topic summary.

### E.6 Implementation sequence and completion criteria

1. Approve the exact 10A wording and implement the selection decision in E.1 across dependent completion/maintenance checks.
2. Change targeted policy, guidance and declarations together so user selection and returned status agree.
3. Run focused tests and an end-to-end direct route through a working supported bridge in a dedicated user test project. Never initialize the development repository as a user project.
4. Test the summary route, medical route and OCR/image correction separately. Report test scope and limitations; unmatched scope comparisons are not causal savings.
5. Update documentation and report actual verification and remaining gaps. If a client/VSIX update is needed, increment the version and build Windows/macOS together under the release procedure; distinguish archive verification from native-platform checks. Deployment and release are outside this document-writing task.

Correction 10 is complete when the user's selections determine summary/classification artifacts, direct writing and selected summarization both work, source obligations are preserved, and guidance, status and documentation describe the same behavior. A successful direct draft alone does not establish exhaustive coverage or equivalent quality.
