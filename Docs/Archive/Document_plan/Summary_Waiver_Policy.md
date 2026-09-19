> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Summary Waiver Policy

**Status: approved design direction; implementation plan only.** Updated 2026-09-09 after the owner's review. No source code, managed skill, project state, installer or live service has been changed as part of this plan. This document replaces the former `no-summary-reference-plan` appendix in Stage 19.

## Purpose and rationale

Avoid creating summaries when the text of a law or regulation is better navigated through the existing structured tools, text search and local embeddings. Retain the original for exact wording and citations. General and project-directed summaries remain the default for ordinary sources.

Measured in Osmo 5 using `cl100k_base`:
- Main regulations summary: 13,210 bytes, 977 whitespace-separated words, 6,711 tokens.
- Eighteen legacy section summaries: 14,138 bytes, 1,121 words, 7,378 tokens.
- Total summary text: 27,348 bytes and **14,089 tokens**.
- Canonical regulations text: 433,040 bytes, 46,381 words, **229,641 tokens**.

These are file token counts, not an audit of billed agent usage. Producing a full-coverage summary requires reading the approximately 230,000-token source; repeated context and incremental updates can add work. This policy avoids that summarization pass, not the local conversion or embedding work.

There is also a source-fidelity reason: summarizing legislation paraphrases wording that must ultimately be checked and cited from the original. Stage 19 distinguishes structured/navigation material from original wording; a summary cannot substitute for the law. This does not mean summaries have no navigation value, but for these sources the owner has chosen existing retrieval routes instead of maintaining an additional paraphrase.

## Policy and eligibility

Three decision origins share one source-record policy:

| Origin | Default decision | Reason |
|---|---|---|
| EditorLM | Automatically waive the managed impairment schedule at installation/project upgrade, based on deterministic managed-source identity | `managed_source` |
| Agent | Waive the identified text of a law or regulation during authorized source preparation/agent registration | `law_default` |
| User | Explicitly require or waive a summary for an identified law or regulation; overrides defaults | `user_decision` |

Proposed record field:
`summaryRequirement: { status: "required" | "waived", decidedBy: "editorlm" | "agent" | "user", reason: "managed_source" | "law_default" | "user_decision", ...decisionMetadata }`.

Decision metadata records a concise explanation, source identity/version used for the decision and, where applicable, the user-decision reference or content locations supporting classification. Fixed reasons map to the corresponding origin; arbitrary combinations are rejected. An absent policy means `required`. This is a recorded policy, not a new search tool and not a summary-completion marker.

### Managed source

EditorLM applies the waiver without asking the agent or the user for a waiver decision. Identity must match the trusted managed `SOURCE_VERSION` and expected content digest; filename, directory or a self-authored marker is insufficient. Existing user decisions, including `required`, take precedence even for this source.

Installation/upgrade establishes the managed default and applies it to an existing matching registered copy; subsequent registration of a matching managed copy inherits it automatically. Do not create a second corpus source merely to store a policy. If an implementation needs to retain a default before any source is registered, use managed asset metadata and materialize the source-record policy on registration. This does not itself authorize adding a source, conversion or provider work. Keep the established source-inclusion approval boundary separate from the automatic waiver.

### Laws and regulations only

The waiver policy is limited to the text of laws and regulations themselves. An appendix or schedule contained in such a law or regulation, including the impairment schedule, follows that source; it is not a separate eligible document category. Do not extend eligibility to orders or other legal instruments as independent categories. Recognize the document from content such as its official title and provision structure, and record the evidence for that classification. A filename, directory, extension, or a mention of a law is not enough. Ambiguous or mixed commentary/document collections remain `required` until resolved.

**Judgments/case law, legal opinions, contracts and pleadings are not included in the automatic waiver.** They remain subject to normal summaries, including project context. The owner has approved this boundary; it is not an open question. A document *about* a law is not the law itself. This plan does not define waivers for other legal documents or other source categories.

