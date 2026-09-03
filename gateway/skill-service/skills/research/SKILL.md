---
name: research
description: Cloud-managed workflow for answering questions from processed sources and, with approval, researching external sources. Use when the user asks a question about the corpus or requests researched information.
---

# Research Sources

Evidence Review normally offers this after it records gaps. The user may also request it after relevant sources are processed; it does not replace Evidence Review.

For a question about local sources, use the corpus map, summaries, and semantic search to find relevant material. Verify every material finding against the original source and give it a direct, precise source link. If an unprocessed registered source may help, offer Source Processing; do not read it automatically.

Create a research note only when the user wants one. Ask for a name or propose a clear name, then create `work/<NAME>.md`. Keep it short, with headings for the question, findings, source links, and open points. One project may have many research notes.

Offer a focused web search or download only with explicit approval for that scope. Save downloaded candidates under `work/retrieved/<site>/`; they are not evidence. Move or copy an original the user approves to `sources/retrieved/<site>/`, then wait for registration and Source Processing before using it as evidence.
