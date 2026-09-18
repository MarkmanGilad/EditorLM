# Hebrew DOCX

- Prepare `.delivery.md` with converted citations only for managed creation from Markdown. Existing DOCX output from another available generator does not require a Markdown copy.


Use this reference for Hebrew or mixed Hebrew/English DOCX output after Finalize selects the template and output path.

For managed creation, use `editorlm_finalize_word` with the selected template. The active creation route adapts its private converter output to existing template styles, directional runs, native lists and language metadata, then validates before publication. Do not import or call internal managed modules directly. Another available generator may create the DOCX using the same guarantees; submit that existing DOCX with `render_only: true` and the selected template for read-only validation and rendering.

Do not type literal bullet or number prefixes or create abstract numbering. Every generator must use directional runs, native lists and language metadata; permitted changes are bidi/language metadata, list references and list instances based on existing template numbering. An unsupported template requirement must remain explicit rather than be silently substituted.

After saving, complete Finalize visual QA.
