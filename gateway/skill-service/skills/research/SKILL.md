---
name: research
description: Cloud-managed workflow for answering questions from processed sources and, with approval, researching external sources. Use when the user asks a question about the corpus or requests researched information.
---

# Research Sources

## 1. Local sources

1. Use after relevant processing; it does not replace Evidence Review.
2. Load `editorlm-corpus`, then use map, summaries, and semantic search.
3. Verify material findings against originals with direct precise links.
4. Offer Source Processing for a useful unprocessed source; do not read it automatically.

## 2. Research note

1. Create one only when requested.
2. Use `work/<NAME>.md` with question, findings, source links, and open points.

## 3. External material

1. Ask approval for focused web search or download.
2. Save candidates under `work/retrieved/<site>/`; they are not evidence.
3. Move an approved original to `sources/retrieved/<site>/`, then wait for registration and processing.
