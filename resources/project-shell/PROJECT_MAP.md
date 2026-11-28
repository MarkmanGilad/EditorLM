# Project Map

## Project configuration

- [Project settings](PROJECT_SETTINGS.md) — conversation language, artifact language, and layout compatibility values.

## Sources and processed knowledge

- [Original sources](../sources/)
- [Excluded documents](../sources/excluded/) — deliberately outside the active corpus
- [Source registry](state/source-registry.json) — registered-file status and metadata
- [Corpus map](knowledge/corpus/CORPUS_MAP.md) — exact processing status and links to knowledge artifacts
- [Work log](WORK_LOG.md) — concise handoff and audit record

## Work

- Plans: `{{PLAN_PATH}}` — only for explicitly requested or approved planning; optional for drafting; each names its target document.
- [Starter documents]({{STARTER_LINK}}) — protected starting documents; not evidence
- [Examples]({{EXAMPLES_LINK}}) — result examples; not evidence
- [User templates]({{USER_TEMPLATES_LINK}}) — user-owned formatting templates; not evidence
- [Work]({{WORK_LINK}}) — user-facing editable and generated documents
- [Working document register](state/work-documents.json) lists their project-relative paths. For a live list, call `editorlm_project_status` with `work_documents_only: true`. Use native file tools to read the selected document.
- Verification: `{{VERIFICATION_PATH}}` — only for a requested full review.
- `{{MEDICAL_EVIDENCE_INDEX}}` — visible medical evidence index, created on first approved medical use; classification owns scope and coverage.
- `{{MEDICAL_SUMMARY_PATH}}` — combined medical summary by topic, created after approved classification unless the user requests otherwise. Use current supported passages, qualify material gaps, and preserve the approved scope and truthful coverage status.
- [Evidence gaps]({{EVIDENCE_GAPS_LINK}}) — created when assessment identifies material gaps; contains open gaps only
- [Unclear source pages]({{UNREADABLE_PAGES_LINK}}) — created for unresolved source material
- [Built-in document templates](templates/defaults/) — EditorLM-managed formatting templates

## Skills

- Native EditorLM skill envelopes — separate hidden discovery metadata under `.agents/skills/` and `.claude/skills/`; each managed workflow loads its complete authenticated instructions through `get_skill`, with declared references requested separately through `get_skill_reference`
- [User skills](../user%20Skills/) — visible, preserved user-created skills; EditorLM creates separate native discovery stubs for each selected agent, and relevant user procedures take precedence over overlapping defaults

## Evidence rule

Use material under `sources/` as evidence except the direct starter, examples, templates, and excluded subtrees. Documents in `sources/excluded/` are not processed or indexed; move them to an ordinary source folder before including them as evidence. A recording's evidence is its active transcript; the editable copy is in `work/transcripts/`, and comparison transcripts in `work/transcripts/compare/` are not evidence.
