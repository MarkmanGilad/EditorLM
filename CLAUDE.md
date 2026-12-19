# EditorLM Development Guide

## Purpose

EditorLM is a VS Code extension for source-grounded document work. VS Code remains the workspace and Codex remains the writing agent. EditorLM adds a local project shell, corpus navigation artifacts, managed workflow skills, and optional semantic retrieval.

The active product is the Azure-hosted browser workspace; the desktop code is historical test material.

## Source of truth

- Product direction and current state: `Docs/Project_Book/` (chapter 1 for the product, chapters 3–8 and 13 for implementation; cloud is the primary edition); Hebrew edition in `Docs/Project_Book_Hebrew/`
- Documentation index: `Docs/Repository_Context.md`
- Undecided proposals: `Docs/Future_Plans/`; approved/ongoing work: `Docs/Implementation_Plans/` or the Billing, Installation and Corrections topic folders; delivered-stages register and release history: `Docs/Project_Book/11_Current_State_Verification.md`; archived plans: `Docs/Archive/`
- Project-shell and default-skill generation: `src/project/projectInitializer.ts`

Update `Docs/Repository_Context.md` when adding, deleting, renaming, or materially repurposing a Markdown document.

## Product boundary

Do not build a second chat, planner, artifact editor, file explorer, skill runtime, or general file-reading tool. Reuse Codex, VS Code, Git, normal file tools, and existing extensions whenever they already provide the capability.

EditorLM owns only the differentiated layer:

- Fast local source discovery and readiness records.
- Automatic local conversion, agent-approved completion checks and corpus navigation.
- Automatic local indexing and semantic retrieval under installation consent.
- Curated, editable workflow skills that guide the user through a good writing process.

The EditorLM panel and welcome surface own only account registration, folder initialization, local file-registration status, and the initialized project's Explorer visibility selector. After initialization, they must not inspect workflow artifacts, choose a project stage, explain the Codex workflow, or display named workflow prompts. The initialized panel shows a prominent **Ask the agent how to continue** direction plus concise account and file counts; Codex determines and explains the next step from the managed skills and canonical project artifacts.

## Required user-project behavior

Generated EditorLM projects recommend this sequence:

1. The user signs in and sets up the local project shell.
2. The user adds sources under `sources/`; EditorLM registers supported files, runs local conversion and OCR automatically, and warns about likely misplaced sources.
3. Codex completes required agent checks and unclear material through source processing, with explicit approval for that agent work. A direct instruction to process one existing named source defines and approves only that local scope. Each paginated source retains typed source/page provenance; selectable text is preserved, and remaining physical pages may independently use local OCR or agent vision. Supporting passages, exact values, anomalies, and a deterministic sample receive targeted visual verification. Source completion requires current canonical text, locations and a description.
4. During writing, flag material evidence gaps. A separate evidence assessment is optional and performed on request. Before calling evidence missing, consider registered unprocessed sources; ask before searching the web or obtaining external material.
5. EditorLM automatically embeds every source with current usable canonical text and valid locations, including new and corrected sources. Pending agent checks do not block embedding. Installation consent authorizes embedding and semantic queries; no per-source approval is required.
6. Check installed capability IDs in PROJECT_MAP and offer relevant specialized skills from their descriptions before clarifying a document request. A clear request goes directly to its selected route. Codex recommends Plan, Draft, combined Review and Verify, then Finalize. Every editable or generated format stays under `work/`. Optional protected starters, result examples, and user templates belong under `sources/starter/`, `sources/examples/`, and `sources/templates/`; these three direct subtrees are not evidence. A starter is copied to `work/` before editing. EditorLM does not add a second editor or export UI.

Workflow order is recommended, not mandatory. Continue direct later-action requests in the same response after briefly noting omitted recommendations, except for one planning offer before a new Draft or medical argument. Create a document plan only when requested or accepted. After creating or updating a user-facing document, report its file name and folder. These choices do not waive source protection, truthful verification or separate permission for external actions.

When a user broadly requests changes throughout an existing user-facing working or deliverable document without identifying a bounded section or location, Codex defaults to incremental review from the beginning: it presents one or two concrete proposed changes, waits for approval, applies that group, and then continues with the next one or two. If the user asks to stop further approvals and complete the edit, Codex applies all remaining changes at once without another confirmation. This rule does not apply to plans, verification records, work logs, corpus artifacts, managed guidance, or other internal project files.

