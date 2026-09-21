# Proposed reference catalog for Chapter 06

Each identifier is immutable for a reference body and is requested after the MCP server has bound the selected core. Every `Reference file` path below is relative to this replacement set's root. A request may name one or several declared IDs; every returned reference remains a separately identified full unit with its own `sha256` and its binding to the loaded core version—references have no independent version. Every approved reference is validated to fit well below the single-response budget before release. `required` means the agent must load the entire reference before taking the named dependent action. `conditional` means it is loaded only when the stated condition is true. The service rejects an unknown identifier, a reference not declared by the selected core, a missing core binding, a stale binding or a missing capability, with the applicable recovery action. If the explicit list exceeds the response budget, 06A returns only whole references and `remaining_reference_ids`; the agent requests those IDs explicitly in a new call. It never splits a reference.

| ID | Reference file | Consumers | Loading condition |
| --- | --- | --- | --- |
| `source.resolve-unclear` | `shared-references/resolve-unclear-sources.md` | source-processing, source-summary | Required only when a current item cannot be completed from original evidence and needs a focused user completion or clearer original. |
| `handwriting.transcription` | `shared-references/handwriting-transcription.md` | source-processing, document-review | Required before transcribing or leaving handwriting unresolved. |
| `evidence.medical-gaps` | `skills/evidence-assessment/references/medical-evidence-gaps.md` | evidence-assessment | Required when assessing gaps in medical documents. Apply its checks according to the Project Subject and current task. Missing cited legal sources follow the core's general materiality rule. |
| `medical.topic-summary` | `skills/medical-evidence-classification/references/topic-summary.md` | medical-evidence-classification | Required before creating or updating the summary document `work/MEDICAL_SUMMARY.md`; never for the classification stage itself. |
| `finalize.docx-templates` | `skills/finalize/references/docx-templates.md` | finalize | Required before DOCX generation, template selection, or DOCX validation; includes a conditional Hebrew/mixed-direction section. |
| `shared.hebrew` | `shared-references/hebrew-html.md` | finalize, draft | Required for Hebrew or mixed-direction Markdown in Draft and HTML/PDF creation or validation in Finalize. |
| `shared.source-references` | `shared-references/source-references.md` | corpus, plan, draft, document-review, finalize, evidence-assessment, evidence-packet, medical-evidence-classification, medical-committee-argument | Required before the consumer creates, revises, reviews, reports, or delivers cited material; for Corpus, before cited findings, not ordinary navigation or state inspection; for Medical Committee Argument, only when checking originals because content is implausible or the user requests it, not when reusing summary findings and links; for Draft, when creating or changing citations; for Evidence Packet, before creating or revising linked contents; for Plan, only when it records citations, versions, or user-facing source links. |

## Removed former reference

`medical.impairment-schedule` has no successor reference or skill. Do not request it. Its tool-contract content belongs to the `search_impairment_schedule` MCP description (06B lists the required `source_link` and parent-section additions); the agent's matching rules and committee applicability are in `medical.topic-summary`; the registered-copy identity check for regulation RAG is in `shared.source-references`.

## Withdrawn pending reassessment

These identifiers are not declared by any active core and must not be returned by `get_skill_reference`. Their unchanged source documents are held only for the Chapter 06 review.

| ID | Held file | Reason |
| --- | --- | --- |
| `source.convertible` | `skills/temporary/source-processing-references/convertible-sources.md` | Automatic conversion and the Chapter 05 coverage topic now supply its route. |
| `source.visual` | `skills/temporary/source-processing-references/visual-sources.md` | The Source Processing skill and MCP review contracts supply its route. |
| `source.docx` | `skills/temporary/source-processing-references/docx-sources.md` | MCP rendering and review contracts supply its route. |
| `source.xlsx` | `skills/temporary/source-processing-references/xlsx-sources.md` | MCP rendering and review contracts supply its route. |
| `source.pptx` | `skills/temporary/source-processing-references/pptx-sources.md` | Its unique handling is retained in Source Processing. |
| `source.notebook` | `skills/temporary/source-processing-references/notebook-sources.md` | Its unique Colab acquisition rule is retained in the standalone `source-acquisition` skill; Source Processing retains the no-execution rule. The held file's old missing-skill blocker is superseded by the shared Workflow fallback. |

The future manifest must encode this table as data adjacent to each skill record; prose in this file is not a runtime fallback. A core may name only declared IDs. A reference has one canonical content file even when multiple cores declare it.

When a loaded reference requires another reference, it names that declared ID as `load <reference-id>`; this is an explicit dependent request through `get_skill_reference`, never a file-path link. The dependent ID must be declared by the same loaded core and satisfy its catalog condition.
