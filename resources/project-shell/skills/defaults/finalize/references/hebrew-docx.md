# Hebrew DOCX

Use this reference for Hebrew or mixed Hebrew/English DOCX output after Finalize selects the template and output path.

Import `.editorlm/tools/build_hebrew_docx.py` through EditorLM's private Python runtime. Run `validate_filename_fields` before writing, and route every inserted paragraph through `add_paragraph` or `write_paragraph`. Use `add_markdown` only for Markdown without inline emphasis, code, or links.

Do not type literal bullet or number prefixes or create abstract numbering. The tool supplies directional runs, native lists, and language metadata; it may add only bidi/language metadata, list references, and list instances based on existing template numbering.

After saving, run `validate_structure(template_path, output_path)`, then complete Finalize visual QA.