The user-facing project `AGENTS.md` and default skills must stay concise and coherent. It must route Codex to `.editorlm/PROJECT_MAP.md`, not duplicate all skill instructions. Default skills are managed under `.editorlm/skills/defaults/`; custom user skills belong in `.editorlm/skills/user/` and must be preserved by updates and reset.

User-facing Codex replies must be minimal by default. Give only the result or information needed for the user's next decision, approval, or action; omit internal steps, repeated context, technical details, and optional alternatives unless they are necessary or requested. This rule applies to chat responses, not to the requested project artifact itself.

At the end of every Codex response in an initialized project, provide one clear next action. Never perform web search, downloads, non-EditorLM provider calls, package installation, or environment changes without the required user approval. A direct instruction to process one named existing source is approval for that local source-processing scope; the installation consent is the standing approval for EditorLM embedding and semantic-query calls.

## Data and privacy rules

- Medical document roles: `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` and `work/IMPAIRMENT_SUMMARY.md` are visible user-facing working documents under normal edit rules. Approved medical processing/classification includes index updates only; creating or updating the impairment summary requires explicit approval that includes it. A requested argument does not authorize an additional summary file. The managed classification skill owns scope and coverage; the project map documents the optional path without a link.

- Source files, processed text, project artifacts, and vectors remain in the personal workspace: Azure storage in the cloud edition and the user’s computer in the internal desktop pilot. The local user is responsible for project backups. Account/skill services are not the corpus store; approved embedding and agent-provider calls retain their separate boundaries.
- EditorLM account and provider credentials do not contain project files. Provider keys remain server-side.
- The approved MVP embedding model is `text-embedding-3-large` behind the EditorLM gateway.
- The local index is `.editorlm/index.sqlite`; do not add a native vector extension without evaluation evidence.
- Context changes do not rebuild unchanged source text or vectors.
- `.editorlm/excluded/` is outside the corpus unless the user explicitly asks to use it.

## Development rules

- Preserve approved product decisions. Do not change a plan merely to bypass an implementation problem; explain the limitation and request a decision.
- Keep changes focused and preserve user-authored content.
- Treat project default skills and managed tools as product code. A user may customize a workflow only through user skills, not by silently changing defaults during project work.
- Keep internal implementation-stage labels out of user-facing UI, skills, and prompts.
- Do not claim a source, citation, link, or deliverable is verified unless it was checked.

## Verification and releases

- For EditorLM Desktop updates, follow [desktop-update](skills/desktop-update/SKILL.md) before choosing a build. Use signed components whenever they deliver the complete change on the installed base. Record the specific dependency for each platform that requires a full installer. Paired build checks and publication approval still apply.

- Desktop pilot decision (owner-approved 2026-11-25). Cloud service continues alongside internal Windows x64 and macOS Apple Silicon pilot development. Implement, build and test private pilot artifacts in dedicated test projects. Customer distribution requires separate owner approval. First verify workspace entitlement locking and the browser sign-in return on both operating systems. If either fails, stop downstream packaging and revisit the approach. See [Desktop_Installation_and_Access_HE.md](Docs/Implementation_Plans/Desktop_Installation_and_Access_HE.md) and the [amended product decision](Docs/Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md).


- Run relevant tests and build checks before reporting an implementation complete.
- Test the current version by default. Run older builds only when explicitly requested.
- Create disposable test projects, profiles, copied runtimes, dependency trees and build caches in a unique local OS temp directory outside Dropbox. Check the resolved temp path first. Use `scripts/test-report.cjs` for Node runs. Keep these artifacts out of the checkout (including `.test-runtime`) and synced projects (including `.editorlm/tmp`). Preserve source, fixtures, lockfiles and reports.
- In Windows checkouts inside Dropbox, save new reports under `%LOCALAPPDATA%\EditorLM\Development\test-reports`. In other checkouts, use `test-reports` at the repository root. Follow the path printed by the test runner. Keep existing reports in place. Save the result, revision and diagnostics in a distinct `YYYY-MM-DD/HHMMSS-<test-name>-<unique-id>/` folder for each run. On success, failure or cancellation, stop the run's processes and remove only its own temporary paths after saving reports. If reporting fails, retain and identify the scratch directory.
- Keep evaluation coverage for ingestion, source locations, retrieval, and unsupported claims.
- Increment `package.json` for every local VSIX update. Keep only the latest `editorlm-*.vsix` in `release/`.
- Version `0.1.0` was the first working closed beta. Version `0.2.0` is the OCR and DOCX-template beta; its remaining representative OCR, rendered-deliverable, and clean-Mac checks stay release-evaluation gates. Increment the package version for every later local VSIX or installer update.