Automatic filesystem registration remains metadata-only. The agent's content-based classification takes place within authorized source reading/processing, using available canonical text or a narrow approved inspection; it must not introduce an AI call or full-document read into the background watcher. Recording a policy does not require reading all 230,000 tokens for summarization.

### Precedence and changes

- User decisions override both automatic origins. Re-registration, upgrade and agent classification must not overwrite them.
- EditorLM's verified managed identity takes precedence over an agent default. Neither origin may label its own decision as a user decision.
- Source changes still invalidate conversion/readiness and embedding as appropriate. Revalidate automatic classification against the changed content; retain user decisions for the same source identity, without transferring them to an unrelated replacement source.
- Revoking a waiver restores normal summary requirements. Do not delete existing summaries or vectors.
- No automatic waiver by broad “legal document” category. No additional waiver confirmation is needed for the approved managed-source and law/regulation defaults.
- The waiver removes only summary requirements. It does not bypass source version, complete conversion, canonical text, locations, OCR review where applicable, or evidence/citation validation.

## Navigation notice: enforceable invariant

For a waived source, **`navigation.generalSummaryPath` must remain absent/unset**. A notice stored at `GENERAL_SUMMARY.md` must never be registered there. Use a separate field such as `navigation.referenceGuidePath` for the notice.

Current code confirms the risk: `src/sources/referenceChecker.ts::checkReferences` treats a registered general-summary path as having implicit source/version attribution; `sourceRegistry.ts::summaryArtifact` and summary validation apply summary-specific path/reference rules. The notice must not be presented as a verified content summary. Precisely, summary validation governs implicit line references; the implementation should not rely on the shorthand claim that every notice fails simply because it lacks a literal `[L1]`.

Required safeguards:
1. Reject an attempt to set `generalSummaryPath` while the source is waived with a clear typed error.
2. When applying a waiver to a source with an existing summary, preserve the file and retain its former registration as historical metadata, not an active general-summary path. Preserve any context summaries as historical, non-gating artifacts.
3. If `GENERAL_SUMMARY.md` does not exist, a deterministic notice may occupy that expected path for older agent navigation habits. Register it only as a reference guide.
4. If a summary already exists, do not overwrite it: write `REFERENCE_GUIDE.md` in the same knowledge directory and route current navigation there.
5. Neither a notice nor its existence grants a waiver or proves source readiness. A missing notice triggers guide refresh, not summarization.
6. Do not embed the notice. Embedding input remains the source's canonical text.

Example notice:

> No general or project-directed summary is required for this source under the recorded summary policy. Use canonical text search, embeddings when ready, and source-specific tools when available. Verify wording and citations against the original. This is navigation guidance, not a content summary or a statement of legal currency.

Render the actual origin/reason and available retrieval routes. For an agent-classified law, the corpus map should say “Summary: not required (law/regulation default)” and explain that the user can request a summary. Do not claim an embedding or dedicated legal tool exists unless it does. No new settings UI is required; an explicit user request uses the existing agent/source-record workflow.

## A. Managed skills and guidance changes

Paths are relative to the repository. These are planned edits, not changes already made.

