---
name: research
description: Cloud-managed workflow for answering questions from processed sources and, with approval, researching external sources. Use when the user asks a question about the corpus or requests researched information.
---

# Research Sources

- Follow [Working references and delivery](../draft/references/source-references.md).

## 1. Local sources

1. Answer the requested question from the relevant processed sources; no separate gap review is required.
2. Load `editorlm-corpus`; choose how to find and read relevant sources under Working references and delivery, following Corpus Map's Summary policy for waived laws/regulations.
3. Verify material findings against originals with direct precise links.
4. Offer Source Processing for a useful unprocessed source; do not read it automatically.
5. Approved notebook processing, including public Colab acquisition, follows Source Processing's Notebook sources reference; raw notebook inspection does not make its contents evidence.
6. Use current canonical text and valid locations even when its source awaits mandatory reviews or a summary. Read the returned review state and qualify affected conclusions; do not present unreviewed OCR or missing image interpretation as verified. Follow Valid portions of sources for any requested writing and its per-request notice.

## 2. Research note

1. Create one only when requested.
2. Use `work/<NAME>.md` with question, findings, source links, and open points.

## 3. External material

- For public repository questions or acquisition, use `editorlm-github-projects` when available; otherwise report that capability unavailable.

1. Ask approval for focused web search or download.
2. Save candidates under `work/retrieved/<site>/`; they are not evidence.
3. Move an approved original to `sources/retrieved/<site>/`, then wait for registration and processing.

## 4. Hand off

- If the answer is incomplete, recommend one source, processing approval, clarification, or focused search approval.
- Do not ask again for research already approved within the same scope.
- If supporting document work, return to its next unfinished action.
- If the requested answer is complete, ask for review of the findings. Do not invent more research.
