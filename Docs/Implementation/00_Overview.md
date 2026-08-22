# EditorLM Implementation Stages

## Purpose

This folder contains the numbered implementation stages for EditorLM. Each stage is a separate Markdown document so it can be reviewed, approved, implemented, and verified independently.

Stages 1 through 4 are approved in detail and implemented locally. Later stages are planned placeholders and must be refined and approved before implementation begins.

## Core cross-stage specification

[Corpus Navigation and Knowledge Architecture](../Corpus_Navigation_and_Knowledge_Architecture.md) is the cross-stage specification for EditorLM's most important product advantage: helping Codex navigate a large corpus efficiently instead of reading every source. It defines the Level A–D knowledge hierarchy, progressive overview scaling, source-to-artifact links, and required reading order. Stages 6, 8, and 9 must implement this design; they may not introduce incompatible generated artifacts or a competing navigation route.

## Stage order

1. [Project Setup](01_Project_Setup.md) — **Implemented — compact visible project layout and hidden internal EditorLM area**
2. [Project Subject](02_Project_Subject.md) — **Implemented**
3. [Add Sources](03_Add_Sources.md) — **Implemented**
4. [Source Registration and Status](04_Source_Discovery_and_Status.md) — **Implemented automatic registry records for every supported source; Markdown/plain text receive local readability validation**
5. [Processing Readable Text Sources](05_Basic_Source_Processing.md) — **Guidance implemented; validate Codex-led summaries and corpus-navigation artifacts for approved relevant sources, whether directly readable or converted by Stage 6. No custom summary engine.**
6. [Format Processing and Source Locations](06_Format_Processing_and_Source_Locations.md) — **Implemented local extraction for HTML, RTF, CSV, Excel, selectable-text PDF, DOCX, and PPTX; image handling is approval-gated Codex vision without OCR**
7. [EditorLM Account and Embedding Gateway](07_EditorLM_Account_and_Gateway.md) — **Implemented for the invite-only beta; retry, multilingual reservation, settlement, rate-limit, and client-latency hardening is locally tested and pending coordinated migration/function deployment**
8. [Embeddings and Semantic Retrieval](08_Embeddings_and_Semantic_Retrieval.md) — **Core MVP implemented and locally tested: explicit local MCP registration, secure extension bridge, separate quote/approval, incremental SQLite vectors, stable recovery, and Codex-controlled exact semantic search; hosted and packaged acceptance remains**
9. [Contextual Knowledge and Verification](09_Contextual_Knowledge_and_Verification.md) — **Planned**
10. [Evaluation, Privacy, and Packaging](10_Evaluation_Privacy_and_Packaging.md) — **In progress; Windows installer foundation implemented, with signing, broader release evaluation, and the real-project long-document behavioral test deferred before final approval**
11. [Protected Workflow Policy Service](11_Protected_Workflow_Policy_Service.md) — **Planned; protect stable proprietary workflow policy through narrow authenticated service decisions while keeping documents and retrieval local**
12. [Production Deployment and Operations](12_Production_Deployment_and_Operations.md) — **Planned; deploy the EditorLM gateway and publish supported application releases**

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human approval before the next stage starts.
- Reuse Codex, VS Code, and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests, or apply file changes outside the user-approval boundaries.
- The EditorLM surfaces handle account registration, folder initialization, and concise local file-registration status only. After initialization the panel shows **Ask the agent how to continue** and does not inspect artifacts, choose a workflow stage, explain the workflow, or offer named workflow/settings actions. Codex derives the current position from managed skills and canonical project artifacts, recommends source processing or embedding when useful, waits for the required approval, and ends every response with a clear next action.
