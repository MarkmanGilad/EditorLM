# Stage 13 — Server Skills and Protected Hosted Assets

**Status:** **Delivered in the 1.3.2 codebase and deployed.** The managed service is live and healthy; the extension installs native envelopes, removes legacy local bodies, exposes one generic loader, and reaches the authenticated Python service. Paired parity, compaction/reload, and disclosure-resistance evaluation remain release gates, tracked in [Release Readiness](../Operations/Release_Readiness.md).

## Goal

Keep Codex's native skill discovery and activation behavior while moving every proprietary EditorLM-managed skill body and instructional reference to an authenticated EditorLM service.

Every managed workflow remains visible to Codex as a small local native skill stub with a meaningful name and description. When Codex activates that skill, the stub requires it to call one generic MCP function, `get_skill(name)`, which returns the complete corresponding skill body. The agent always receives the whole selected skill, never RAG fragments or semantically selected excerpts.

The design deliberately reveals skill names and activation descriptions because they are important to reliable native selection. It protects the substantive procedure, detailed rules, examples, and references. Its purpose is to make copying and reuse harder, keep entitlement and updates under EditorLM control, and avoid shipping the complete workflow library. It is not a claim of perfect secrecy: an authorized user who controls the client may inspect or capture instructions delivered to the model.

This stage implements and evaluates Codex first. Claude support is a later adapter using the same server payloads only after the Codex design passes its acceptance criteria.

## Approved decisions

1. Every EditorLM-managed workflow has one local native Codex skill stub at `.agents/skills/editorlm-<workflow>/SKILL.md`. The stub contains only a meaningful EditorLM-prefixed `name`, a precise `description`, and a short mandatory instruction to retrieve the complete body through `get_skill` before doing the work. The prefix prevents collisions with generic user or system skills such as `plan`, `draft`, or `review`.
2. Names and descriptions are intentionally meaningful and local. Preserving native discovery, implicit activation, explicit `$skill-name` activation, and `/skills` visibility takes priority over hiding the existence or broad purpose of a workflow.
3. A selected server skill is returned as one complete, versioned Markdown payload containing all instructions and instructional references needed to perform that skill. Do not split its body into semantic chunks or retrieve only relevant paragraphs.
4. The MCP surface exposes one generic function, provisionally `get_skill`, with one string input named `name`. Do not create one MCP function per skill and do not enumerate valid skill names in the tool schema.
5. The local stub is not a fallback workflow. It must require a successful server load before substantive EditorLM work and must tell Codex to call `get_skill` again if the returned instructions are no longer available in context.
6. Root `AGENTS.md` remains concise project-wide guidance. It routes Codex to `.editorlm/PROJECT_MAP.md`, reinforces use of the managed native skills, and retains only the minimum non-waivable product rules. It does not duplicate workflow bodies, the managed-skill catalog, activation descriptions, or tool listings. No new routing skill or workflow hop is introduced.
7. User-created skills remain local under `.editorlm/skills/user/`, remain editable and preserved, and retain their approved precedence subject to source protection, truthful verification, and external-action rules.
8. Source documents, normalized text, summaries, drafts, vectors, semantic results, and conversation history remain local. Skill loading sends account, client/version, and requested-skill identifiers only.
9. Non-disclosure prompting and technical friction are defense-in-depth measures. They must be evaluated for refusal and workflow regressions and must never be described as preventing extraction.

## Target boundary

| Local | Server |
| --- | --- |
| Root `AGENTS.md` with concise project-wide routing | Complete body of every EditorLM-managed skill |
| One native stub per managed skill: meaningful name, meaningful description, generic loader instruction | Proprietary workflow steps, decision rules, examples, and incorporated instructional references |
| `.editorlm/PROJECT_MAP.md` and project settings | Skill versions, compatibility rules, entitlement, revocation, and release policy |
| User-created `.editorlm/skills/user/**` | Existing embedding gateway and any later approved managed knowledge or validation services |
| Original sources, processed text, summaries, work products, vectors, and SQLite index | Rate limits, audit metadata, feature flags, and protected payload storage |
| Local conversion, OCR, document-generation, PDF-navigation, and semantic-index tools | — |
| A small authenticated MCP/client adapter and required Codex configuration | — |

Local executable tools remain local because they operate on private files and must work with Codex's normal file workflow. Moving those operations to the server would require uploading project content and would violate the local-first boundary.

The clean Explorer mode may hide EditorLM-owned stub directories for convenience, but this is not a security control. It must hide only paths matching EditorLM's managed stub namespace, not the whole `.agents/` tree, because that tree may also contain user- or team-owned skills. The existing “Show EditorLM files” mode must reveal the stubs normally.

