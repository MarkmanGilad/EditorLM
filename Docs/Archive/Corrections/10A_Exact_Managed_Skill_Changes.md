> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Correction 10A — Exact managed-guidance changes

Date: 23 September 2026.
Status: explicitly approved and released in catalog 164 with client 2.5.17. Exact-body checks passed; experiment and deployment status are recorded in [10B](10B_Implementation_Verification.md).

The [English Correction 10 master](10_Optional_Summaries_Workflow_Plan.md) defines scope. Its [Hebrew copy](10_Optional_Summaries_Workflow_Plan_HE.md) is a translation. This English specification gives exact replacements against the active files inspected for this task. Number 09 is intentionally skipped.

## 1. Edit contract

Apply only the replacements below after approval. Each **Before** block is an exact target and each **After** block is its complete replacement. Preserve all text outside those targets. Apply edits to a file in the order listed. Line-ending differences may be normalized for matching. If a target no longer matches uniquely, compare the changed source before implementing it; do not replace it blindly.

The source baseline is skill catalog revision 163. The table below records SHA-256 of each inspected production file's raw bytes. The proposed wording uses available summaries positively, presents document creation first and internal summaries second, and shows the medical-file choice only for the installed capability.

Code and tool-state changes, including approval-based selection and removal of waiver publication, belong to Correction 10 section E. The cumulative-output rule is specified separately in [Correction 11](../../Corrections/11_Tool_Result_Aggregation_Plan.md). Do not add extra workflow requirements while implementing these text edits.

### Baseline files

| File | SHA-256 |
| --- | --- |
| `gateway/skill-service/shared-references/resolve-unclear-sources.md` | `bb449b21e61164adc6661672b585141d8b4ea3f55eb1e5fd7c4a8c07e8847e29` |
| `gateway/skill-service/skills/corpus/SKILL.md` | `edea73969714cf83fda7b1ea46b59354d04db880b8e0630a105b412533cd804b` |
| `gateway/skill-service/skills/draft/SKILL.md` | `64f7da91bcd32e70195600ea2d5d4efca6c459a27af7faa8f4e39ae93dfd1425` |
| `gateway/skill-service/skills/embedding/SKILL.md` | `ac18e6fc0c10dd424dd20a49702644900ddb21017eaca9cf4eb3b8e038034119` |
| `gateway/skill-service/skills/evidence-assessment/references/medical-evidence-gaps.md` | `e10673e8dca38c5ca5f55d272dc7516971d08170ec04d3c4b07c8be2cdb65092` |
| `gateway/skill-service/skills/evidence-assessment/SKILL.md` | `c885ef93381389692cfea164ab28c5efda56d83a9053c0c819926ceb9ace7695` |
| `gateway/skill-service/skills/medical-committee-argument/SKILL.md` | `a07acad6df61f0c49de486744eccc69d069fc5c33401d13d710ad3ce0f769214` |
| `gateway/skill-service/skills/medical-evidence-classification/references/topic-summary.md` | `eeeb2a9b8499b749fe2b6c267a9de67b1459ca778e5750ca4ae45be50c827dbf` |
| `gateway/skill-service/skills/medical-evidence-classification/SKILL.md` | `4a614a44c0d8e52b470da4a98e75476d662774184a52df1e4d8ae8e0bf732eef` |
| `gateway/skill-service/skills/source-processing/SKILL.md` | `4725bb91092f68b4bef9ac94a1150c773c1121e701721c9a80714a8d4e849f17` |
| `gateway/skill-service/skills/source-summary/SKILL.md` | `a803bbfdb17cf87c96f13b6fcd73b07f2e5c4b1bfacf22ba982ef403c50cc086` |
| `gateway/skill-service/workflow/WORKFLOW.md` | `b17a6caa34bc0323854bba0d3b9d3b7e82f14209448499b525363f30acf587ad` |
| `gateway/skill-service/manifest.json` | `ce9aa61673055da5bd2730655331b2432b3cf4ec745c305545765c5b38e9b6a4` |

## 2. Exact replacements

### 2.1 Resume selected work

Target: `gateway/skill-service/workflow/WORKFLOW.md`

Before:
```markdown
- When starting project work, check source processing status: continue completion, summary, and embedding work that automatic conversion left pending under existing approvals; propose approval only for work outside them.
```

