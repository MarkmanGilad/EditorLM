# Exceptionally Long Sources

Use source byte size only as a preliminary signal. Prefer recorded character, line, and estimated-token counts; measure the readable file locally if older records lack them. About 25,000 readable tokens is the default decomposition point, adjusted for structure and task.

Do not read or summarize the whole source first. Inspect its table of contents, headings, location map, and selected ranges incrementally. Codex chooses coherent boundaries—prefer chapters or headings, then pages, slides, paragraphs, sheets, tables, or row ranges. Aim for 5,000–10,000 tokens per section and stay below about 15,000 when a natural boundary permits.

Create exact physical section files under `.editorlm/processed/<source-id>/sections/` plus `.editorlm/processed/<source-id>/DOCUMENT_MAP.md`. Copy ordered, non-overlapping canonical text without rewriting it. Verify complete coverage with no omission or duplicated overlap, and record original locations. Sections remain children of one registered source and never become corpus sources.

Summarize one section at a time, then synthesize document-level `GENERAL_SUMMARY.md` and `ACTIVE_CONTEXT_SUMMARY.md`. Add concise routing descriptions to the document map only after reading each section.