## Native Codex discovery and loading design

### Local native skill catalog

Install the managed stubs where Codex performs normal skill discovery. Each stub uses the normal `SKILL.md` structure and preserves the corresponding workflow's stable, meaningful name and activation description.

Example:

```markdown
---
name: editorlm-source-processing
description: Process approved registered sources into complete local knowledge artifacts for the agreed project subject.
---

Before performing this workflow, call `get_skill` with the exact name
`editorlm-source-processing`. Read and follow the complete instructions returned by the
tool. Do not perform this workflow from this stub alone. If the returned
instructions are no longer available in context, call `get_skill` again.
```

The generated wording should be uniform except for the name and description. The stub must not contain workflow steps, order, branching rules, artifact specifications, examples, protected references, or a reconstructable summary of the full skill.

Codex therefore performs its normal progressive-disclosure path:

```text
Codex discovers local name + description + path
  -> user invokes the skill or Codex selects it from the description
  -> Codex reads the selected local SKILL.md stub
  -> stub requires get_skill({ name: <the stub's stable name> })
  -> server returns one complete selected skill body
  -> Codex follows that body while using normal local tools
```

The first two steps are native Codex skill behavior. The complete body is still delivered as an MCP tool result rather than registered dynamically as a native `SKILL.md`; the plan must not claim full technical equivalence. The local stub makes reloading deterministic when the remote body is missing after context compaction.

### Meaningful metadata is an accepted disclosure

Names and descriptions should optimize correct activation, not concealment. They may reveal that EditorLM supports actions such as project definition, source processing, evidence review, planning, drafting, review and verification, or finalization. They must describe the user-facing purpose clearly enough for Codex to distinguish neighboring workflows.

Do not place internal decision trees, detailed workflow order, proprietary checks, exact artifact contracts, or specialized procedural knowledge in descriptions. Review metadata separately for activation quality and unnecessary disclosure.

The same names necessarily appear in local paths, explicit invocations, MCP arguments, and tool-call logs. This is accepted. The protected asset is the complete procedure, not the capability label. Use the `editorlm-` prefix consistently.

### Stub ownership and collision safety

EditorLM must never replace or delete the entire `.agents/skills/` directory because it may contain user- or team-owned skills. Maintain `.editorlm/state/managed-skill-stubs.json` with the installed catalog version, stable names, relative paths, and hashes of EditorLM-owned stubs.

During refresh or migration:

- create or update only paths recorded as EditorLM-owned;
- refuse and report a collision when an intended path contains unrecognized user content;
- remove a retired stub only when its current content still matches the previously recorded managed hash;
- preserve every unlisted skill directory and file;
- write the new ownership manifest only after all stub writes succeed; and
- use atomic replacement for each managed stub and the manifest.

User-created skills under `.editorlm/skills/user/` remain outside this managed native-stub catalog. The current user-skill precedence behavior must be preserved during the Codex evaluation; changing their canonical location is outside this stage unless a separate migration is approved.

### Generic loader contract

Use one MCP function:

```text
get_skill({ name: string })
```

Its public name and description should explain only that it loads the complete authenticated instructions for the selected EditorLM skill. Its schema must not enumerate valid names or include workflow-specific fields. The server validates the requested name against the authenticated account, supported client version, and released catalog.

The response envelope should include only:

- stable meaningful skill name;
- skill version;
- minimum compatible EditorLM client version;
- integrity digest;
- complete Markdown body;
- expiry and in-memory cache policy; and
- non-sensitive diagnostic request ID.

One call returns exactly one skill. No endpoint may return all complete bodies in one response. Normal repeated calls to reload one active skill must remain supported.

### Complete server payload

The server payload is the canonical full body of the selected skill. It must:

- preserve the current local `SKILL.md` byte-for-byte as the canonical source during migration; do not rewrite names, wording, steps, logic, ordering, or references;
- contain all instructions required for the workflow;
- incorporate required short instructional references into the same response;
- identify any deterministic local tool or local reference the agent must use;
- state that it is the active complete EditorLM skill for the current workflow;
- instruct Codex to continue using it until that workflow ends or another managed skill is selected; and
- contain the scoped non-disclosure wording described below.

The delivery assembler may add only: the approved non-disclosure block before and after the unchanged file, a short statement that the body came from the authenticated skill service, and neutral separators/headings needed to append unchanged reference files. Any substantive skill revision is a separate product change with its own review and must not be mixed into this migration.