After:
```markdown
- When starting project work, check source processing status and continue completion, selected summaries and selected embedding work within existing approvals. Propose approval only for work outside them.
```

### 2.2 Replace the summary stage with ordered output selection

Target: `gateway/skill-service/workflow/WORKFLOW.md`

Before:
```markdown
5. **Source Summary** — create the corpus description and required navigable combined summary, including its general and project-context sections, then record the resulting source state.
6. **Embedding** — select a useful completed or valid source scope for local semantic retrieval.
```

After:
```markdown
5. **Embedding** — select a useful completed or valid source scope for local semantic retrieval.
6. **Choose the next action** — present these choices in this order when the user has not already selected the work:
   1. **Create a document** — establish the requested output and apply the existing Evidence Assessment recommendation before Plan and Draft. A visible evidence-summary document organized as the user chooses belongs to this route.
   2. **Create internal (hidden) evidence summaries** — propose sources for the user to select, then use Source Summary. Keep its artifacts at the returned internal summary paths under `.editorlm/knowledge/`.
   3. **Organize a medical file** — show this choice only when `medical.il-disability` is listed under Installed project capabilities in `.editorlm/PROJECT_MAP.md`. Use Medical Evidence Classification with the user's chosen grouping. Medical source content alone does not establish installation.

   Recommend one or more suitable options in the order above. The user may select more than one output. Continue a clear existing request without presenting the choices again. Record each selected action's approved scope and maintenance through its owning skill and the current tool contract. A combined request authorizes its named outputs; resume matching recorded approvals without asking again.
```

### 2.3 Positive reuse of available summaries

Target: `gateway/skill-service/workflow/WORKFLOW.md`

Before:
```markdown
- Read the relevant sections of a current completed summary first. Reuse their content when they hold the detail needed; adding citations does not require rechecking those claims. Return to the source only for missing detail, an unchecked exact quotation, doubtful or conflicting content, or requested verification. Preserve recorded qualifications and scope.
```

After:
```markdown
- Find evidence through the Corpus Map, text search and semantic retrieval within the selected scope. If a current, relevant summary exists, use its content and links when they provide the needed detail. Return to the source for missing detail, an unchecked exact quotation, doubtful or conflicting content, or requested verification. Preserve recorded qualifications and scope.
```

### 2.4 Activation description

Target: `gateway/skill-service/skills/source-processing/SKILL.md`

Before:
```markdown
description: Complete only approved items left by EditorLM's automatic source conversion, then hand each ready source to Source Summary. Automatic conversion is not approval for agent completion work.
```

After:
```markdown
description: Complete approved items left by EditorLM's automatic source conversion, record a concise source description, and continue the selected work. Automatic conversion is not approval for agent completion work.
```

### 2.5 Record approved domains

Target: `gateway/skill-service/skills/source-processing/SKILL.md`

Before:
```markdown
- Before starting work, record the user's approval and scope through `editorlm_update_source_record`. Reuse an existing matching approval; do not ask again for approval already given.
```

After:
```markdown
- Before starting work, record the user's approved domains and source scope through `editorlm_update_source_record`. A source-completion request selects completion; record summary or classification work when the request also selects those outputs. Reuse an existing matching approval; do not ask again for approval already given.
```

### 2.6 Completion and selected handoff

Target: `gateway/skill-service/skills/source-processing/SKILL.md`

Before:
```markdown
## Continue

- For each ready source, continue to Source Summary.
- Continue Source Processing until no approved source needs completion.
```

After:
```markdown
## Continue

- Continue Source Processing until no approved source needs completion.
- For each source in the approved completion scope, read enough current canonical text to create or validate a two- or three-sentence corpus description, including a source with no visual-review items. Reuse a current accurate description or publish it through `editorlm_update_source_record` before reporting aggregate source completion. Preserve material limits and outstanding obligations.
- Continue the selected action. Use Source Summary for an approved summary scope and Embedding for its selected scope; otherwise propose one useful embedding scope under Embedding's rules. When embedding is ready and no output has been selected, use Workflow's ordered choices.
```

### 2.7 Selected internal-summary activation

Target: `gateway/skill-service/skills/source-summary/SKILL.md`

Before:
```markdown
description: Create one navigable, context-aware source summary and a concise corpus description from current canonical text.
```

After:
```markdown
description: Create or refresh selected internal source summaries from current canonical text, with navigable structure, context and a concise corpus description.
```

### 2.8 Record the selection

