# EditorLM Implementation Stages

## Purpose

This folder contains the numbered implementation stages for EditorLM. Each stage is a separate Markdown document so it can be reviewed, approved, implemented, and verified independently.

Stages 1 through 10 and the Stage 13 and 19 codebases have finished implementation cores. Stage 12 release evaluation is not finished; Stage 11 is an unimplemented post-beta option, Stages 13 and 19 still need deployment and behavioral evaluation, and Stage 14 is partially implemented. [Stage 15](15_Remaining_Implementation_and_Release_Work.md) is the single status ledger for all remaining implementation and release work.

## Core cross-stage specification

[Corpus Navigation and Knowledge Architecture](../Corpus_Navigation_and_Knowledge_Architecture.md) is the cross-stage specification for EditorLM's most important product advantage: helping Codex navigate a large corpus efficiently instead of reading every source. It defines the Level A–D knowledge hierarchy, progressive overview scaling, source-to-artifact links, and required reading order. Stages 5, 6, 8, and 10 implement this design; they may not introduce incompatible generated artifacts or a competing navigation route.

## Stage order

1. [Project Setup](01_Project_Setup.md) — **Implemented and packaged in 0.2.9 — visible `sources/` and `work/`, hidden internal EditorLM area, and explicit legacy migration**
   - [Project File Visibility Toggle](01A_Project_File_Visibility_Toggle.md) — **Implemented; panel selector for clean or visible EditorLM project-shell files, without changing the workflow or project contents**
2. [Project Subject](02_Project_Subject.md) — **Implemented**
3. [Add Sources](03_Add_Sources.md) — **Implemented**
4. [Source Registration and Status](04_Source_Discovery_and_Status.md) — **Implemented automatic registry records for every supported source; Markdown/plain text receive local readability validation**
5. [Processing Readable Text Sources](05_Basic_Source_Processing.md) — **Finished**
6. [Format Processing and Source Locations](06_Format_Processing_and_Source_Locations.md) — **Finished**
7. [EditorLM Account and Embedding Gateway](07_EditorLM_Account_and_Gateway.md) — **Finished for the invite-only beta; deployed and live-verified**
8. [Embeddings and Semantic Retrieval](08_Embeddings_and_Semantic_Retrieval.md) — **Finished**
9. [Planning, Drafting, Verification, and Delivery](09_Planning_Drafting_Verification_and_Delivery.md) — **Finished**
10. [OCR and Agent-Reviewed Text](10_OCR_and_Agent_Reviewed_Text.md) — **Finished and packaged in version 0.2.8**
11. [Directed Document Retrieval for Evidence Gaps](11_Directed_Document_Retrieval_for_Evidence_Gaps.md) — **Not implemented; outside the current beta**
12. [Evaluation, Privacy, and Packaging](12_Evaluation_Privacy_and_Packaging.md) — **Not finished**
13. [Server Skills and Protected Hosted Assets](13_Server_Skills_and_Protected_Hosted_Assets.md) — **Implemented in the 1.2.0 codebase; deployment and evaluation remain**
14. [Production Deployment and Operations](14_Production_Deployment_and_Operations.md) — **Partially implemented**
15. [Remaining Implementation and Release Work](15_Remaining_Implementation_and_Release_Work.md) — **Active single ledger for everything not finished**
16. [Impairment Schedule Navigation](16_Impairment_Schedule_Navigation.md) — **Implemented locally; packaging and legal-currency review remain**
17. [Managed Skill Assets and Project Guidance](17_Managed_Skill_Assets.md) — **Implemented historical baseline; managed-skill delivery superseded by Stage 13 in 1.2.0**
19. [Server Impairment Schedule and On-Demand Local Law Text](19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md) — **Implemented in the 1.3.0 codebase; deployment and installed evaluation remain**

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human approval before the next stage starts.
- Reuse Codex, VS Code, and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests, or apply file changes outside the user-approval boundaries.
- The EditorLM surfaces handle usage consent, account registration, folder initialization, concise local file-registration status, and the project-file visibility control only. After initialization the panel shows **Ask the agent how to continue**. Codex requests approval for Source Processing, embeds completed sources automatically under installation consent, and ends every response with one clear next action.