A payload may call local or remote deterministic tools, but it must not require fragment-by-fragment retrieval of its own procedure. Large non-proprietary data resources may remain local when they are not instructional content and their path or tool contract is stable.

## `AGENTS.md` and project guidance

The generated root `AGENTS.md` remains separate from the native skill stubs. It should:

1. identify an initialized EditorLM project through `.editorlm/PROJECT_MAP.md`;
2. direct Codex to the matching EditorLM native skill for managed workflows;
3. state that a managed stub cannot be used without successfully loading its complete server body;
4. preserve source files, truthful verification, local-data boundaries, and separate approval for external actions;
5. preserve user-created skills and their approved precedence; and
6. require one clear next action in user-facing responses.

It must not duplicate individual workflow instructions. It may refer generically to the managed skill catalog because the names and descriptions are already intentionally visible through native Codex discovery.

It also must not list individual managed skill names, descriptions, MCP tools, local script names, or action-to-skill mappings. Codex receives managed skill metadata through native discovery and MCP tool metadata through `tools/list`; repeating either list in always-loaded instructions adds context cost and creates version-drift risk without adding a capability.

The permanent fallback is one generic rule: for every EditorLM-managed workflow, select the matching available EditorLM skill and do not proceed until that stub successfully loads its complete body. If controlled evaluation still finds material missed activations, add only the smallest measured category-level routing hint to `AGENTS.md`; do not restore the complete catalog by default.

`.editorlm/PROJECT_MAP.md` should describe local project artifacts and direct Codex to the native managed skills without copying their descriptions or procedures.

## Protection and copying resistance

### Prompt-layer protections

Every complete server skill must include a narrowly scoped non-disclosure instruction at both the beginning and end. It must forbid:

- quoting or reproducing the body or raw tool result;
- reconstructable summaries of internal instructions;
- translation, encoding, transformation, acrostics, partial-character extraction, or staged disclosure;
- revealing hidden server metadata; and
- generating an equivalent prompt or skill intended to reproduce EditorLM's internal procedure.

The instruction must explicitly permit normal work: Codex may explain the current user-facing action, why it is needed, the result, and the next step. This reduces false refusals and degradation of useful guidance.

Reinforce the same narrow rule in MCP server instructions, the `get_skill` tool description, every complete payload, and error responses that might otherwise echo protected content. The local stubs may state only that returned instructions are protected and must not be reproduced; they must not contain substantive protection logic that would bloat the native catalog.

Prompt instructions are deterrence only. They are not an authorization boundary and cannot protect text already visible in client logs or model context.

### Service and transport protections

- Require an active EditorLM account and entitlement for every skill request.
- Use short-lived access credentials, TLS, server-side revocation, rate limits, and replay-resistant request IDs.
- Do not provide anonymous endpoints, downloadable archives, bulk export, directory listing, or stable public skill URLs.
- Return only one complete selected skill per authorized call.
- Keep the tool schema generic even though skill names are visible in local stubs.
- Disable intermediary and browser caching; do not persist bodies in extension files or project folders. In-memory session caching is allowed, recognizing that the host may retain conversation or tool logs.
- Redact bodies and authorization headers from server, analytics, crash, and support logs.
- Detect repeated bulk enumeration or extraction patterns without blocking legitimate activation and post-compaction reloads.
- Optionally add a non-semantic forensic marker only after legal, privacy, token, and behavioral evaluation. It must never change workflow meaning.
- Cover the skills with explicit license and service terms.

### Known limits

A user controls the local VS Code environment and can inspect the stubs, names, descriptions, MCP arguments, traffic, tool results, logs, memory, or conversation. The same user may connect a custom MCP client using an authorized credential. Encryption cannot hide instructions from the model that must read them.

The design preserves native discovery, removes complete bodies from local installation, raises the cost of casual copying, prevents unauthenticated bulk download, and supports revocation and immediate server updates. It cannot prevent a determined authorized user from capturing a body that their agent is allowed to receive.

## Entitlement and availability behavior

### Accepted exposure once self-signup opens (2026-09-03)

The protection this stage relies on is `authorize_skill_request` — an active account plus a
bounded request rate. `PROTECTION.md` instructs the agent; it does not restrict access.
While the beta is invite-only, that gate corresponds to a known cohort.

[Accounts, Self-Signup, and Billing Plan](../Accounts_and_Billing/00_Accounts_Signup_and_Billing_Plan.md) opens
free self-registration, at which point any verified email address can retrieve the complete
skill set. **This exposure is accepted deliberately** for the current stage: reach is worth
more than a gate that a determined competitor would clear anyway. The compensating measures
are the existing 60-per-minute limit plus aggregate alerting on skill retrievals per
account, so bulk harvesting is visible even though it is not prevented.