Target: `gateway/skill-service/skills/source-summary/SKILL.md`

Before:
```markdown
# Source Summary
```

After:
```markdown
# Source Summary

## Selected scope

- Use this skill for the internal evidence summaries the user selected. If the sources are not specified, propose a useful scope and obtain the user's choice.
- Record the selected source scope and contexts through `editorlm_update_source_record.fields.approval` with `domains` including `summary`, the user's maintenance choice and request quote. Reuse a matching recorded approval. Keep the artifacts at the returned internal summary paths under `.editorlm/knowledge/`.
```

### 2.9 Reuse the source description

Target: `gateway/skill-service/skills/source-summary/SKILL.md`

Before:
```markdown
- **Corpus description:** Write two or three sentences explaining what the source is about. This is the short summary shown in the corpus for meaningful source selection and search.
```

After:
```markdown
- **Corpus description:** Reuse the current accurate two- or three-sentence description or update it from the canonical text read for the selected summary. It supports meaningful source selection and search.
```

### 2.10 Selected medical outputs; remove waiver instructions

Target: `gateway/skill-service/skills/source-summary/SKILL.md`

Before:
```markdown
## Exceptions

- **Law or regulation:** A valid waiver requires only the corpus description. It does not waive other source obligations.
  - Check `navigation.summaryRequirement` first and respect current user decisions. Classify only actual law or regulation text from canonical passages, not filenames; uncertainty leaves the summary required.
  - Record an agent waiver through `editorlm_update_source_record` as `summaryRequirement` with `status: "waived"`, `decidedBy: "agent"`, `reason: "law_default"`, an explanation, and `classification: {version, lineRanges}`. Reassess this content-based waiver when the source changes.
  - An explicit summary request revokes the waiver: record `status: "required"`, `decidedBy: "user"`, `reason: "user_decision"`, an explanation and the exact `userRequestQuote`, then summarize.
- **Approved medical task:** Load `medical-evidence-classification` and update `work/MEDICAL_EVIDENCE.md` alongside the source summary, using the user's chosen grouping. If not yet specified, ask for the grouping before organizing evidence; source summarization can continue. Keep `GENERAL_SUMMARY.md` as a source map; detailed medical content belongs in `MEDICAL_EVIDENCE.md`. This document is the medical-context output: in `GENERAL_SUMMARY.md`, add a `## Medical evidence index` link with the target `../../../../work/MEDICAL_EVIDENCE.md`; the classification skill records the reciprocal path in a hidden comment. Do not create an additional medical context section or `contexts/<id>.md`; preserve any existing one and add the evidence document alongside it. The record's `context: "Medical evidence classification"` label does not prescribe grouping by impairment. A genuinely non-medical later context still uses `contexts/<id>.md`. Medical sources alone do not activate this task. The summary document `work/MEDICAL_SUMMARY.md` follows classification under the classification skill's rules.
```

After:
```markdown
## Selected medical outputs

