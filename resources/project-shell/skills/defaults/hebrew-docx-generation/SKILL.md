---
name: hebrew-docx-generation
description: Create Hebrew or mixed Hebrew/English DOCX content with reliable bidi text and native Word lists.
---

# Hebrew DOCX Generation

Read and follow the shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS.md`.

## Activation

For Hebrew or mixed Hebrew/English DOCX work, follow Finalize and its template reference as the single source for template and styling rules. Import `.editorlm/tools/build_hebrew_docx.py` through EditorLM's private Python runtime and route every inserted paragraph through `add_paragraph` or `write_paragraph`.

Run `validate_filename_fields` before writing. Prefer `add_markdown` for Markdown without inline emphasis, code, or links. It maps headings and native lists, verifies the text, and rejects unsupported inline markup rather than emitting visible markers. Otherwise use a template-aware writer with existing character styles. Never type literal bullet or number prefixes or create abstract numbering.

The tool strips bidi marks, creates directional runs, and sets paragraph direction from actual Hebrew-character presence. Its only permitted OOXML additions are direction/language metadata, native-list references, and new `w:num` instances pointing to an existing template `abstractNum`. After saving, run `validate_structure(template_path, output_path)`, then complete Finalize visual QA.

