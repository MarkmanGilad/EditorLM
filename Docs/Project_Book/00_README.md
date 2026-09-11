# EditorLM Project Book

Current-state technical and product reference for maintainers. This book describes the repository working tree reviewed on **2026-09-11**, whose package version is **2.2.4**. The code is the final authority when older planning or release documents disagree.

[Open the mobile-friendly HTML edition](00_README.html).

## Contents

1. [Product Overview](01_Product_Overview.md)
   - The idea, intended users, local-first model, relationship to NotebookLM, and commercial boundary.
2. [User Workflow](02_User_Workflow.md)
   - Registration, project setup, source registration, project definition, processing, embedding, evidence review, writing, review, and delivery.
3. [Technical Architecture and Repository Structure](03_Technical_Architecture_and_Repository.md)
   - Runtime topology, trust boundaries, repository layout, generated project layout, data flow, and principal local data contracts.
4. [Managed Skills and Agent Hosts](04_Managed_Skills_and_Agent_Hosts.md)
   - Codex and Claude Code integration, managed workflow delivery, capability packages, user skills, and every shipped managed skill.
5. [VS Code Extension](05_VS_Code_Extension.md)
   - Extension activation, user interface, initialization, source registration, capabilities, retrieval, viewers, account integration, and source-file map.
6. [MCP and Local Tools](06_MCP_and_Local_Tools.md)
   - The bridge, MCP server, complete tool surface, managed Python tools, safety model, and tool-file map.
7. [Hosted Services, Authentication, and Data](07_Hosted_Services_Auth_and_Data.md)
   - Account website, Supabase Auth and PostgreSQL, embedding Edge Function, managed skill/capability service, deployment boundaries, and service-file map.
8. [Testing, Build, Installation, and Operations](08_Testing_Build_Installation_and_Operations.md)
   - Test architecture, CI, packaging, Windows and macOS installers, release process, operational scripts, and maintenance procedures.
9. [Future Planning and Known Gaps](09_Future_Planning_and_Known_Gaps.md)
   - Consolidated future work and decisions, clearly separated from the current product.
10. [File Catalog](10_File_Catalog.md)
    - Repository-wide inventory of product-authored source, tests, documentation, configuration, assets, and bundled third-party material.
11. [Current-State Verification](11_Current_State_Verification.md)
    - Requirement coverage, code/document reconciliation, audited file coverage, verification evidence, and resolved working-tree contract checks.

## How to use this book

- Start with Chapters 1 and 2 to understand the product and user experience.
- Read Chapter 3 before changing a cross-cutting contract or data boundary.
- Read the component chapter and its file map before editing implementation code.
- Use Chapter 8 before building, releasing, deploying, changing database state, or running an operator script.
- Treat Chapter 9 as proposals and open work, never as implemented behavior.
- Use Chapter 10 to locate every repository file and determine whether it is active source, a test, a historical record, a generated artifact, or a third-party dependency.

## Source-of-truth policy

This book reconciles the current code with the documentation. In particular:

- `package.json` identifies the working version as 2.2.4.
- `Docs/Operations/Release_2.2.4.md` records the matching release, package hashes, and targeted production checks.
- `Docs/Repository_Context.md`, `Docs/Architecture/Codebase_Architecture_Guide.md`, `Docs/Operations/Release_Readiness.md`, and parts of `Docs/Accounts_and_Billing/01_Overview.md` contain older version snapshots. They remain useful context but are not used here to override later code or release evidence.
- `Docs/Archive/` and release-by-release notes explain history. This book records the resulting present architecture, not the discussion that produced it.
- `Docs/Document_plan/` contains a mixture of implemented design, experiments, and proposals. Only behavior found in current code, current managed assets, or current release evidence is described as implemented.

## Scope boundary

The review covered the repository's product-authored code, project-shell assets, managed skills, tests, SQL, deployment and installer material, documentation, and repository configuration. Generated build output, installer binaries, local test databases, package-manager installations, and byte-for-byte third-party bundles are identified and explained as groups rather than treated as EditorLM-authored modules.