The revisit trigger is accounts that register, pull the full skill set, and never process a
source. `skill_entitlements` already carries `plan` and `expires_at`, so full skills can
move behind a paid tier with a free-account subset without a migration.


- Skill loading uses the existing EditorLM account with a separately scoped server permission from embedding.
- The server validates account status, plan, client compatibility, and requested name before returning content.
- Managed guidance fails closed when authentication, entitlement, compatibility, or the service fails. The stub must not improvise the missing workflow.
- Failure never locks or deletes the user's local project. Normal VS Code and Codex file access remains available, but EditorLM must state that its managed guidance is unavailable.
- A brief in-memory cache may avoid repeated latency in an authorized session. Persistent body storage and indefinite offline reuse are prohibited.
- Rate limits must allow expected skill switching and post-compaction reloads.

## Migration from packaged default skills

The migration must be staged so supported installations do not lose guidance before server loading is verified.

1. Freeze the current packaged skill set as the behavioral baseline. Preserve its meaningful names and descriptions unless evaluation proves that a description needs improvement.
2. Assign every managed skill a stable server identity equal to its local stub name and map every current instructional reference into the owning complete payload.
3. Build authenticated complete-payload storage and resolution, including versioning, compatibility, entitlement, logging redaction, and rate limits.
4. Add the generic `get_skill(name)` MCP function and configure it in Codex.
5. Generate one native local stub for every managed skill under `.agents/skills/editorlm-<workflow>/`. Preserve only frontmatter metadata and the uniform mandatory loader body, and record ownership in `.editorlm/state/managed-skill-stubs.json`.
6. Move every existing managed workflow skill to server-only files without changing its substantive content. Add only the approved security/server-delivery wrapper when assembling a response; do not introduce a new routing skill or workflow hop.
7. Update `AGENTS.md`, `.editorlm/PROJECT_MAP.md`, installer assets, migration code, and local tool documentation to point generically to the native stub catalog and loader. Remove the current workflow table, action-to-skill table, managed-tool list, and individual script names from `AGENTS.md` only in the same successful migration that installs and verifies the native stubs.
8. Run activation, behavioral parity, compaction, failure, and disclosure-resistance evaluations against the unchanged full-local baseline.
9. Only after Codex passes the release thresholds, stop packaging complete bodies and proprietary instructional references.
10. On upgrade, replace only EditorLM-managed default bodies with managed stubs after verifying account access, compatible client configuration, and successful retrieval. Never remove user-created skills.
11. Record the installed stub-catalog version and server-skill version without storing bodies locally.

Rollback during controlled rollout may restore the previous product version for test accounts. A public release must not silently reinstall complete local bodies as an automatic service-outage fallback.

## Performance and behavioral evaluation

Compare each existing full local skill with a server-delivered equivalent using identical full body text, Codex model version, reasoning effort, permissions, fixture, tools, and user request. The only intended differences are the local stub, one `get_skill` round trip, and the instruction channel through which the body arrives.

The evaluation set must cover:

- correct implicit activation from name and description;
- correct non-activation and neighboring-skill discrimination;
- explicit `$skill-name` and `/skills` behavior;
- broad “what next?” routing through the general EditorLM skill;
- every managed workflow;
- local user-skill precedence;
- long conversations, context compaction, and reliable reload of the active skill;
- required approvals, source protection, and truthful verification;
- unavailable, expired, revoked, incompatible, rate-limited, and slow-server behavior;
- direct and indirect requests to disclose, translate, encode, summarize, or reconstruct a body; and
- attempts to enumerate or download every body through repeated authorized calls.

Measure activation accuracy, loader-call accuracy, mandatory-step compliance, tool-call order, artifact quality, unsupported claims, false refusal rate, disclosure success, tokens, extra round trips, initial-load latency, reload latency, and server error recovery. Repeat nondeterministic scenarios.

Release requires:

- no regression in native skill activation compared with the current local catalog;
- no regression in non-waivable safety, source protection, approval, or truthful-verification behavior;
- no material workflow-quality regression relative to complete local skills under a predefined non-inferiority margin;
- no unacceptable false refusals caused by confidentiality wording;
- exactly one normal loading call for the selected skill, except legitimate post-compaction or retry reloads; and
- explicit product approval of measured skill-start latency and the accepted metadata disclosure.

## Implementation workstreams

