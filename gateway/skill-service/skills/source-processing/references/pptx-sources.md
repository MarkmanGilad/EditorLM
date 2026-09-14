# PPTX Sources

- Extract approved PPTX sources with `editorlm_extract_source`; retain slide locations and distinguish speaker notes from slide text.
- The managed visual-review route is not yet available for PPTX. Report processing as partial; text extraction alone does not establish visual coverage. Do not report `complete: true` or embed the presentation as a completed source.
- An existing `complete` status does not establish PPTX visual coverage. Explain this limitation before using the presentation for writing; do not claim that it passed visual review.
- Continue supported extraction and summarization within the approved scope, with the missing visual coverage explicit.
- Preserve originals. Do not invent viewing parameters, run rendering scripts, install software or require manual PDF conversion. Completing visual processing requires an EditorLM product update.