- **Source summaries and medical classification selected together:** Use `editorlm-medical-evidence-classification` for `work/MEDICAL_EVIDENCE.md` with the user's chosen grouping. Ask for grouping if needed; source summarization can continue. Keep `GENERAL_SUMMARY.md` as a source map and the detailed medical context in `MEDICAL_EVIDENCE.md`. Link the source summary's `## Medical evidence index` to `../../../../work/MEDICAL_EVIDENCE.md`; classification records the reciprocal hidden link. Preserve any existing medical-context summary. The record's `context: "Medical evidence classification"` label does not prescribe grouping by impairment. A genuinely non-medical later context still uses `contexts/<id>.md`. Create an integrated medical summary when that output is selected, under the classification skill's summary route.
```

### 2.11 Available artifacts and next action

Target: `gateway/skill-service/skills/corpus/SKILL.md`

Before:
```markdown
The map contains one entry per registered source, including incomplete and failed sources. Its generated **Legend** defines status, stale, duplicate, waiver, and page-scan meanings; read the legend with the entries. Use the map to choose a source, understand its recorded corpus state, or navigate to a listed artifact.
```

After:
```markdown
The map contains one entry per registered source, including incomplete and failed sources. Its generated **Legend** defines source and selected-output states, stale artifacts, duplicates, waivers and page-scan meanings; read it with the entries. Use the map to select sources and navigate available canonical text, locations and current summaries. Choose continuation from the user's selected action and its current obligations.
```

### 2.12 Current canonical input

Target: `gateway/skill-service/skills/embedding/SKILL.md`

Before:
```markdown
1. Before `editorlm_quote_embedding` with `mode: "quote"`, call `editorlm_project_status` to refresh the account snapshot and choose selected source paths. If no scope is selected, offer one specific scope. The quote checks each selected source's current usable canonical text.
```

After:
```markdown
1. Before `editorlm_quote_embedding` with `mode: "quote"`, call `editorlm_project_status` to refresh the account snapshot and choose selected source paths. If no scope is selected, offer one specific scope. The quote checks each selected source's current usable canonical text. That publication includes text corrections and visual transcriptions or descriptions published through the source tools; use its current revision.
```

### 2.13 Positive evidence use

Target: `gateway/skill-service/skills/embedding/SKILL.md`

Before:
```markdown
2. Treat results as navigation only, never as evidence; support a claim from a current summary or the passage itself under Workflow's summary-reuse rule, and retain every returned coverage limitation.
```

After:
```markdown
2. Treat results as navigation only, never as evidence. Support claims from current source passages; if a current, relevant summary exists, use it under Workflow's evidence-use rule. Retain every returned coverage limitation.
```

### 2.14 Return to selected work or ordered choices

Target: `gateway/skill-service/skills/embedding/SKILL.md`

Before:
```markdown
- For direct embedding requests, report readiness. Recommend Evidence Assessment when the relevant scope is ready.
```

After:
```markdown
- For direct embedding requests, report readiness and continue already selected work. Otherwise use Workflow's ordered choices for the next output.
```

### 2.15 Reuse existing findings positively

Target: `gateway/skill-service/skills/evidence-assessment/SKILL.md`

Before:
```markdown
Medical summaries record gaps and proposed examinations under their topics. This skill provides a separate detailed assessment when requested; use those entries for navigation and verify them against the sources.
```

After:
```markdown
If relevant gap findings or proposed examinations are recorded in an existing document, use them for navigation and verify them against the sources. This skill provides a separate detailed assessment when requested.
```

### 2.16 Evidence navigation with available summaries

Target: `gateway/skill-service/skills/draft/SKILL.md`

Before:
```markdown
- Load `editorlm-corpus`. Use source descriptions in `.editorlm/knowledge/corpus/CORPUS_MAP.md`, then the relevant headings and general or context-summary sections of `GENERAL_SUMMARY.md`. Follow Workflow's summary-reuse rule; read the relevant canonical passage only when it requires that.
```

After:
```markdown
- Load `editorlm-corpus`. Use the registered sources and descriptions in `.editorlm/knowledge/corpus/CORPUS_MAP.md` to locate relevant canonical passages through the managed source tools. If a current, relevant summary exists, use its headings, content and links under Workflow's evidence-use rule.
```

### 2.17 Bounded reading for every selected source

Target: `gateway/skill-service/skills/draft/SKILL.md`

Before:
```markdown
- A source without a summary (missing or waived): search its canonical text directly within a bounded range.
```

After:
```markdown
- Read canonical text in bounded ranges suited to the evidence needed for the requested part.
```

### 2.18 Positive use of summary facts

Target: `gateway/skill-service/skills/draft/SKILL.md`

Before:
```markdown
- Facts and figures may come from current summaries. Exact quotations require checked wording and source locations; search results alone do not support claims.
```

After:
```markdown
- If a current, relevant summary exists, its supported facts and figures may be reused under Workflow's evidence-use rule. Exact quotations require checked wording and source locations; search results alone do not support claims.
```

### 2.19 Selected medical-file activation

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
description: Organize medical evidence by user-chosen topics into a linked classification document, then summarize each topic in a separate summary document. Use under an approved medical task or when asked to organize or summarize medical evidence.
```

After:
```markdown
description: Organize a selected medical source scope by user-chosen topics into a linked classification document. Use when the user chooses medical-file organization; create an integrated topic summary when the user selects that output.
```

### 2.20 Separate selected outputs

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
## 1. Purpose and outputs

A disordered medical file is handled in two stages that produce two separate documents:

1. `work/MEDICAL_EVIDENCE.md` — the **classification document**: every document sorted under the user's chosen topics, with a clickable contents and a separate chronological summary of each document. Created during the approved medical task.
2. `work/MEDICAL_SUMMARY.md` — the **summary document**: an integrated account of each topic, built from the classification document. Created after classification unless the user asks otherwise (§7).