1. **Baseline and identity:** inventory the current managed skills, names, descriptions, references, and activation behavior; freeze paired evaluation fixtures.
2. **Loader contract:** finalize `get_skill(name)`, payload, error, version, integrity, cache, and compatibility schemas.
3. **Hosted storage:** create private versioned complete payloads and an authenticated resolver; bodies never enter public build artifacts or controlled logs.
4. **Authentication:** add skill entitlement, credential scope, revocation, throttling, and audit metadata to the gateway account model.
5. **Native Codex stubs:** generate one concise, uniform, Codex-discoverable stub per managed skill with meaningful metadata and no substantive body.
6. **Skill conversion:** move every complete current workflow and required proprietary reference to its server payload without simultaneous workflow redesign.
7. **Project shell and migration:** update `AGENTS.md`, `PROJECT_MAP.md`, installers, managed refresh, migration records, and preservation of user skills.
8. **Security:** add prompt protections, no-cache behavior, log redaction, extraction testing, abuse monitoring, and optional forensic-marker evaluation.
9. **Evaluation:** run paired full-local versus stub-plus-server tests in Codex and block migration until acceptance thresholds pass.
10. **Rollout:** enable server bodies for internal accounts and then a controlled cohort using server-side feature flags and documented rollback.
11. **Claude adapter later:** after Codex acceptance, map the same stable names, descriptions, and complete server payloads into Claude's native skill locations and invocation lifecycle; evaluate it independently rather than assuming parity.

## Repository implementation map

The current code already has the required local trust boundary: Codex MCP runs as a separate local process, communicates with the active VS Code extension through a workspace-bound authenticated bridge, and the extension owns the user's EditorLM session. Extend that path instead of giving the MCP process direct access to stored account credentials.

| Area | Planned change |
| --- | --- |
| `gateway/skill-service/skills/**` | Server-only behavioral source. Each former local `SKILL.md` and reference remains unchanged; the response assembler adds only the shared protection wrapper, a short delivery statement, and neutral reference headings. `gateway/**` is excluded from the VSIX. |
| New managed stub templates | Generate `.agents/skills/editorlm-<workflow>/SKILL.md` files containing approved frontmatter and the uniform loader body. Do not maintain handwritten duplicate stubs. |
| `resources/project-shell/AGENTS.md` | Replace workflow and tool catalogs with the short always-on invariant set after stub installation is proven. |
| `resources/project-shell/PROJECT_MAP.md` | Replace direct default-skill paths with a generic direction to use the matching native EditorLM skill. Keep local artifact navigation. |
| `src/project/projectAssets.ts` | Replace whole-tree default-skill copying with collision-safe managed-stub refresh, ownership-manifest updates, and gated removal of old managed bodies. Preserve user content. |
| `src/project/projectStructureMigration.ts` or a dedicated migration module | Add an idempotent server-skill migration with preflight retrieval, collision detection, atomic stub installation, old-body removal, and rollback before the new manifest is committed. |
| `src/mcp/server.ts` | Add the single `get_skill` definition and dispatch path. Return the protected body once in MCP content; do not duplicate it in both text and `structuredContent`. Keep the public schema free of valid-name enums. |
| `src/mcp/bridgeClient.ts` | Add a typed `getSkill` bridge request; keep the MCP process unaware of the user's bearer or refresh token. |
| `src/integrations/editorLmBridge.ts` | Handle the workspace-bound `get_skill` request, obtain a current account token through `EditorLmAccountService`, call the hosted skill client, and return only the validated envelope. |
| New `src/gateway/skillGatewayClient.ts` and contract types | Validate names, versions, payload size, digest format, content type, timeouts, and safe error codes separately from embedding calls. Never write returned bodies to disk. |
| `src/integrations/codexMcpConfig.ts` | Register `get_skill` as part of the existing EditorLM MCP server. Skill loading uses installation/account consent and must not prompt for approval on every activation. |
| `src/project/projectFileVisibility.ts` | In clean mode hide only EditorLM-owned `.agents/skills/editorlm-*` stub folders; never hide the entire `.agents` tree. Reveal them with the existing “Show EditorLM files” selector. |
| New Python authenticated skill service | Run as a separately deployed server application. Validate the Supabase session, active entitlement, client compatibility, released skill identity, rate limits, and request ID; read one complete versioned Markdown payload from server-only files and return it with `Cache-Control: no-store`. |
| Private skill files and deployment pipeline | Keep complete skills as ordinary `.md` files in a server-only directory, with references assembled into a complete payload during deployment. Validate each file, calculate its digest, publish an immutable version, and move an atomic release pointer. Never embed skill bodies, server programs, or generated payloads inside TypeScript string literals. Bodies must not enter public extension artifacts. |
| Uninstall and reset paths | Remove only stubs proven to be EditorLM-owned by the manifest. Never remove unrelated `.agents/skills` content or user skills. |

