# EditorLM Project Book

Current-state technical and product reference for maintainers. This edition covers the working tree reconciled on **2026-10-08**, with package version **2.6.48**. Cloud is the primary edition; package, cloud deployment and published desktop versions are tracked separately in Chapter 11. It is the only current-state description of the application: the former product, architecture, implementation, operations, accounts and document-plan documents have been absorbed into these chapters and archived. The code is the final authority wherever a document and the code disagree.

## Contents

1. [Product Overview](01_Product_Overview.md)
   - The idea, intended users, cloud-primary and workspace-local model, relationship to NotebookLM, who pays for what, and the commercial and product boundary.
2. [User Workflow](02_User_Workflow.md)
   - Registration, project setup, automatic source registration and extraction, Source Processing and review, embedding, evidence review, writing, review and verification, and delivery.
3. [Technical Architecture and Repository Structure](03_Technical_Architecture_and_Repository.md)
   - Runtime topology, trust boundaries, repository layout, the generated user-project layout, the registry (schema 2), canonical text and location maps, corpus navigation, embedding architecture, capability architecture, and the principal local data contracts.
4. [Managed Skills and Agent Hosts](04_Managed_Skills_and_Agent_Hosts.md)
   - Codex, Claude Code and GitHub Copilot integration, authenticated workflow/skill delivery and explicit references, capability packages, user skills, and development-team skills.
5. [VS Code Extension](05_VS_Code_Extension.md)
   - Activation, user interface, initialization, source registration and the automatic processing queue, source identity and state publication, capabilities, retrieval, viewers, account integration, usage display, and the source-file map.
6. [MCP and Local Tools](06_MCP_and_Local_Tools.md)
   - The bridge, the MCP server, the MCP tool surface, the twenty-five managed Python tools, source processing per format, the review queue, coverage receipts, retained visual evidence, delivery tools, safety model, and tool-file map.
7. [Hosted Services, Authentication, and Data](07_Hosted_Services_Auth_and_Data.md)
   - Account website, Supabase Auth and PostgreSQL, embedding gateway, managed service, accounts policy and credit ledger, retention, deployment boundaries, and service-file map.
8. [Testing, Build, Installation, and Operations](08_Testing_Build_Installation_and_Operations.md)
   - Test architecture and commands, CI, packaging, Windows installer and macOS bundle, release procedure, managed-service deployment, operator runbooks with exact commands and SQL, and script maps.
9. [Future Planning and Known Gaps](09_Future_Planning_and_Known_Gaps.md)
   - Consolidated unimplemented work and open decisions, clearly separated from the current product, with pointers into `Docs/Future_Plans/`.
10. [File Catalog](10_File_Catalog.md)
    - Repository-wide inventory of product-authored source, tests, documentation, configuration, assets, bundled third-party material, and repository hygiene items.
11. [Verification and History](11_Current_State_Verification.md)
    - Verified snapshot, requirement matrix, code-to-book reconciliation, file-coverage audit, how verification is run, and the two history appendices: the delivered-stages register and the release history.
12. [Glossary](12_Glossary.md)
    - Product and implementation terms used consistently throughout the book, with the terms to avoid.

13. [Cloud Edition](13_Cloud_Edition.md)
    - Primary browser experience, identity, persistent Azure workspaces, capacity, safe idle stop/wake, updates and operational boundaries.

## How to use this book

- Start with Chapter 13 for the primary cloud edition, then Chapters 1 and 2 to understand the product and the user experience.
- Read Chapter 3 before changing a cross-cutting contract, a data boundary, the registry, the location map, or the index.
- Read the component chapter (4–7) and its file map before editing implementation code; read Chapter 6 before adding, renaming or merging an MCP tool or a managed Python tool.
- Use Chapter 8 before building, releasing, deploying, changing database state, or running an operator script; it contains the exact commands and SQL.
- Treat Chapter 9 and `Docs/Future_Plans/` as proposals and open work, never as implemented behavior.
- Use Chapter 10 to locate every repository file and determine whether it is active source, a test, a historical record, a generated artifact, or a third-party dependency.
- Use Chapter 11 to see how the current snapshot was verified, which chapter owns which directory, and where a past stage or release fits in the history.
- Use Chapter 12 whenever a term is ambiguous; the book uses its vocabulary consistently.

## Source-of-truth policy

- **The code wins.** `package.json`, `src/`, `resources/project-shell/`, `gateway/`, `scripts/`, `installer/` and the managed catalog (`gateway/skill-service/manifest.json`, `workflow/WORKFLOW.md`, `skills/`, `shared-references/`) define the product. Whenever any document, including this book, disagrees with the code, the code is correct and the document must be fixed.
- **This book is the only current-state description of the application.** Everything implemented in the working tree is described here as current behavior. No other document is used to decide what the product does today.
- **`Docs/Future_Plans/`** holds undecided future proposals only. Approved or ongoing work belongs to `Docs/Implementation_Plans/` or its topic folder (`Billing`, `Installation`, `Corrections`). Completed implementation plans belong in the archive; outstanding acceptance remains in Chapter 9.
- **No implementation plans are kept beside the book.** The Automatic Parsing plan (documents 00–07) and the Corrections Implementation Plan (14) were archived on 2026-09-20 after their implementation closed, under `Docs/Archive/Document_plan/Automatic_Parsing/` and `Docs/Archive/Rearange_tools/`; the book describes the delivered behavior.
- **`Docs/Archive/`** is read-only history: the former Product, Architecture, Implementation, Operations, Accounts_and_Billing, Document_plan and Rearange tools documents, kept by base name under sub-folders named after their former folders (`Archive/Product/`, `Archive/Architecture/`, `Archive/Implementation/`, `Archive/Operations/`, `Archive/Accounts_and_Billing/`, `Archive/Document_plan/`, `Archive/Document_plan/implementation/`, `Archive/Rearange_tools/`, `Archive/Future_Plans/`), together with the earlier archived reviews and release notes. Archived documents explain how the product got here; they never override the book or the code.
- **`Docs/Repository_Context.md`** is the navigation index for the `Docs/` tree. It points to the book, to `Docs/Future_Plans/` and to the archive; it carries no current-state description of its own.

## Scope boundary

The book covers the repository's product-authored code, project-shell assets, managed skills and guidance, tests, SQL, deployment and installer material, documentation, and repository configuration. Generated build output, installer binaries, local test databases, package-manager installations, and byte-for-byte third-party bundles (the PDF viewer, the tokenizer runtime, the maintained editor and viewer sources under `vendor/`) are identified and explained as groups rather than treated as EditorLM-authored modules.