- Ask the user how to divide the material unless already specified; source summarization can continue meanwhile.
- The classification document is the medical-context output of source summarization: do not create an additional medical-context summary or section. Retain each source's `GENERAL_SUMMARY.md`.
- If a medical-context summary already exists, preserve it and add the classification document alongside it.
```

After:
```markdown
## 1. Purpose and outputs

Offer medical-file organization only when `medical.il-disability` is listed under Installed project capabilities in `.editorlm/PROJECT_MAP.md`, as the last option in Workflow's ordered choices.

1. `work/MEDICAL_EVIDENCE.md` — the **classification document**: every document in the selected scope sorted under the user's chosen topics, with clickable contents and a separate chronological summary of each document.
2. `work/MEDICAL_SUMMARY.md` — the **integrated summary document**, created when the user selects it through §7.

- Ask the user how to divide the material unless already specified: medical topics, impairments, a specified set of regulations or another grouping.
- Build classification entries from the approved source scope. If current source summaries exist, use their relevant content and links under Workflow's evidence-use rule.
- When source summarization is also selected, keep the detailed medical context in the classification document and link the source maps to it. Preserve existing source and context summaries.
```

### 2.21 Reciprocal links only for available artifacts

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
5. **Source summaries (hidden)** — one hidden comment per approved source that has an existing summary (a source not yet summarized or waived from summary gets none), `<!-- editorlm-source-summary: sources/<path> → ../.editorlm/knowledge/documents/<source-directory>/GENERAL_SUMMARY.md -->`, so the agent can reach each source summary for checking; the user sees no summary links, only the original links in the document summaries. Each source summary links back to this document.
```

After:
```markdown
5. **Source summaries (hidden)** — for each available source summary, keep one hidden comment, `<!-- editorlm-source-summary: sources/<path> → ../.editorlm/knowledge/documents/<source-directory>/GENERAL_SUMMARY.md -->`, for agent navigation. The user sees original links in the document entries. Add the reciprocal link when updating a source summary within its approved scope.
```

### 2.22 Classification work independent of summarization work

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
1. During approved medical source summarization, update the classification document alongside each summarized range, recording scope and progress under the `editorlm_check_references` contract.
```

After:
```markdown
1. Work through the approved source scope and update classification entries as each range is examined, recording scope and progress under the `editorlm_check_references` contract. If source summarization is also selected, coordinate the two outputs within their recorded scopes.
```

### 2.23 Retain existing coverage procedure with available aids

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
3. Before recording full coverage, reconcile entries, chronology and duplicates against the originals and the source summaries, and check contents-to-summary and summary-to-original links — once per completed scope, not after every save.
```

After:
```markdown
3. Before recording full coverage, reconcile entries, chronology and duplicates against the originals, using current source summaries when available, and check contents-to-entry and entry-to-original links — once per completed scope, not after every save.
```

### 2.24 Selected output authorization

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
- Medical processing approval covers the classification document, including its document summaries, for the approved sources, and the summary document that follows it. An argument requires its own request.
```

After:
```markdown
- Approval to classify covers the classification document and its individual document summaries for the selected sources. An integrated medical summary and an argument follow their own selected scope; reuse approval when the user's request already includes those outputs.
```

### 2.25 Summary by selection

Target: `gateway/skill-service/skills/medical-evidence-classification/SKILL.md`

Before:
```markdown
## 7. Summary document

- After classification of the approved scope is complete, create `work/MEDICAL_SUMMARY.md` unless the user asked otherwise. On an explicit request it may be written earlier, from the evidence already checked.
- Before creating or updating it, load `medical.topic-summary`; it holds the summary document's structure and rules.
```

After:
```markdown
## 7. Summary document

