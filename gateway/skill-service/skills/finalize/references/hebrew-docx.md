# Hebrew DOCX

- Prepare `.delivery.md` with converted citations using the shared Working references and delivery rules before production.


Use this reference for Hebrew or mixed Hebrew/English DOCX output after Finalize selects the template and output path.

Use `editorlm_finalize_word` with the selected managed template. The tool invokes the internal Hebrew renderer, validates filename fields and document structure, and applies directional runs, native lists, and language metadata. Do not import or call the renderer directly.

Do not type literal bullet or number prefixes or create abstract numbering. The tool supplies directional runs, native lists, and language metadata; it may add only bidi/language metadata, list references, and list instances based on existing template numbering.

After saving, complete Finalize visual QA.