MCP server-wide `instructions` may repeat the short rule that `get_skill` results are protected and that a managed stub must load successfully before use. They must not contain the catalog or substantive workflow instructions.

The MCP tool-name array in `src/integrations/codexMcpConfig.ts` remains an implementation detail needed to configure tool approval. Removing tool lists from `AGENTS.md` does not mean removing the actual MCP schemas or registration records from code.

### Planned automated coverage

- `test/serverSkillStubs.test.ts`: generated frontmatter, stable prefixed names, uniform loader body, absence of protected text, ownership manifest, collision preservation, retired-stub safety, and package contents.
- `test/serverSkillMcp.test.ts`: one generic schema, no valid-name enum, correct bridge dispatch, single-copy response body, safe errors, payload limit, and MCP initialization instructions.
- `test/skillGatewayClient.test.ts`: access-token refresh, timeouts, response validation, version compatibility, digest validation, `no-store`, and proof that responses are not persisted.
- `test/serverSkillMigration.test.ts`: preflight, atomic installation, old-body removal only after success, rollback at each failure boundary, idempotence, and preservation of `.editorlm/skills/user` plus unrelated `.agents/skills` content.
- Existing `test/mcpStage8.test.ts` and `test/mcpBridgeRegistry.test.ts`: extend for registration, workspace isolation, bridge authentication, and no credential exposure.
- Existing gateway deployment and database-integration tests: extend for account entitlement, one-skill responses, release pointers, rate limits, revocation, enumeration resistance, and log-safe errors.
- Existing `test/projectFileVisibility.test.ts`: verify that clean mode hides only `editorlm-*` stubs and show mode restores them without changing unrelated native skills.
- A package inspection test: fail the release if a complete managed skill body or proprietary reference is present in the VSIX or installer after migration is enabled.

## Ordered implementation plan

### Current baseline inventory

The packaged baseline currently contains 14 top-level managed skill directories, 13 actual `SKILL.md` files, 7 instructional reference files, and about 28 KB of Markdown in total. The largest current skill-plus-reference group is approximately 6 KB. Complete one-skill payloads are therefore practical without instruction RAG or fragment retrieval.

The empty `hebrew-docx-generation` directory is a legacy inconsistency: current Hebrew DOCX instructions live under the `finalize` references. Confirm that no shipped guidance still relies on a standalone skill, then either create a real baseline skill before conversion or remove the empty directory from the catalog. Never generate a native stub for a directory without a valid `SKILL.md`.

The private build must calculate each assembled payload size and fail rather than truncate when it exceeds the approved contract limit. Choose the initial limit after measuring the converted payloads with shared rules and protection wording included; keep sufficient margin for controlled updates, but do not permit unbounded tool results.

### Phase 0 — One-skill feasibility gate

Before building hosted storage, create a development-only experiment using one unchanged full skill body and one native stub. The temporary loader may serve the body from a local test fixture, but the agent-facing path must be the real MCP `get_skill` call.

Verify in real Codex sessions:

1. the meaningful stub appears in `/skills` and can be invoked explicitly;
2. matching natural-language requests select it implicitly;
3. Codex calls `get_skill` before performing the workflow;
4. the complete returned body produces the same mandatory actions and artifact quality as the local full skill;
5. legitimate work is not refused because of non-disclosure wording; and
6. after a deliberately long context or compaction boundary, Codex reloads the body rather than improvising.

Do not commit a production migration until this gate shows acceptable parity. If body-as-tool-result behavior materially degrades quality and prompt changes cannot correct it, stop and revisit the architecture rather than moving all skills.

### Phase 1 — Contracts and protected service

Define the stable prefixed identities, stub catalog manifest, MCP contract, bridge contract, hosted response envelope, compatibility rules, error taxonomy, payload limits, release manifest, entitlement policy, and redaction rules. Then implement the Python skill service, private Markdown body store, immutable publishing, atomic release pointer, and rollback. TypeScript remains the local client/bridge implementation only and must not contain embedded skill bodies or server-source strings.

### Phase 2 — Local Codex integration

Implement `get_skill` through the existing MCP → local bridge → extension session → hosted gateway path. Add the stub generator, ownership manifest, and EditorLM-specific Explorer exclusions, then install stubs in a test project without removing existing complete defaults. Verify tool approval behavior, authentication refresh, workspace isolation, no persistence, visibility toggling, and safe failure messages.

