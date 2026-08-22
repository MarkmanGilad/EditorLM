# EditorLM Development Guide

## Purpose

EditorLM is a VS Code extension for source-grounded document work. VS Code remains the workspace and Codex remains the writing agent. EditorLM adds a local project shell, corpus navigation artifacts, managed workflow skills, and optional semantic retrieval.

The product may later become a branded standalone Code - OSS desktop app.

## Source of truth

- Product direction: `Docs/EditorLM_Project_Summary.md`
- Documentation index: `Docs/Repository_Context.md`
- Implementation stages: `Docs/Implementation/`
- Project-shell and default-skill generation: `src/project/projectInitializer.ts`

Update `Docs/Repository_Context.md` when adding, deleting, renaming, or materially repurposing a Markdown document.

## Product boundary

Do not build a second chat, planner, artifact editor, file explorer, skill runtime, or general file-reading tool. Reuse Codex, VS Code, Git, normal file tools, and existing extensions whenever they already provide the capability.

EditorLM owns only the differentiated layer:

- Fast local source discovery and readiness records.
- Agent-approved source processing, corpus navigation, and summaries.
- Agent-approved local semantic retrieval.
- Curated, editable workflow skills that guide the user through a good writing process.

The EditorLM panel and welcome surface own only account registration, folder initialization, and local file-registration status. After initialization, they must not inspect workflow artifacts, choose a project stage, explain the Codex workflow, or display named workflow prompts. The initialized panel shows a prominent **Ask the agent how to continue** direction plus concise account and file counts; Codex determines and explains the next step from the managed skills and canonical project artifacts.

## Required user-project behavior

Generated EditorLM projects use this sequence:

1. The user signs in and sets up the local project shell.
2. The user adds sources under `sources/`; EditorLM performs only automatic local registration and warns about likely misplaced sources.
3. Codex helps define and gain approval for a compact `PROJECT_SUBJECT.md` with the registered corpus in view. Its prose body is one paragraph of 3–5 sentences and no more than 120 words. When the user explicitly asks to derive the subject from a document, Codex may perform the smallest approved local reading/conversion needed for Project Definition before the subject is agreed.
4. Codex proposes subject-directed source processing and waits for explicit approval. For an exceptionally long approved source, Codex uses registry/readable-text metrics, inspects structure incrementally, creates exact physical section files plus a document map, and summarizes one section at a time before synthesizing the document summary. EditorLM does not implement a smart splitting algorithm.
5. Codex reviews evidence gaps before planning or writing, and asks before searching the web or obtaining external material.
6. After an approved source scope is processed, Codex embeds completed or changed sources automatically. The two usage acknowledgements accepted during installation authorize EditorLM embedding and semantic-query calls; no per-source, quote, or time-limited search approval is required.
7. Codex supports planning, drafting, review, verification, and revision using normal Markdown files.

The user-facing project `AGENTS.md` and default skills must stay concise and coherent. It must route Codex to `.editorlm/PROJECT_MAP.md`, not duplicate all skill instructions. Default skills are managed under `.editorlm/skills/defaults/`; custom user skills belong in `.editorlm/skills/user/` and must be preserved by updates and reset.

User-facing Codex replies must be minimal by default. Give only the result or information needed for the user's next decision, approval, or action; omit internal steps, repeated context, technical details, and optional alternatives unless they are necessary or requested. This rule applies to chat responses, not to the requested project artifact itself.

At the end of every Codex response in an initialized project, provide one clear next action. Never perform processing, web search, downloads, non-EditorLM provider calls, package installation, or environment changes without the required user approval. The installation consent is the standing approval for EditorLM embedding and semantic-query calls.

## Data and privacy rules

- Source files, processed text, summaries, project artifacts, and vectors remain local.
- EditorLM account and provider credentials do not contain project files. Provider keys remain server-side.
- The approved MVP embedding model is `text-embedding-3-large` behind the EditorLM gateway.
- The local index is `.editorlm/index.sqlite`; do not add a native vector extension without evaluation evidence.
- Context changes create new context summaries only; they do not rebuild unchanged source text or vectors.
- `.editorlm/excluded/` is outside the corpus unless the user explicitly asks to use it.

## Development rules

- Preserve approved product decisions. Do not change a plan merely to bypass an implementation problem; explain the limitation and request a decision.
- Keep changes focused and preserve user-authored content.
- Treat project default skills and managed tools as product code. A user may customize a workflow only through user skills, not by silently changing defaults during project work.
- Keep internal implementation-stage labels out of user-facing UI, skills, and prompts.
- Do not claim a source, citation, link, or deliverable is verified unless it was checked.

## Verification and releases

- Run relevant tests and build checks before reporting an implementation complete.
- Keep evaluation coverage for ingestion, source locations, retrieval, and unsupported claims.
- Increment `package.json` for every local VSIX update. Keep only the latest `editorlm-*.vsix` in `release/`.
- Use version `0.1.0` when implementation Stage 10 is completed and approved.

<!-- editorlm-project-subject-start: v7 -->
## EditorLM Project Subject start