- When the user selects an integrated medical summary, create or update `work/MEDICAL_SUMMARY.md` within that scope. Reuse a matching existing approval. An explicit request may use evidence already checked while other classification work remains incomplete.
- Before creating or updating it, load `medical.topic-summary`; it holds the summary document's structure and rules. When the Project Subject or request includes statutory assessment, also load the declared `medical.regulation-matching` reference before provision matching or dependency checks.
- After completing the selected output, continue already requested work or offer the next useful action through Workflow's ordered choices.
```

### 2.26 Direct argument activation

Target: `gateway/skill-service/skills/medical-committee-argument/SKILL.md`

Before:
```markdown
description: Write a concise medical-committee or insurance argument from the existing medical summary. Use for committee arguments, medical claims or assessment submissions.
```

After:
```markdown
description: Write a concise medical-committee or insurance argument from the user's request and source evidence, using current medical summaries or classification when available. Use for committee arguments, medical claims or assessment submissions.
```

### 2.27 Argument evidence inputs

Target: `gateway/skill-service/skills/medical-committee-argument/SKILL.md`

Before:
```markdown
Use `work/MEDICAL_SUMMARY.md` as correct, retaining its structure, findings, provision matches, links and currency warning. Preserve uncertainty and chronology; undated findings do not establish persistence. If absent, offer to prepare it through `editorlm-medical-evidence-classification`. Flag known changes affecting its conclusions. Check originals only for implausible content or at the user's request; load `shared.source-references` then, or to look up a missing original link without rechecking the source.
```

After:
```markdown
Use the user's request and relevant current source evidence to develop the argument. Load `editorlm-corpus` to locate sources; use bounded canonical reads and semantic retrieval within the selected scope. If a current medical summary or classification exists, use its relevant structure, findings, provision matches and links under Workflow's evidence-use rule. Preserve uncertainty, chronology and any currency warning; undated findings do not establish persistence. Flag known changes affecting the conclusions. Load `shared.source-references` before creating or changing citations, checking original passages or looking up an original link.
```

### 2.28 Plan evidence inputs

Target: `gateway/skill-service/skills/medical-committee-argument/SKILL.md`

Before:
```markdown
Before writing the argument, load `editorlm-plan` and create `work/<document-id>.PLAN.md` from the existing medical summary and the user's request.
```

After:
```markdown
Before writing the argument, load `editorlm-plan` and create `work/<document-id>.PLAN.md` from the user's request and located evidence, using relevant current medical artifacts when available.
```

### 2.29 Load the shared regulation procedure for direct writing

Target: `gateway/skill-service/skills/medical-committee-argument/SKILL.md`

Before:
```markdown
Differences from the summary:
```

After:
```markdown
## Regulation matching

When the Project Subject or request includes statutory assessment, load the declared `medical.regulation-matching` reference before matching provisions or checking their relationships. Apply it to the requested argument, using current verified matches in available medical documents.

## Argument emphasis
```

### 2.30 Argument inputs: Add a lower section

Target: `gateway/skill-service/skills/medical-committee-argument/SKILL.md`

Before:
```markdown
- Add a lower section listing documents indicating lower disability, with existing links and implications.
```

After:
```markdown
- Add a lower section listing documents indicating lower disability, with original links and implications.
```

### 2.31 Argument inputs: Focus

Target: `gateway/skill-service/skills/medical-committee-argument/SKILL.md`

Before:
```markdown
- Focus existing gaps on documents and examinations needed for full recognition, reusing the summary and any `work/EVIDENCE_GAPS.md` without repeating the assessment or creating another gap document.
```

After:
```markdown
- Focus material gaps on documents and examinations needed for full recognition. If current medical documents or `work/EVIDENCE_GAPS.md` contain relevant findings, reuse them under Workflow's evidence-use rule without repeating an assessment or creating another gap document.
```

### 2.32 Selected integrated-summary output

Target: `gateway/skill-service/skills/medical-evidence-classification/references/topic-summary.md`

Before:
```markdown
- Create `work/MEDICAL_SUMMARY.md`: an integrated medical summary of each topic in the parent document, `work/MEDICAL_EVIDENCE.md`.
```

After:
```markdown
- When the user selects this output, create or update `work/MEDICAL_SUMMARY.md`: an integrated medical summary of each topic in the parent document, `work/MEDICAL_EVIDENCE.md`.
```

### 2.33 Use available medical navigation

Target: `gateway/skill-service/skills/evidence-assessment/references/medical-evidence-gaps.md`

Before:
```markdown
- Use existing `work/MEDICAL_EVIDENCE.md` and `work/MEDICAL_SUMMARY.md` for navigation, including the summary's topic-level gaps and proposed examinations.
```

After:
```markdown
- If `work/MEDICAL_EVIDENCE.md` or `work/MEDICAL_SUMMARY.md` exists and is relevant, use its findings, topic-level gaps and proposed examinations for navigation.
```

### 2.34 Reuse available provision matches

Target: `gateway/skill-service/skills/evidence-assessment/references/medical-evidence-gaps.md`

Before:
```markdown
- Provision lookup: `search_impairment_schedule`; reuse the medical summary's verified matches and give any new match its own candidate verified against the full section and original wording.
```

After:
```markdown
- Provision lookup: `search_impairment_schedule`; if a current medical summary contains verified matches, reuse them. Verify each new candidate against the full section and original wording.
```

### 2.35 Resume the selected action after source completion

Target: `gateway/skill-service/shared-references/resolve-unclear-sources.md`

Before:
```markdown
7. Resume the approved Source Processing scope. When its text and coverage are current, continue to Source Summary. Ask only for the marked completion or clearer original; do not report a deferred or unresolved item as complete.
```

After:
```markdown
7. Resume the approved Source Processing scope and its selected-action handoff. Ask only for the marked completion or clearer original; do not report a deferred or unresolved item as complete.
```

### 2.36 Move topic-summary lookup to the shared reference

Target: `gateway/skill-service/skills/medical-evidence-classification/references/topic-summary.md`

Before:
```markdown
## 4. Regulation lookup

