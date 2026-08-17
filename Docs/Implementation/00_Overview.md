# EditorLM Implementation Stages

## Purpose

This folder contains the numbered implementation stages for EditorLM. Each stage is a separate Markdown document so it can be reviewed, approved, implemented, and verified independently.

Stages 1 through 4 are approved in detail and implemented locally. Later stages are planned placeholders and must be refined and approved before implementation begins.

## Core cross-stage specification

[Corpus Navigation and Knowledge Architecture](../Corpus_Navigation_and_Knowledge_Architecture.md) is the cross-stage specification for EditorLM's most important product advantage: helping Codex navigate a large corpus efficiently instead of reading every source. It defines the Level A–D knowledge hierarchy, progressive overview scaling, source-to-artifact links, and required reading order. Stages 6, 8, and 9 must implement this design; they may not introduce incompatible generated artifacts or a competing navigation route.

## Stage order

1. [Project Setup](01_Project_Setup.md) — **Implemented**
2. [Project Subject](02_Project_Subject.md) — **Implemented**
3. [Add Sources](03_Add_Sources.md) — **Implemented**
4. [Source Discovery and Status](04_Source_Discovery_and_Status.md) — **Implemented**
5. [Basic Source Processing](05_Basic_Source_Processing.md) — **Implemented for Markdown/plain text; automatic local processing after source changes**
6. [Format Processing and Source Locations](06_Format_Processing_and_Source_Locations.md) — **Planned as Stage 6.1–6.7: HTML, CSV, Excel, PDF, DOCX, PPTX, and images; each format is approved and tested separately**
7. [Codex App Server Integration](07_Codex_App_Server_Integration.md) — **Planned**
8. [Embeddings and Semantic Retrieval](08_Embeddings_and_Semantic_Retrieval.md) — **Planned**
9. [Contextual Knowledge and Verification](09_Contextual_Knowledge_and_Verification.md) — **Planned**
10. [Evaluation, Privacy, and Packaging](10_Evaluation_Privacy_and_Packaging.md) — **Planned; use VSIX directly until final packaging**

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human approval before the next stage starts.
- Reuse Codex, VS Code, and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests, or apply file changes outside the user-approval boundaries.
