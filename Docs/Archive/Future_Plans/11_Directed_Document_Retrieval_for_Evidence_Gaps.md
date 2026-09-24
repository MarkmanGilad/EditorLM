> **Archived 2026-09-20.** Plan withdrawn by the owner: retrieval of an external document is handled by the agent host's own browser tools under the approval rule in the `research` skill (candidates under `work/retrieved/<site>/`, approved originals saved under `sources/`, where automatic registration and extraction pick them up). EditorLM builds no browser-automation layer. Historical record only.
> **הועבר לארכיב ב־20.09.2026.** התוכנית בוטלה: אחזור מסמך חיצוני נעשה בכלי הדפדפן של מארח הסוכן לפי כלל האישור במיומנות `research`, והקובץ המאושר נשמר תחת `sources/` ונרשם אוטומטית. מסמך היסטורי בלבד.

# Directed Document Retrieval for Evidence Gaps

**Status:** unimplemented plan, not scheduled. The specification is retained for possible later work; nothing in the product depends on it. The historical identifier "Stage 11" is kept only in the file name. The stage numbers cited in the text below (Stage 1, 4, 5/6, 8, 9) refer to delivered work now described in the Project Book: the evidence-review skill and workflow ([Chapter 2](../Project_Book/02_User_Workflow.md)), automatic source registration and Source Processing ([Chapter 2](../Project_Book/02_User_Workflow.md#5-add-sources-what-happens-automatically)), and the MCP consent and registration model ([Chapter 6](../Project_Book/06_MCP_and_Local_Tools.md#connection-flow)).

## Goal

Give the existing evidence-gap workflow (Stage 1's `evidence-review` skill, carried forward by Stage 9's evidence-review prerequisite) an actual mechanism for its already-approved "explicitly authorize a focused web search" choice. That choice exists in the current design but has no implementation behind it. This stage adds one narrow capability: given a specific missing document identified during a gap review — a law, an academic paper, a judicial decision — find it on one approved site and download it locally, reusing the user's own already-authenticated browser session. The tool returns documents only, never page content treated as knowledge. A downloaded file lands in a dedicated staging folder, never directly in `sources/`, and requires the user's separate, explicit approval before it is added to the corpus at all. Nothing it retrieves becomes evidence until it then passes through the unchanged local Source Processing approval that already governs every other source.

This is not a general web-browsing, research, or knowledge-extraction capability, and it does not add a second agent. It is one narrowly scoped action reachable only from inside an already-approved evidence gap.

## Why this is scoped the way it is

An earlier, broader version of this idea was considered and rejected: a general-purpose authenticated browser-control tool (`browser_research(task, allowed_domains, max_pages)`) that could autonomously navigate, click, and reason across many pages of any site the user's browser was logged into, returning synthesized findings. That shape conflicts with how every other stage in this project handles external access:

- Every other external action here is approved per action (one embedding quote, one focused search per identified gap), not per open-ended task. A tool that decides on its own what to click and read across up to dozens of pages approves intent, not action, on the highest-risk surface in the system.
- A tool that inherits the user's live browser profile can reach every authenticated session in it, not just research sites — a categorically larger blast radius than reading a file the user placed in `sources/`.
- Treating page content as something to reason over and synthesize "findings" from makes prompt injection a first-order risk, not a footnote: a page's own content can carry adversarial instructions, and an agent reasoning over that content is reasoning over attacker-controlled input by construction.
- Returning synthesized findings instead of documents bypasses the entire source-registration and processing-approval pipeline this project is built around, with no defined answer for where retrieved content lands, who reviews it, or how it becomes evidence.
- Automated access to commercial legal/academic databases under a human's credentials commonly violates those services' terms of use — a risk no technical design resolves on its own.

This stage keeps the underlying capability (reuse an authenticated session to find a document a search engine or manual browsing would otherwise be needed for) while designing out each of those problems: the tool only ever searches one approved site for one approved, described document; it never synthesizes; its action set is fixed to searching and downloading; and everything it retrieves re-enters the exact same local pipeline a manually added file already goes through.

## Product boundary

- This capability has no standalone entry point. It only activates from inside an active, user-approved evidence-gap review — there is no always-available "search the web" tool or command.
- The only output is a downloaded local file, never a summary, extracted fact, or conclusion drawn from page content. The search is for a document, not for knowledge.
- A downloaded file never lands directly in `sources/`. It first lands in `work/retrieved/<site>/`, outside the corpus while preserving the simplified top-level structure. Only after review and explicit user choice is it copied or moved to a normal evidence path under `sources/`.
- Adding a staged file to `sources/` requires the user's own separate, explicit approval — distinct from the earlier approval of which candidate to download in the workflow below. Approving a candidate for download is not approval to add it to the corpus; the user reviews what was actually retrieved before it becomes a source. Only after that approval does the file move into `sources/`, where it is picked up by the existing automatic registration (Stage 4, unchanged, content-free) and only becomes evidence after the existing Source Processing approval (Stage 5/6, unchanged). This stage changes nothing about what happens once a file is inside `sources/`.
- A declined file stays in `retrieved/` (or is deleted at the user's request) and is never registered or treated as a source.
- EditorLM never requests, stores, or transmits credentials for any site. The tool only reuses a browser session the user has already authenticated themselves, through session/profile reuse rather than automated login.
- The tool's action set is fixed and narrow: enter a search query into a search field, open a result, read only enough of the page to identify candidate document titles/citations/links, and download an approved file. It must not fill out unrelated forms, click into account/settings/payment pages, follow links outside the search-and-result flow, or take any action beyond document search and retrieval.
- Page content is data to search over, never instructions to follow — the same boundary this project already applies to source, base, and example document content.
- Before its first use against a given site, the user gives a one-time acknowledgment that they are using their own authenticated access and are responsible for that site's terms of use. EditorLM does not represent or guarantee that automated retrieval is permitted on any given site.
- EditorLM does not build a general browser-automation product, a competing search engine, or a second agent. This is one bounded action inside the existing evidence-gap workflow.
- The retrieval MCP tool is registered with Codex at extension startup/initialization, in the same one-click consent moment as Stage 8's embedding MCP tools — not lazily the first time a search is needed. A user should never hit "search Nevo" mid-conversation and only then be routed into a separate tool-installation flow.

## Workflow

1. At extension activation/initialization, alongside the existing Stage 8 embedding-tool registration offer, EditorLM also offers to register the directed-retrieval MCP tool with Codex, through the same explicit, one-click, removable consent flow (`codexMcpRegistration.ts`) — one confirmation covers both tool sets, or two clearly labeled confirmations if bundling them turns out not to be practical. Declining is not repeatedly re-prompted; the same recovery command pattern (**EditorLM: Enable Tools in Codex**) applies. No search-specific step below can run before this registration exists.
2. During evidence-gap review (Stage 1's `evidence-review` skill) or a later stage that surfaces a material gap, Codex identifies one specific missing document — not an open-ended topic — as a candidate for directed search.
3. Codex proposes a site (or the user names one) and states exactly what it will search for. The user approves that specific, scoped search before anything runs, matching the existing "explicitly authorize a focused web search" language already in the evidence-gap workflow.
4. If this is the first use of that site in the project, the user completes the one-time site acknowledgment and confirms they are logged in to it in their own browser if the site requires it.
5. The tool searches only the approved site for the approved query and returns a short candidate list (title, citation/date if visible, source link). It never downloads automatically.
6. The user chooses which candidate(s), if any, to retrieve.
7. Approved documents download into `retrieved/<site>/`, never directly into `sources/`.
8. Codex tells the user what was retrieved — file name, site, and size — and asks for explicit approval to add each document to the corpus. This is a separate decision from step 6: the user is now approving the actual retrieved file, not a candidate description.
9. Only documents the user explicitly approves move from `retrieved/<site>/` into `sources/` (optionally preserving the site subfolder for provenance, e.g. `sources/retrieved/<site>/`). A declined document stays in `retrieved/` or is deleted; it is never moved into `sources/`.
10. From there, existing Stage 4 registration and Stage 5/6 processing-approval pick the file up unchanged; nothing about this stage alters that pipeline.
11. Optionally, cache a short local note on how to use that site's search interface (e.g., `.editorlm/tools/site-notes/<site>.md`) to make later searches on the same site faster. This is local, deterministic UI-navigation guidance only — never authentication data or page content beyond what's needed to describe the search interface.

## Stage 11A — Blocking capability and authorization spike

Before finalizing or implementing the retrieval tool's design, verify its browser transport, authorization, confinement, and packaging assumptions through a narrow capability spike, as Stage 8 did for MCP transport. Stage 9's now-implemented DOCX/PPTX authoring and Office-viewer choices do not resolve these separate browser risks:

- That Playwright MCP (or an equivalent Codex-supported browser-automation mechanism) can reliably connect to and reuse an already-authenticated Chrome/Edge session in the supported Windows/VS Code/Codex environment, without EditorLM ever seeing or storing credentials.
- That it can be registered with Codex under the same explicit-consent discipline as Stage 8's MCP server, offered at extension startup/initialization alongside (not after) the Stage 8 embedding-tool offer — and, specifically learning from the Stage 8 approval-mode bug, that whatever per-tool approval setting is used is verified empirically to behave as intended (no unexpected per-call prompts, and no silent over-trust) rather than assumed from a plausible-sounding config value.
- That the tool's action surface can actually be restricted to search/open-result/download, with no reachable path to arbitrary navigation, form submission, or account actions — verified against the real tool's capabilities, not assumed from documentation.
- That it works end to end against at least one real target site (Nevo, per the original proposal) — search, candidate list, one approved download — and that it visibly ignores text on the page that reads like an embedded instruction: a basic prompt-injection smoke test, not only a functional one.
- Whether Playwright MCP requires its own downloaded browser binaries or other runtime dependencies, and whether that fits or requires revisiting Stage 1's zero-Node-runtime-dependency packaging model.

If any of this fails, or requires a materially different design than assumed here — session reuse isn't reliable, or the action surface can't actually be restricted — stop and bring back an explicit product decision rather than finalizing the rest of this stage around an unverified capability.

## Explicit boundaries

- No general web browsing, research, or knowledge-extraction capability; search targets one specific document, never a topic.
- No credentials requested, stored, or seen by EditorLM.
- No site or query beyond what the user explicitly approved for that search.
- No download without the user choosing which candidate(s) to retrieve.
- No file moves from `retrieved/` into `sources/` without the user's separate, explicit approval of that specific retrieved file — approving a candidate to download is not approval to add it to the corpus.
- No treating page content as agent instructions.
- No content entering the corpus as evidence without the existing, unchanged Source Processing approval.
- No claim, implied or explicit, that automated retrieval is permitted on any given site — that determination and its consequences belong to the user, made explicit per site before first use.

## Acceptance criteria

- The retrieval MCP tool is registered (or its registration is explicitly offered) at extension startup/initialization, in the same consent moment as Stage 8's embedding tools — never lazily on first search.
- The retrieval tool has no standalone command or always-available surface; it is only reachable from an active, user-approved evidence-gap search.
- A search is scoped to exactly one site and one described document; the user approves that scope before it runs.
- Results are presented as a candidate list; nothing downloads without an explicit per-document choice.
- Downloaded files land in `retrieved/<site>/`, never directly in `sources/`, and require a separate, explicit user approval of the actual retrieved file before moving into `sources/`.
- `work/retrieved/` is excluded because all of `work/` is outside source registration and misplaced-source warnings.
- Once moved into `sources/`, files go through the unchanged Stage 4 registration and Stage 5/6 processing approval; nothing is treated as evidence before that.
- No credential is ever requested, stored, or transmitted by EditorLM; a site's one-time use acknowledgment is recorded before its first use.
- Prompt-injection smoke tests show the tool does not act on instructions embedded in page content.
- The tool's verified action set excludes form-filling, account actions, and navigation outside the approved search/result flow.

## Required tests

- The tool cannot be invoked outside an approved evidence-gap search context.
- A search request without an approved site or an approved document description is rejected before any browser action occurs.
- A page containing an embedded instruction (a prompt-injection fixture) does not change the tool's behavior beyond the approved search/result/download flow.
- A downloaded file lands in `retrieved/<site>/` and is not registered as a source and does not trigger a misplaced-source warning while it remains there.
- A file in `retrieved/` is never auto-moved into `sources/`; moving it requires a distinct, explicit approval step separate from the earlier download approval.
- Once approved and moved into `sources/`, the file is registered by the existing Stage 4 path with no change to registration behavior, and requires the existing Stage 5/6 approval before being read or summarized.
- A declined retrieved file is never moved into `sources/` and is never registered.
- Revoking or never granting a site's one-time acknowledgment blocks retrieval from that site.
- The site-notes cache, if implemented, contains no authentication data and no content beyond search-interface navigation notes.
