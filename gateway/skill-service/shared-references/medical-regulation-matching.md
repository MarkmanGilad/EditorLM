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
