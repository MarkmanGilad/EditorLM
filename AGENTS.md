# EditorLM Development Guide

## Purpose

EditorLM helps users write documents grounded in their sources.

## Source of truth

- Product direction and current state: `Docs/Project_Book/` (chapter 1 for the product, chapters 3–8 and 13 for implementation; cloud is the primary edition); Hebrew edition in `Docs/Project_Book_Hebrew/`
- Documentation index: `Docs/Repository_Context.md`
- Undecided proposals: `Docs/Future_Plans/`; approved/ongoing work: `Docs/Implementation_Plans/` or the Billing, Installation and Corrections topic folders; delivered-stages register and release history: `Docs/Project_Book/11_Current_State_Verification.md`; archived plans: `Docs/Archive/`

- Managed project-shell assets: `resources/project-shell/`; installation and rendering: `src/project/projectAssets.ts`

Update `Docs/Repository_Context.md` when adding, deleting, renaming, or materially repurposing a Markdown document.

## Product boundary

Do not build a second chat, planner, artifact editor, file explorer, skill runtime, or general file-reading tool. Reuse Codex, VS Code, Git, normal file tools, and existing extensions whenever they already provide the capability.

EditorLM owns only the differentiated layer:

- Fast local source discovery and readiness records.
- Automatic local conversion, agent-approved completion checks and corpus navigation.
- Automatic local indexing and semantic retrieval under installation consent.
- Curated managed workflow skills loaded whole from the authenticated EditorLM service through native Codex activation envelopes, plus editable local user skills.

The EditorLM panel and welcome surface own only account registration, folder initialization, local file-registration status, the initialized project's Explorer visibility selector, and concise local source-readiness counts. Native Explorer dots and hover details show text availability, current embedding and required visual reviews from existing local records; they do not initiate agent work or choose a workflow stage. After initialization, the surfaces must not inspect workflow artifacts, choose a project stage, explain the Codex workflow, or display named workflow prompts. The initialized panel shows a prominent **Ask the agent how to continue** direction plus concise account, file and readiness counts; Codex determines and explains the next step from the managed skills and canonical project artifacts.

## Required user-project behavior

Generated EditorLM projects recommend this sequence:

1. The user signs in and sets up the local project shell.
2. The user adds sources under `sources/`; EditorLM registers supported files, runs local conversion and OCR automatically, and warns about likely misplaced sources.
3. Codex completes required agent checks and unclear material through source processing, with explicit approval for that agent work. A direct instruction to process one existing named source defines and approves only that local scope. Each paginated source retains typed source/page provenance; selectable text is preserved, and remaining physical pages may independently use local OCR or agent vision. Every OCR-queued page receives visual review. During later work, when material text is illogical, contradictory, or requires guessing, Codex preserves uncertainty, qualifies affected conclusions and offers focused visual review; it continues supported work and does not repeat a completed review. Mandatory OCR reasons and identified independent images remain mandatory. Already approved review proceeds without another approval. Source completion retains current canonical text, locations and a concise description.
4. During writing, flag material evidence gaps. A separate evidence assessment is optional and performed on request. Before calling evidence missing, consider registered unprocessed sources; ask before obtaining external material for the document.
5. EditorLM automatically embeds every source with current usable canonical text and valid locations, including new and corrected sources. Pending agent checks do not block embedding. Installation consent authorizes embedding and semantic queries; no per-source approval is required.
6. Check installed capability IDs in PROJECT_MAP and offer relevant specialized skills from their descriptions before clarifying a document request. A clear request goes directly to its selected route. Codex recommends Plan, Draft, combined Review and Verify, then Finalize. Every editable or generated format stays under `work/`. Optional protected starters, result examples, and user templates belong under `sources/starter/`, `sources/examples/`, and `sources/templates/`; these three direct subtrees are not evidence. A starter is copied to `work/` before editing. EditorLM does not add a second editor or export UI.

Workflow order is recommended, not mandatory. Continue direct later-action requests in the same response after briefly noting omitted recommendations, except for one planning offer before a new Draft or medical argument. Create a document plan only when requested or accepted. After creating or updating a user-facing document, report its file name and folder. These choices do not waive source protection, truthful verification or separate permission for external actions.

When a user broadly requests changes throughout an existing user-facing working or deliverable document without identifying a bounded section or location, Codex defaults to incremental review from the beginning: it presents one or two concrete proposed changes, waits for approval, applies that group, and then continues with the next one or two. If the user asks to stop further approvals and complete the edit, Codex applies all remaining changes at once without another confirmation. This rule does not apply to plans, verification records, work logs, corpus artifacts, managed guidance, or other internal project files.