When the Project Subject or request includes statutory assessment, match provisions with `search_impairment_schedule`; keep the parent's grouping and reuse its current verified matches. Give each documented impairment its own candidate provision, never merge separate impairments, and mark an impairment without a candidate **to complete**. Verify a candidate against its full section and original wording, quote legal wording only from the returned source text, and link the provision only with the link the lookup returns. When structured lookup is empty or ambiguous, use `semantic_search_sources` scoped to the registered regulations copy as navigation and verify the candidate the same way. The schedule of the National Insurance work-injury regulations also applies in income-tax and general-disability medical committees; for Ministry of Defense work, label it an analogy unless a dedicated schedule exists. Keep the exact `provision_id` in a hidden Markdown comment beside the provision link so the match can be refreshed; the visible label is the readable provision path only.

### Dependencies and alternatives

- Check the full provisions and their cross-references for dependencies and alternatives. For each relationship, state its condition, the related impairment and any required percentage or threshold, and what is established or still missing. Do not treat alternative provisions as automatically cumulative.
- Relationship rules may come from the regulations or the user. Cite the original regulation when checked; attribute a user-supplied rule to the user and mark it unverified until checked against the original. Preserve unresolved discrepancies.
- In each affected topic, link to the related topic or subsection using its actual anchor in this summary. If the related discussion is missing, record the gap instead of inventing a link.
```

After:
```markdown
## 4. Regulation lookup

When the Project Subject or request includes statutory assessment, load `medical.regulation-matching` through the declaring Medical Evidence Classification core and follow it. Keep the parent's topic grouping and order; use this summary's actual topic anchors for related-topic links.
```

## 3. New shared regulation reference

Create `gateway/skill-service/shared-references/medical-regulation-matching.md` with exactly the following body. This file is a proposed implementation artifact; it is not created by writing this specification. The two consumers use this one body instead of retaining their own copies.

```markdown
# Medical regulation matching

Use when the Project Subject or current request includes statutory assessment. Apply the procedure to the current document and its requested grouping.

## Provision lookup

Match provisions with `search_impairment_schedule`; reuse current verified matches in available medical documents. Give each documented impairment its own candidate provision, never merge separate impairments, and mark an impairment without a candidate **to complete**. Verify a candidate against its full section and original wording, quote legal wording only from the returned source text, and link the provision only with the link the lookup returns.

When structured lookup is empty or ambiguous, check the registered regulations copy's current canonical text and selected index readiness, use `semantic_search_sources` scoped to that copy as navigation, and verify the candidate the same way. If the applicable source or lookup is unavailable, report the matching limitation and continue supported work within the approved scope.

The schedule of the National Insurance work-injury regulations also applies in income-tax and general-disability medical committees; for Ministry of Defense work, label it an analogy unless a dedicated schedule exists. Keep the exact `provision_id` in a hidden Markdown comment beside the provision link so the match can be refreshed; the visible label is the readable provision path only.

## Dependencies and alternatives

