# EditorLM Implementation Stages

## Purpose

This folder contains the numbered implementation stages for EditorLM. Each stage is a separate Markdown document so it can be reviewed, approved, implemented, and verified independently.

Stages 1 through 4 are approved in detail. Stages 1 and 2 are implemented and locally installed. Later stages are planned placeholders and must be refined and approved before implementation begins.

## Stage order

1. [Project Setup](01_Project_Setup.md)
2. [Project Subject](02_Project_Subject.md)
3. [Add Sources](03_Add_Sources.md)
4. [Source Discovery and Status](04_Source_Discovery_and_Status.md)
5. [Basic Source Processing](05_Basic_Source_Processing.md)
6. [Format Processing and Source Locations](06_Format_Processing_and_Source_Locations.md)
7. [Codex App Server Integration](07_Codex_App_Server_Integration.md)
8. [Embeddings and Semantic Retrieval](08_Embeddings_and_Semantic_Retrieval.md)
9. [Contextual Knowledge and Verification](09_Contextual_Knowledge_and_Verification.md)
10. [Evaluation, Privacy, and Packaging](10_Evaluation_Privacy_and_Packaging.md)

## Stage rules

- Implement one approved stage at a time.
- Each stage needs a narrow scope, acceptance criteria, tests, documentation updates, and human approval before the next stage starts.
- Reuse Codex, VS Code, and Git capabilities rather than duplicating them.
- Do not silently process sources, send provider requests, or apply file changes outside the user-approval boundaries.