The user-facing project `AGENTS.md` and native managed-skill envelopes must stay concise and coherent. It must route Codex to `.editorlm/PROJECT_MAP.md`, not duplicate the skill catalog or skill instructions. EditorLM envelopes are managed under `.agents/skills/editorlm-*/`; complete bodies remain as standalone Markdown in the authenticated Python skill service. Custom user skills belong in `.editorlm/skills/user/` and must be preserved by updates and reset.

User-facing Codex replies must be minimal by default. Give only the result or information needed for the user's next decision, approval, or action; omit internal steps, repeated context, technical details, and optional alternatives unless they are necessary or requested. This rule applies to chat responses, not to the requested project artifact itself.

At the end of every Codex response in an initialized project, provide one clear next action. Never perform downloads, non-EditorLM provider calls, package installation, or environment changes without the required user approval. A direct instruction to process one named existing source is approval for that local source-processing scope; the installation consent is the standing approval for EditorLM embedding and semantic-query calls.

## Data and privacy rules

- Medical document roles: `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md` and `work/IMPAIRMENT_SUMMARY.md` are visible user-facing working documents under normal edit rules. Approved medical processing/classification includes index updates only; creating or updating the impairment summary requires explicit approval that includes it. A requested argument does not authorize an additional summary file. The managed classification skill owns scope and coverage; the project map documents the optional path without a link.

- Source files, processed text, project artifacts, and vectors remain in the personal workspace: Azure storage in the cloud edition and the user’s computer in the internal desktop pilot. The local user is responsible for project backups. Account/skill services are not the corpus store; approved embedding and agent-provider calls retain their separate boundaries.
- EditorLM account and provider credentials do not contain project files. Provider keys remain server-side.
- The approved MVP embedding model is `text-embedding-3-large` behind the EditorLM gateway.
- The local index is `.editorlm/index.sqlite`; do not add a native vector extension without evaluation evidence.
- Context changes do not rebuild unchanged source text or vectors.
- `.editorlm/excluded/` is outside the corpus unless the user explicitly asks to use it.

## Development rules

- For development in this repository, the primary agent coordinates all assigned workstreams and related conversations. Delegate tasks, track progress, verify results, fix defects, retest, and deliver the approved scope without waiting for reminders or repeated approvals on routine steps. Report milestones and involve the user only for genuine blockers, material decisions, or required permissions. Honor all applicable requirements without adding approval steps.
- In secondary development chats, answer direct user messages and update the primary agent via the internal channel or authorized project board. Summarize requests, decisions, changes, blockers and status without private data. If reporting permission is missing, ask once on the user's next direct message in that chat. Agent updates alone do not trigger reports.
- Plan 17 (`Docs/Archive/Corrections/17_Existing_Project_Migration_Plan_HE.md`) was explicitly approved for implementation on 2026-09-30, including its dedicated tests. Running it on an existing user project still requires the separate upgrade action. Outside that approved scope, migrations remain out of scope for this development project. Do not plan, implement, run, or add tests for other migrations of legacy users, projects, records, schemas, or artifacts. Do not add migration work implicitly to a feature or fix. Preserving valid data and saved evidence during ordinary work under the current contract remains required and is not migration work.
- For each new Desktop feature, first offer a separate package that users can install and update independently. Explain the main trade-offs and recommend an approach. Make the packaging decision case by case.
- Preserve approved product decisions. Do not change a plan merely to bypass an implementation problem; explain the limitation and request a decision.
- Keep changes focused and preserve user-authored content.
- Do not set a default model or reasoning level for Codex, Claude Code, Copilot, or other agent hosts. Leave model selection to the user and the host; preserve user-authored settings.
- Treat managed skill envelopes, server skill files, and managed tools as product code. A user may customize a workflow only through user skills, not by silently changing managed assets during project work.
- Do not initialize or install the EditorLM project shell in this development repository. Run EditorLM only in dedicated test projects created for that purpose.
- Do not activate or load any `editorlm-*` managed workflow skill for work on this development repository, including source-code changes, code review, tests, product specifications, implementation plans, or repository documentation. Those skills govern source-grounded work inside initialized EditorLM user projects only. Use normal repository-development tools and instructions here unless the user explicitly asks to test a managed skill in a dedicated test project.
- Keep internal implementation-stage labels out of user-facing UI, skills, and prompts.
- Do not claim a source, citation, link, or deliverable is verified unless it was checked.

## Verification and releases

- For EditorLM Desktop updates, follow [desktop-update](skills/desktop-update/SKILL.md) before choosing a build. Use signed components whenever they deliver the complete change on the installed base. Record the specific dependency for each platform that requires a full installer. Paired build checks and publication approval still apply.