| File / section | Planned change |
|---|---|
| `gateway/skill-service/skills/source-processing/SKILL.md` — Optional disability regulations, Combined summary, resume flow | Define the three origins and precedence. Apply content-based law/regulation default during approved processing. Explicitly exclude case law, opinions, contracts and pleadings. Respect a user-required summary. Prepare canonical text and embed waived sources without a summarization pass. |
| `gateway/skill-service/skills/source-processing/references/convertible-sources.md` — Create the combined summary | Consult policy before requiring a summary; ordinary HTML and legal commentary retain normal requirements. |
| `gateway/skill-service/skills/source-processing/references/corpus-map.md` — registry updates/navigation/resume | Document policy metadata, override/revocation, reference-guide path and the prohibition on registering notices as summaries. No line-coverage progress markers for notices. |
| `gateway/skill-service/workflow/WORKFLOW.md`; `gateway/skill-service/tool-guide/TOOL_GUIDE.md` | Own the shared readiness/policy contract and existing record-update schema; distinguish waived summaries, valid conversion and ready embeddings. |
| `gateway/skill-service/skills/embedding/SKILL.md` | Accept validated waived-source readiness; embed canonical text only; do not rebuild unchanged vectors because policy/guide metadata changed. |
| `gateway/skill-service/skills/draft/references/source-references.md` — corpus → summary → canonical → original | Provide a guide/tools/search → canonical/original route for waived sources. A guide or search hit is not substantive evidence. |
| `gateway/skill-service/skills/project-subject/SKILL.md` | Subject changes do not create a summary obligation for a waived source; honor explicit user overrides. |
| `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`; `references/impairment-schedule.md` | Preserve structured lookup, semantic fallback and original wording retrieval; preparation of the managed reference does not require a summary or an extra waiver decision. |
| `gateway/skill-service/skills/evidence-review/references/legal-and-disability.md` | Distinguish laws and regulations themselves from legal documents; absence of a waived summary is not an evidence gap. Keep exact-wording and applicability checks. |
| `gateway/skill-service/skills/research/SKILL.md`, `evidence-review/SKILL.md`, `review/SKILL.md`, `finalize/SKILL.md`, `medical-committee-argument/SKILL.md` | Audit independent summary requirements and adjust only where necessary; do not weaken ordinary evidence readiness or duplicate the entire policy. |
| Repository `AGENTS.md`, `CLAUDE.md` | Align blanket summary requirements and metadata-only registration rules with this policy during implementation. Keep native envelopes and project routers concise. |

## B. Focused code changes

The existing readiness code requires summaries unconditionally: `registeredComplete` requires summary kind/path/hash, `checkSourceComplete` opens and validates the summary, and `loadEmbeddableSources` relies on those checks. A documentation-only runtime workaround would therefore be inconsistent. The plan changes policy validation/recording and status reporting, not retrieval algorithms.

| File / function | Planned change |
|---|---|
| `src/sources/sourceRegistry.ts` — `RegistryRecord`, `updateSourceNavigation` | Add the policy and reference-guide fields, validate origin/reason combinations and decision metadata, enforce precedence and existing source-version checks. Prevent an automatic-origin update from overwriting a user decision. The agent route must not grant the trusted `editorlm` origin; managed defaults use an internal verified path. |
| Same file — `registeredComplete`, `checkSourceComplete`, `validateContextSummaries` | Skip only summary/context-summary gates for a valid waiver. Preserve canonical/version/location and conversion validation; missing policy remains required. Do not relax `validateSummaryCompletion` to accept notices as ordinary summaries. |
| Same file — `summaryArtifact`, `updateSourceNavigation` | Enforce `generalSummaryPath` absent for waived sources; reject notice registration as a summary with an actionable error. Preserve previous summary metadata separately when transitioning to a waiver. |
| Same file — `renderCorpus`, `saveSourceRegistry` | Render origin/reason, guide and source routes truthfully. Policy changes do not alter source content fingerprints or reset embeddings. Source changes still invalidate readiness. |
| `resources/project-shell/tools/registry_state.py` — `render_corpus`, `save_registry_state` | Match Node's policy/readiness rendering and preservation rules. Merge against the latest registry so a stale processing snapshot cannot overwrite a user decision or revive an active summary path for a waived source. |
| `src/tools/managedToolService.ts` — `sourceProcessingStatus`, `getSourceRecord` | Return policy/guide metadata and correct next actions. Do not request summaries for waived sources or expose a guide as a summary in `summaryPaths`. |
| `src/embedding/projectCorpus.ts` — `readCorpusProcessingStatus`, `loadEmbeddableSources`, `loadEmbeddableSourceRecord` | Verify central readiness changes suffice; change local conditions only if an independent summary requirement remains. Keep text/location input and vector format unchanged. |
| `src/sources/basicProcessing.ts` — `SourceRecord`, re-registration | Preserve recorded user decisions and current policy fields without content classification by the watcher. New unrelated sources do not inherit decisions. |
| `src/project/projectInitializer.ts` — `refreshManagedImpairmentSchedule`, existing-project upgrade paths; `src/project/projectAssets.ts` | Establish/apply the trusted managed default automatically on install/upgrade and later matching registration, respecting user overrides. Refresh Python and notices through existing asset mechanisms. No summary generation, silent source inclusion or provider work during upgrade. |
| `src/impairmentSchedule/sourceExtractor.ts` and managed source-version/digest metadata | Reuse/expose the trusted identity checks needed to bind the managed waiver. Do not infer identity from filename or change the provision extraction algorithm. |
| `src/mcp/server.ts` and its tool catalog/schema | Extend the existing record-update contract only as needed. No new MCP tool or search/embedding operation. User-origin updates follow the existing explicit user-instruction workflow; a caller-supplied label alone is not evidence of consent. |
| `src/sources/referenceChecker.ts` | Add regression coverage for notice exclusion from implicit summary attribution; change logic only if the record invariant alone is insufficient. Keep source/version citation checks. |