- Check the full provisions and their cross-references for dependencies and alternatives. For each relationship, state its condition, the related impairment and any required percentage or threshold, and what is established or still missing. Do not treat alternative provisions as automatically cumulative.
- Relationship rules may come from the regulations or the user. Cite the original regulation when checked; attribute a user-supplied rule to the user and mark it unverified until checked against the original. Preserve unresolved discrepancies.
- Link related discussions using actual anchors in the current document. If a related discussion is missing, record the gap instead of inventing a link.
```

Register this exact entry under `references` in `gateway/skill-service/manifest.json`:

```json
"medical.regulation-matching": {
  "file": "shared-references/medical-regulation-matching.md",
  "capability": "medical.il-disability"
}
```

Add this property under both `skills.editorlm-medical-evidence-classification.references` and `skills.editorlm-medical-committee-argument.references`:

```json
"medical.regulation-matching": "Required when the Project Subject or request includes statutory assessment, before provision matching or dependency checks. Medical Evidence Classification loads it for the selected integrated medical summary; Medical Committee Argument loads it for the argument."
```

## 4. Existing manifest reference-trigger wording

Target: `gateway/skill-service/manifest.json`.

Replace the string value at each of these existing JSON property paths:
- `skills.editorlm-corpus.references.shared.source-references`
- `skills.editorlm-document-review.references.shared.source-references`
- `skills.editorlm-draft.references.shared.source-references`
- `skills.editorlm-evidence-assessment.references.shared.source-references`
- `skills.editorlm-evidence-packet.references.shared.source-references`
- `skills.editorlm-finalize.references.shared.source-references`
- `skills.editorlm-medical-committee-argument.references.shared.source-references`
- `skills.editorlm-medical-evidence-classification.references.shared.source-references`
- `skills.editorlm-plan.references.shared.source-references`

Before:
```text
Required before the consumer creates, revises, reviews, reports, or delivers cited material; for Corpus, before original-link lookup or cited findings, not ordinary navigation or state inspection; for Medical Committee Argument, only when checking originals because content is implausible or the user requests it, or to look up a missing original link, not when reusing summary findings and links; for Draft, when creating or changing citations; for Evidence Packet, before creating or revising linked contents; for Plan, only when it records citations, versions, or user-facing source links.
```

After:
```text
Required before the consumer creates, revises, reviews, reports, or delivers cited material; for Corpus, before original-link lookup or cited findings, not ordinary navigation or state inspection; for Medical Committee Argument, before creating or changing citations, checking original passages, or looking up an original link; for Draft, when creating or changing citations; for Evidence Packet, before creating or revising linked contents; for Plan, only when it records citations, versions, or user-facing source links.
```

Add only the shared reference and declarations in section 3; retain existing reference IDs and capability ownership. No skill is added. At implementation, bump the workflow and changed core versions, all affected consuming-core versions for changed shared references/declarations, and the catalog revision under the established release contract. Derive version numbers from the then-current manifest; do not overwrite later releases with the baseline numbers above. Keep local activation-envelope descriptions synchronized with approved core descriptions through the existing managed-asset process.

## 5. Skills without text changes

| Skill | Change |
| --- | --- |
| `project-subject/SKILL.md` | Unchanged. |
| `plan/SKILL.md` | Unchanged. |
| `document-review/SKILL.md` | Unchanged. |
| `finalize/SKILL.md` | Unchanged. |
| `evidence-packet/SKILL.md` | Unchanged. |
| `source-acquisition/SKILL.md` | Unchanged. |

## 6. References without text changes

| Reference | Change |
| --- | --- |
| `shared.source-references` | Unchanged. |
| `handwriting.transcription` | Unchanged. |
| `shared.hebrew` | Unchanged. |
| `finalize.docx-templates` | Unchanged. |

## 7. Verification for implementation

- Match every Before block uniquely against the baseline or reconcile a later change explicitly. Apply the replacements in memory and inspect the resulting whole files before publication.
- Verify all 14 cores are accounted for, reference declarations match their consumers and unchanged skill bodies stay unchanged.
- Check the ordered choices: document, internal hidden summaries, then medical file only when the project records the installed medical capability. A clear request goes directly to its selected route.
- Check that the source-summary and medical-summary handoffs follow recorded selection, existing summaries remain reusable, and unresolved-source completion resumes the selected action.
- Exercise direct writing and selected summaries under Correction 10's acceptance scope, preserving the existing Plan, review, citation and source-review contracts.
- Check that both medical consumers load `medical.regulation-matching` under their declaring core and that its lookup body exists in one shared file only.

Implementation and verification evidence are recorded separately in [10B](10B_Implementation_Verification.md).