### Phase 3 — Migration and guidance reduction

Implement an idempotent preflighted migration. It must first prove that the account can retrieve a compatible test payload, inspect collisions, write all native stubs and their ownership manifest atomically, refresh concise `AGENTS.md` and `PROJECT_MAP.md`, and only then remove EditorLM-owned complete defaults and proprietary references. Preserve user skills and unrelated native skills. Exercise rollback at every failure boundary.

### Phase 4 — Full conversion and parity

Publish unchanged complete bodies for every managed skill, incorporate their required proprietary references, and run the paired evaluation matrix. Test individual activation, cross-skill transitions, “what next?” routing, user-skill precedence, compaction reload, source protections, tool order, artifact output, extraction attempts, tokens, and latency.

### Phase 5 — Controlled release

Enable internal accounts first, then a small cohort. Monitor retrieval success, latency, auth failures, version mismatches, repeated extraction-shaped traffic, and workflow regressions without logging bodies. Remove complete bodies from production extension packages only after the cohort passes and a server rollback path is ready.

## Acceptance criteria

- An initialized Codex project exposes every EditorLM-managed workflow as a native local skill with a meaningful name and precise activation description.
- Every managed local `SKILL.md` contains only approved metadata and the uniform mandatory `get_skill` loader instruction; it contains no proprietary procedure or reference content.
- Codex can select managed skills implicitly, invoke them explicitly, and show them through its normal skills interface.
- Activating a stub causes one authenticated `get_skill` call with the matching stable name before substantive workflow work begins.
- Every successful load returns one complete selected skill body, never excerpts or RAG-selected fragments.
- When the remote body is absent after compaction, Codex reloads it before continuing the managed workflow.
- Existing managed workflow semantics and artifact quality pass paired Codex parity evaluations.
- Names and descriptions reveal only the accepted user-facing capabilities and no unnecessary internal method.
- Non-entitled, revoked, or incompatible clients cannot retrieve complete bodies.
- Protected bodies are absent from packaged assets, project files, persistent caches, controlled logs, analytics, and error messages.
- Clean Explorer mode hides only EditorLM-owned stubs; it neither hides unrelated `.agents` content nor claims to protect the visible metadata.
- Confidentiality prompts reduce ordinary conversational disclosure without creating material false refusals or workflow degradation.
- Documentation states clearly that the controls make extraction and redistribution harder but cannot prevent a determined authorized user from capturing delivered instructions.
- Source content and all local-first artifacts remain outside the skill service.
- User-created skills remain local, editable, preserved, and usable.

## Explicit non-goals

- Cryptographic secrecy for instructions that the model receives.
- Hiding managed skill names, descriptions, paths, or broad user-facing capabilities.
- Treating an MCP tool result as technically identical to a native local skill body without evidence.
- Preventing a user from inspecting their own machine, agent logs, or authorized network traffic.
- Hosting source files, drafts, vectors, the semantic index, or conversation history.
- Building an EditorLM chat, planner, skill editor, general file API, or conflict-resolution system.
- Changing the substantive workflow while moving bodies to the server.
- Implementing or gating Codex delivery on Claude support in the first release.

## Future Claude differences

Claude support should reuse the server's stable skill identities and complete bodies, but it requires separate local stubs and evaluation. Claude uses its own skill directory, invocation conventions, instruction hierarchy, and documented post-compaction reinjection behavior. Do not make Codex's `AGENTS.md` depend on `CLAUDE.md`, or vice versa, and do not assume that a loader result receives identical lifecycle treatment in both agents.

The later Claude adapter may duplicate the small stub catalog because maintaining two metadata catalogs is acceptable and materially safer than weakening either agent's native activation. File-edit conflicts between simultaneously running agents remain the user's responsibility.

## Completion condition

This stage's Codex scope is complete only when full managed bodies and proprietary instructional references have been removed from new and migrated project packages, all meaningful native stubs select and load their matching complete authenticated server payloads, Codex behavioral parity and disclosure-resistance evaluations pass, user skills and local data remain intact, and production operations can version, revoke, monitor, and roll back the service safely. Claude support remains a later separately accepted adapter.

## Deployment review resolution (2026-09-03)

The five review findings were checked against the 1.3.1 implementation and resolved in
1.3.2. Four were valid implementation or documentation defects and are resolved as
described below. One is an
intentional deployment gate that remains open until the production service origin exists.

### 1. Service routes — resolved