- Desktop pilot decision (owner-approved 2026-11-25). Cloud service continues alongside internal Windows x64 and macOS Apple Silicon pilot development. Implement, build and test private pilot artifacts in dedicated test projects. First verify workspace entitlement locking and the browser sign-in return on both operating systems. If either fails, stop downstream packaging and revisit the approach. See [Desktop_Installation_and_Access_HE.md](Docs/Implementation_Plans/Desktop_Installation_and_Access_HE.md) and the [amended product decision](Docs/Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md).


- Desktop customer delivery requires a separate owner decision. Previous paired release, promotion and upload procedures below apply only to a separately approved release. Keep the current cloud/service deployment path.
- Owner reminder: pushing eligible changes to `cloud-legacy` triggers the configured automatic service deployment after CI. Use that path; do not trigger a duplicate manual deployment. Installer publication remains the separate verified `publish:installers` flow below.
- Run relevant tests and build checks before reporting an implementation complete.
- After verification, commit the completed code and tests, push to the approved target branch and verify the remote result. Respect release and automatic deployment approvals before pushing. Remove only fully integrated task branches with no unique or open work. Preserve base and required backup branches, active worktrees, isolated experiments, user data, evidence and secrets.
- Test the current version by default. Run older builds only when explicitly requested.
- Create disposable test projects, profiles, copied runtimes, dependency trees and build caches in a unique local OS temp directory outside Dropbox. Check the resolved temp path first. Use `scripts/test-report.cjs` for Node runs. Keep these artifacts out of the checkout (including `.test-runtime`) and synced projects (including `.editorlm/tmp`). Preserve source, fixtures, lockfiles and reports.
- In Windows checkouts inside Dropbox, save new reports under `%LOCALAPPDATA%\EditorLM\Development\test-reports`. In other checkouts, use `test-reports` at the repository root. Follow the path printed by the test runner. Keep existing reports in place. Create a distinct `YYYY-MM-DD/HHMMSS-<test-name>-<unique-id>/` folder per run, including retries. Save the result, revision and diagnostics for both successful and failed runs.
- Track the temporary directories each run creates. On success, failure, or cancellation, stop the run's processes, verify its reports were saved, then remove its temporary files, profiles, and directories. In automated tests, do this in teardown or a `finally` block. Limit cleanup to paths created by that run. If saving a report fails, preserve its source and report the path.
- For desktop viewer or VSCodium package upgrades, review the affected entries in [the package upgrade guide](Docs/Implementation_Plans/Desktop_Package_Upgrade_Checks_HE.md). Record whether upstream now covers each local fix and which packaged regression check verified the decision.
- Before packaging any Desktop installer, VSIX, signed component or add-on, compare current supplier costs with the approved baseline. Include document and query embeddings, OCR, each transcription provider and all new paid services. Recheck before release. Missing or incomparable evidence blocks distribution. Every change, including a decrease, needs explicit owner approval for that version, build, evidence and artifact before release. Keep rates, approvals and source records private. Follow [the release procedure](Docs/Implementation_Plans/System_Update_Management_Plan_HE.md).
- For full installer builds, always package Windows and macOS together at the same version, using the same verified VSIX (including shared installation diagnostics). `npm run package:release` builds both platforms. Report native-platform checks separately from archive/build verification.
- After live verification, use `npm run publish:installers -- --project <open-EditorLM-project>` to promote and automatically upload only the matched EXE/macOS ZIP/VSIX set to `MarkmanGilad/EditorLM-Downloads`. Keep the downloads repository private unless the owner explicitly requests a visibility change. `npm run upload:installers` resumes an already verified upload.
- Keep evaluation coverage for ingestion, source locations, retrieval, and unsupported claims.
- Increment `package.json` for every local VSIX update. Keep only the latest `editorlm-*.vsix` in `release/`.
- After verifying a new release, delete superseded EXE, macOS ZIP and VSIX installers from `release/`; keep the newest verified Windows/macOS installer set. Retain the currently published set until a candidate is promoted. Independently versioned capability packages still in use are not obsolete installers and must be preserved.
- Write GitHub release notes in English.
- Commit the release's source, version and verification-documentation changes after every release. Do not commit ignored installer binaries or private/generated operator data.
- Version `0.1.0` was the first working closed beta. Version `0.2.0` is the OCR and DOCX-template beta; its remaining representative OCR, rendered-deliverable, and clean-Mac checks stay release-evaluation gates. Increment the package version for every later local VSIX or installer update.
