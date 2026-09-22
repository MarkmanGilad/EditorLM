# Topic summary document

## 1. Purpose and output

- Create `work/MEDICAL_SUMMARY.md`: an integrated medical summary of each topic in the parent document, `work/MEDICAL_EVIDENCE.md`.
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

When the Project Subject or request includes statutory assessment, match provisions with `search_impairment_schedule`; keep the parent's grouping and reuse its current verified matches. Give each documented impairment its own candidate provision, never merge separate impairments, and mark an impairment without a candidate **to complete**. Verify a candidate against its full section and original wording, quote legal wording only from the returned source text, and link the provision only with the link the lookup returns. When structured lookup is empty or ambiguous, use `semantic_search_sources` scoped to the registered regulations copy as navigation and verify the candidate the same way. The schedule of the National Insurance work-injury regulations also applies in income-tax and general-disability medical committees; for Ministry of Defense work, label it an analogy unless a dedicated schedule exists. Keep the exact `provision_id` in a hidden Markdown comment beside the provision link so the match can be refreshed; the visible label is the readable provision path only.

### Dependencies and alternatives

- Check the full provisions and their cross-references for dependencies and alternatives. For each relationship, state its condition, the related impairment and any required percentage or threshold, and what is established or still missing. Do not treat alternative provisions as automatically cumulative.
- Relationship rules may come from the regulations or the user. Cite the original regulation when checked; attribute a user-supplied rule to the user and mark it unverified until checked against the original. Preserve unresolved discrepancies.
- In each affected topic, link to the related topic or subsection using its actual anchor in this summary. If the related discussion is missing, record the gap instead of inventing a link.

## 5. Writing and updates

- Normally write after classification; on an explicit request, use already checked evidence earlier. State material gaps, qualify affected conclusions and never present partial coverage as full.
- This summary owns the gaps and proposed examinations for each topic. If `work/EVIDENCE_GAPS.md` exists, use its relevant findings and link to them; otherwise record the gaps directly under the topic. Writing the summary does not create or update a separate gap document. A detailed evidence assessment remains a separate requested action.
- Load `shared.source-references` before writing. Check claims against originals where Workflow's summary-reuse rule requires it. Existing medical documents are not updated automatically.
- Record only the cited source versions through `editorlm-source-versions`. Do not copy the parent's approved-source scope, source-summary comments or classification progress/completion markers.
- A change in the parent does not update the summary by itself: refresh affected topics, including topics whose conclusions depend on them, or report that the summary may be out of date.
- Open the document for review and report its filename and folder.