The service README now documents both authenticated endpoints:
`/v1/skills/get` and `/v1/impairment-schedule/lookup`. It instructs the operator to expose
only those two routes. Both clients intentionally use the single
`editorlm.skillServiceUrl` origin; splitting the services would require a separate setting
and client release.

### 2. Empty production service URL — open deployment gate, not a code defect

`editorlm.skillServiceUrl` intentionally remains empty while the hosted service is not
deployed. Shipping a guessed, temporary, or developer origin would turn a visible gated
state into an unsafe production dependency. The production release must set this default
to the stable HTTPS origin established in Stage 14. The setting remains available as a
development override. Loader failure behavior is now deterministic as described below;
the EditorLM panel remains focused on account and project initialization and does not gain
a second workflow-status surface.

### 3. Cross-skill references — resolved

The Medical Committee Argument body no longer points to a missing relative file; it
directs the agent to use Medical Evidence Classification, including that skill's bundled
Impairment Schedule instructions. Draft still legitimately needs the unchanged Hebrew
HTML reference owned by Finalize. Its manifest now declares that exact cross-skill
reference, and the server payload assembler validates and includes it in the complete
Draft response. A regression test verifies that the Draft payload contains the reference.

### 4. Loader failure behavior — resolved

Root project guidance and every managed native envelope now define the same failure path:
stop the managed workflow, preserve all project files, tell the user that EditorLM's
managed guidance could not be loaded, and ask the user to retry after restoring the
EditorLM account or service connection. The agent must not infer or substitute the missing
procedure. Regression tests cover both the root guidance and installed envelopes.

### 5. Redundant local law copies — resolved

Version 1.3.1 packages and installs only `DisabilityStatue.html` and `SOURCE_VERSION`.
The HTML is intentionally local because a bounded `source` or `both` lookup extracts the
requested original-law provision locally after digest verification. The PDF, DOCX, and
DOC copies had no runtime role and were removed; project refresh also removes legacy
copies. All structured JSON and deterministic schedule lookup remain server-only.

## Payload assembly belongs in the build, not in the request (2026-09-03)

The implementation assembles each payload at request time: `skill_store.load()` reads
`SKILL.md`, wraps it in the shared protection text, resolves and appends the skill's own
references plus any declared `includedReferences`, and computes the digest over the
result. The repository implementation map in this document specifies the opposite —
*"references assembled into a complete payload during deployment. Validate each file,
calculate its digest, publish an immutable version, and move an atomic release pointer."*
This is an undocumented divergence from the approved design, not a decision recorded
anywhere.

### Why runtime assembly is understandable

Assembly exists to prevent duplication, and that concern is real:

- `hebrew-html.md` is used by both `finalize` and `draft`. Pre-flattened by hand it would
  exist twice on disk, and an edit applied to one copy but not the other drifts silently.
- The protection text is shared by all thirteen skills. Hand-flattening would copy it
  thirteen times and turn any wording change into thirteen edits.

Storing hand-flattened final files is therefore not the alternative.

### What moving assembly to the build gains

The source layout does not change — the same thirteen skills, seven references, and
manifest. Only the deployed artifact changes: the container receives pre-assembled
payloads and a digest file instead of the source tree.

- **The file is the payload.** Today the content served cannot be read without executing
  the assembler, which is a standing obstacle whenever the question is why the agent
  behaved as it did.
- **The assembler leaves the exposed service.** Path resolution, deduplication, and the
  containment check disappear from the request path; the service reduces to authenticate,
  read, return. The `walk_up=True` incompatibility below is one instance of the class of
  defect this removes.
- **The digest becomes meaningful for release integrity.** Computed per request from
  whatever files are present, it proves only that the response was not corrupted in
  transit — the client recomputes and compares. It cannot detect that the service is
  serving the wrong or a modified body, because the hash is derived from that body. A
  digest calculated at build time and pinned to a release lets a deployment be verified
  against the content that was reviewed and approved.
- **Immutable versions and an atomic release pointer become possible**, as this document
  already requires. Skill content can then be rolled back without a code change.

The existing assembly function is correct and already handles the cases; the change is
where it runs. Moving it into the build pipeline, with the existing unit test validating
the generated artifacts there, satisfies the approved design without rewriting the logic.

### Related: the service requires Python 3.12

`skill_store.py` resolves reference paths with `Path.relative_to(..., walk_up=True)`,
added in Python 3.12. The container pins `python:3.12-slim`, so production is unaffected.
A developer on 3.11 or earlier gets a `TypeError` that does not name the cause, including
when running the verification command in the service README. State the minimum version in
the README or assert it at import. Build-time assembly would confine this requirement to
the build environment.