No planned changes to the embedding model, provider billing, vector format, structured search engine or document viewer. `src/sources/sourceText.ts` remains a regression boundary for valid source/version reads.

## Acceptance tests

| Existing tests to extend | Required cases |
|---|---|
| `test/sourceRegistry.test.ts` | Waived valid source ready without summary; required source blocked without summary; bad origin/reason rejected; text/location/version failures remain blocked; user-required survives automatic updates; waiver revocation; source change invalidates readiness. |
| Same file — summary registration and policy merge | **A notice submitted as `generalSummaryPath` for a waived source is rejected clearly.** Applying a waiver clears the active path without deleting the old summary. A stale Python save cannot overwrite a newer user override. |
| Same file — ManagedToolService and Node/Python corpus fixtures | Matching readiness/map output, correct origin/reason, no instruction to summarize waived text, and no false embedding completion. |
| `test/embeddingService.test.ts`, `test/embeddingIndex.test.ts`, project-corpus coverage | Canonical text is embedded without summary; guide excluded; unchanged vectors reused after policy changes; ordinary source gates preserved. |
| `test/projectWorkflow.test.ts`, `test/impairmentSource.test.ts` | Install/upgrade grants the managed default from trusted version+digest, not a similarly named file; preserves user-required; refreshes helper/guide without overwriting summaries or invoking embedding. |
| `test/referenceChecker.test.ts` | Notice has no implied summary-source attribution; actual source citations remain checked against version/locations; historical summary preservation does not turn a notice into evidence. |
| `test/serverSkillAssets.test.ts` and `gateway/skill-service/` skill tests | Full skill loading and valid references. The text of laws and regulations receives the default waiver; case law, opinion, contract, pleading, commentary and ambiguous mixed text do not. User reversal is honored after reload. |
| Dedicated user-test project | Managed schedule waived with no extra waiver prompt; an approved law or regulation classified from content; a judgment summarized normally; a user-required law stays required after re-registration/upgrade. Resume after context reload without inventing a missing summary. |

## Rollout and non-actions

1. Implement policy/precedence, shared Node/Python validation and guide invariants in a dedicated test project.
2. Update managed skills to the tested contract; do not introduce background agent reads during registration.
3. Validate upgrade with existing sources, summaries and vectors, then run build, package and relevant acceptance checks.
4. Release compatible client and managed guidance with a **minimum-client-version gate**. Do not publish instructions that waive summaries to clients that still require them. Assign versions at release time.
5. Apply to Osmo projects only through the future supported update/registration path; preserve originals and existing artifacts. This plan does not resume their processing.

The case-law boundary is resolved and approved. No code or skill implementation, packaging, commit, push, or deployment is performed by this documentation update.
