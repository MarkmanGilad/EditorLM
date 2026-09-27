# Topic summary document

## 1. Purpose and output

- When the user selects this output, create or update the configured `Medical summary` path: an integrated medical summary of each topic in the parent document, the configured `Medical evidence` path.
- Keep the parent's topic division and order. Summarize the evidence, missing evidence and proposed examinations under each topic. Add relevant regulations only when the Project Subject or request includes statutory assessment.

## 2. Document structure

1. **Title:** identifies the medical summary and follows the parent's subject.
2. **Contents:** clickable list of the topics, in the parent's order, linking to their summaries.
3. **Topics:** one section per parent topic, using its heading and stable anchor, with the content below and a link back to that topic in the parent.

## 3. Each topic's summary

| Content | What to include |
| --- | --- |
| Medical summary | An integrated account of the condition, course, tests, measurements, treatment and response, function, contrary evidence and uncertainty. Summarize across documents instead of repeating their individual entries. |
| Relevant regulations | When the Project Subject or request includes statutory assessment, identify the matching provision, link to its original wording and compare its conditions and severity levels with the evidence. |
| Related impairments and provisions | State dependencies, alternatives or restrictions on combining provisions, including any dependence on another impairment's assessed percentage. Explain the effect on this topic and link to the related discussion within this summary. |
| Missing evidence | The material finding or document that is missing, why it matters and the provision it relates to when applicable. Distinguish a missing report from an examination not performed. |
| Proposed examinations | Targeted examinations that could clarify severity and support full recognition of the documented impairments; explain what each would establish. Distinguish explicit regulatory requirements from medical recommendations. |
| References | Direct citations and clickable links to the original passages supporting the summary. The link to the parent provides navigation, not evidence. |

Omit inapplicable fields. Attribute documented diagnoses and previously determined percentages to their authors and sources; do not infer a diagnosis, percentage or entitlement independently.

## 4. Regulation lookup

When the Project Subject or request includes statutory assessment, load `medical.regulation-matching` through the declaring Medical Evidence Classification core and follow it. Keep the parent's topic grouping and order; use this summary's actual topic anchors for related-topic links.

## 5. Writing and updates

- Normally write after classification; on an explicit request, use already checked evidence earlier. State material gaps, qualify affected conclusions and never present partial coverage as full.
- This summary owns the gaps and proposed examinations for each topic. If the configured `Evidence gaps` path exists, use its relevant findings and link to them; otherwise record the gaps directly under the topic. Writing the summary does not create or update a separate gap document. A detailed evidence assessment remains a separate requested action.
- Load `shared.source-references` before writing. Check claims against originals where Workflow's summary-reuse rule requires it. Existing medical documents are not updated automatically.
- Record only the cited source versions through `editorlm-source-versions`. Do not copy the parent's approved-source scope, source-summary comments or classification progress/completion markers.
- A change in the parent does not update the summary by itself: refresh affected topics, including topics whose conclusions depend on them, or report that the summary may be out of date.
- Open the document for review and report its filename and folder.
