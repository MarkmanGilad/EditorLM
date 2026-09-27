# Medical Evidence Gaps

Apply the core's materiality rules and gap-document format.

## Navigation and output

- If the configured `Medical evidence` path or the configured `Medical summary` path exists and is relevant, use its findings, topic-level gaps and proposed examinations for navigation.
- Check material conclusions against the original sources.
- Group gaps by impairment, reusing its stable index ID when available.

## Missing referenced evidence

- Include the general evidence gaps identified by the core.
- Flag references to examinations or reports absent from the corpus, such as a mentioned CT whose report is missing.

## Outdated examinations

- Use one year before today as the threshold for checking examination currency.
- Use the examination date, not the date of a later document that quotes it.
- Apply judgment before flagging an update: a fracture documented as healed does not by itself justify repeat testing.

## Additional examinations to clarify severity

- Use general medical knowledge to identify additional examinations that could clarify the impairment's severity.
- Explain what missing finding each proposed examination would establish and why it matters.

## Missing evidence under disability rules

- Check the applicable law or regulations for the evidence needed to establish disability and its degree.
- Compare those requirements with the patient's existing evidence.
- State each missing finding or document with a link to the relevant provision.
- If provision lookup is unavailable:

  - Continue the other gap checks.
  - In the gap document, note separately that the disability-rules check was not performed and why.
  - If there is no gap document and no material gaps warrant one, report the limitation in chat.

## Related guidance

- Provision lookup: `search_impairment_schedule`; if a current medical summary contains verified matches, reuse them. Verify each new candidate against the full section and original wording.
- Required documents by impairment — future reference (to be added).
