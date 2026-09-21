# Project Map

## Project direction

- [Project Subject]({{PROJECT_SUBJECT_LINK}}) — compact directional context for source processing and summaries.
- [Project settings](PROJECT_SETTINGS.md) — conversation language, artifact language, and layout compatibility values.

## Sources and processed knowledge

- [Original sources](../sources/)
- [Excluded documents](../sources/excluded/) — deliberately outside the active corpus
- [Source registry](state/source-registry.json) — registered-file status and metadata
- [Corpus map](knowledge/corpus/CORPUS_MAP.md) — exact processing status and links to knowledge artifacts
- [Work log](WORK_LOG.md) — concise handoff and audit record

## Work

- Plans: `work/<document-id>.PLAN.md` — for requested planning or before drafting (review may be waived under Draft); each names its target document.
- [Starter documents]({{STARTER_LINK}}) — protected starting documents; not evidence
- [Examples]({{EXAMPLES_LINK}}) — result examples; not evidence
- [User templates]({{USER_TEMPLATES_LINK}}) — user-owned formatting templates; not evidence
- [Work]({{WORK_LINK}}) — user-facing editable and generated documents
- Verification: `work/<document-id>.VERIFICATION.md` — only for a requested full review.
- `{{MEDICAL_EVIDENCE_INDEX}}` — visible medical evidence index, created on first approved medical use; classification owns scope and coverage.
- `work/MEDICAL_SUMMARY.md` — combined medical summary by topic, created after approved classification unless the user requests otherwise. Use current supported passages, qualify material gaps, and preserve the approved scope and truthful coverage status.
- [Evidence gaps]({{EVIDENCE_GAPS_LINK}}) — created when assessment identifies material gaps; contains open gaps only
- [Unclear source pages]({{UNREADABLE_PAGES_LINK}}) — created for unresolved source material
- [Built-in document templates](templates/defaults/) — EditorLM-managed formatting templates

## Skills

- Native EditorLM skill envelopes — separate hidden discovery metadata under `.agents/skills/` and `.claude/skills/`; each managed workflow loads its complete authenticated instructions through `get_skill`, with declared references requested separately through `get_skill_reference`
- [User skills](../user%20Skills/) — visible, preserved user-created skills; EditorLM creates separate native discovery stubs for each selected agent, and relevant user procedures take precedence over overlapping defaults

## Evidence rule

Use material under `sources/` as evidence except the direct starter, examples, templates, and excluded subtrees. Documents in `sources/excluded/` are not processed or indexed; move them to an ordinary source folder before including them as evidence.