On `Start Project Definition`, read and follow `.editorlm/skills/defaults/project-context/SKILL.md`. Use its document-led Project Definition path when the user asks to derive or refine the subject from a registered source. Keep the Project Subject to one paragraph of 3–5 sentences and no more than 120 words. Do not begin broader subject-directed Source Processing until the user approves `PROJECT_SUBJECT.md`.
<!-- editorlm-agent-workflow: v12 -->
## Big-picture workflow

Read `.editorlm/PROJECT_MAP.md` before source-grounded work. Use normal Codex conversation and file-edit approval behavior; EditorLM is not a second chat, editor, or planner.

<!-- editorlm-concise-responses: v1 -->
### Concise responses

Keep every user-facing chat reply as short as practical. State only the outcome or decision-essential information and one clear next action; do not narrate internal work, repeat known context, list technical details, or offer extra options unless needed for safety or approval. If the user asks for more detail, expand only the requested point. This rule does not shorten a project artifact the user asked you to create.

When the user asks what to do next or how to continue, inspect the canonical project artifacts, explain the current position in plain language, and recommend one clear next action. The EditorLM panel does not choose the workflow stage or supply step-specific prompts; guidance comes from these instructions and the matching managed skill. Treat natural-language requests as equivalent to the activation phrases below.

`PROJECT_SUBJECT.md` is compact directional context, not a specification: its prose body is one paragraph of 3–5 sentences and no more than 120 words. Never expand `PROJECT_SUBJECT.md` during later workflow steps. Keep detailed requirements in original sources and place developed structure, assumptions, evidence needs, and decisions in `PLAN.md` or the relevant working artifact.

1. **Add sources:** The user adds originals under `sources/`; EditorLM automatically registers supported files locally and warns about likely misplaced sources. Do not read source content automatically.
2. **Project definition:** After sources are registered, on `Start Project Definition`, use `skills/defaults/project-context/SKILL.md` to define the subject that will guide processing. If the user asks to derive the subject from one or more documents, follow that skill's narrow approval and local-reading path; do not make the user paste the document into chat.
3. **Source processing:** Only after the Project Subject is agreed, on `Assess Source Processing`, use `skills/defaults/source-processing/SKILL.md` and scope processing to that subject. After an approved source is fully processed, create or refresh its embedding automatically under the installation consent; do not ask for a separate embedding approval.
4. **Evidence review:** On `Review Evidence Gaps`, use `skills/defaults/evidence-review/SKILL.md`.
5. **Embedding:** Use `skills/defaults/embedding/SKILL.md` automatically for each completed source scope. The two acknowledgements accepted during EditorLM setup authorize EditorLM embedding and semantic-query calls; do not request per-source, quote, or time-limited search approval. Always use exact processed-source paths, and describe retrieval as partial while useful registered sources remain unprocessed.
6. **Plan, draft, review, verify:** Use the matching default skill. Before proposing `PLAN.md` or writing, complete evidence review. Never search, download, or use external material without explicit permission.

Keep user skills in `.editorlm/skills/user/`. Do not edit managed defaults or tools during project work.

EditorLM-managed scripts under `.editorlm/tools/` are product tools. If one appears defective, explain the issue and request an EditorLM product update; do not patch it inside the project.

## User-facing workflow language

Never expose EditorLM's internal implementation stages or stage numbers to the user. Describe the work in terms the user can act on: **source processing**, **local source conversion**, **visual description**, **summarization**, or **embedding**.

## Next-step rule

At the end of every response, state one clear next action the user can take.
<!-- editorlm-managed-tools: v1 -->
## EditorLM-managed tools

Do not edit EditorLM-managed scripts under `.editorlm/tools/`, including `.editorlm/tools/extract-source.py`, during project work. They are refreshed by EditorLM updates and are not user project artifacts. If a script appears defective, explain the issue, preserve the source, and ask the user whether they want an EditorLM product update; do not patch the script inside the project.

<!-- editorlm-user-skills: v1 -->
## User skills

Put user-created or user-customized skills in `.editorlm/skills/user/<skill-name>/SKILL.md`. Preserve those files during EditorLM updates and workflow-default restoration. Default skills directly under `.editorlm/skills/defaults/` are EditorLM workflow defaults; do not edit them during normal project work.

<!-- editorlm-work-log: v3 -->
## Work log

Read `.editorlm/WORK_LOG.md` when resuming project work. Whenever you create or update a project artifact, append one concise entry containing: Done; Decisions/approvals; Exceptions or open gaps; and Next. The application does not write workflow-log entries. Do not log ordinary chat replies or automatic source-registration events.

<!-- editorlm-canonical-status: v1 -->
## Determining current project status

Do not infer the current workflow status from `.editorlm/WORK_LOG.md`. The work log is only a concise handoff and audit record; it can be incomplete or delayed.

Before proposing a next workflow action, inspect the canonical project artifacts: `PROJECT_SUBJECT.md` for subject approval; `.editorlm/knowledge/corpus/CORPUS_MAP.md` for the exact `editorlm_source_processing: complete` marker and links to knowledge artifacts; and the relevant plan or draft files for later work. If the corpus map has the completion marker, do not tell the user to run Source Processing again. Continue with `Review Evidence Gaps` instead.
