> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Topic: source records, approvals and identity

Load before completing a source, reporting a summary, recording an approval or waiver, or acting on `identity_unresolved`, `processing_recovery_needed`, `path_collision` or `agentMaintenance`. Parameter shapes are in the `editorlm_update_source_record` schema; Source Summary owns the summary-policy reference.

## Source registry

- The source registry is an internal implementation store. Do not read or edit `.editorlm/state/source-registry.json` directly. The agent-facing authority for the registered corpus is `CORPUS_MAP.md`.
- Managed conversion, OCR, review, coverage, correction, and embedding tools publish their own lifecycle state. Do not call `editorlm_update_source_record` merely to duplicate one of those tool results.
- Use `editorlm_update_source_record` only to publish an allowed agent-owned record value: a description, summary state or path, summary requirement, explicit approval, identity decision, or context summary. Follow the tool schema and the current returned version.

## Corpus Map

- `CORPUS_MAP.md` is the authoritative agent-facing map of registered sources, their recorded state, and available artifacts. Use it for corpus navigation and state. Never write to it or update it directly.
- Every saved registry change regenerates `CORPUS_MAP.md` automatically. Call `editorlm_update_corpus_map` only to retry a reported rendering failure; it is never a state-update tool.

## Completion and summaries

- Source completion requires current canonical text, applicable locations, a description and the registered summary policy. Required sources need a combined summary; valid law/regulation waivers do not. Follow the Source Summary policy reference.
- Report the registered summary requirement, description and completion together. The tool stamps the verified version hash and current time; do not supply policy-internal identity fields. Agent law classification requires current canonical ranges, and a user decision requires the exact request quote.
- `summaryComplete: true` reports the combined summary (path, description and context at the checked canonical version) independently of pending mandatory reviews; it validates the file and line references without closing completion. `summaryComplete: false` retracts that report. `complete: true` keeps the full completion checks.
- A waived source has no active summary or context paths; revoke the waiver before creating a summary. Use scoped status to reconcile a managed source after conversion; unscoped status reports registered readiness only. Retrieval availability comes from project and embedding status, not from the map's waiver line.

## Recording approvals

- Record an explicit user approval separately with its authorized domains, exact current scope, existing summary contexts, maintenance choice and exact request quote. The tool stamps identity and time and keeps each scope separately; it neither executes work nor proves consent. Record an approval the user already gave without asking again.
- Record detail exposes approvals and derived maintenance scopes. A bounded scope whose content changed needs a newly approved mapping before execution; report it with `replacesApprovalIds` for the active earlier-version bounded approvals, preserving their domains and contexts. Historical approvals stay immutable; their maintenance references move to the new approved scope.
- Status `agentMaintenance` lists pending completion or summary work under recorded continuing approvals: read the referenced approval in record detail before continuing. `propose_scope_mapping` requires a precise new scope and user approval; `canonicalTextUsable: false` means local publication is still needed. Status reads never execute or approve work. Under a bounded continuing approval, source updates need explicit current-location mapping; never infer whole-source permission.

## Identity, moves and recovery

- Indexed occurrences keep source identity, content version and canonical revision. A verified same-version rename or restore updates paths only and preserves identity, vectors, approvals, registered summary paths, canonical text and retained evidence. A separate identical copy needs its own approved embedding publication, which may reuse exact paid vector inputs. Deleted or stale identities do not become eligible through a replacement at the same path; excluded folders are not restoration candidates. Ordinary saves register only the changed paths; structural batches and explicit full reconciliation use the current inventory. After a rename, reload the OCR queue before submitting a page, because its revision changed.
- `identity_unresolved` means several identities or files match. Do not process, inherit approvals or open the file as evidence. Use the returned inquiry to explain the candidates and obtain the user's decision, then submit the current inquiry revision, the selected identity (or a separate new source without inherited approvals) and the exact request quote without a content version. Stale inquiries and changed bytes are rejected; an identical retry is allowed. Changed content at a path whose deletion was already committed also needs a decision before the old identity is restored.
- `processing_recovery_needed` preserves identity and remaining artifacts when a move or restore exposes missing or invalid processing files. Follow the returned extraction or OCR action within the approved scope; do not repair managed files manually or erase old products. Valid canonical text stays usable while only review metadata needs recovery; completion stays pending until status shows current artifacts. OCR recovery reuses compatible raw outputs, rebuilds a missing image without repeating recognition and preserves corrected transcriptions for the unchanged source and page mode; a confirmed raw transcription stays confirmed only while its bound text hash matches. If recorded decisions or required visual evidence cannot be recovered, processing stops before replacing canonical text: preserve the evidence and resolve the specific gap rather than requesting every page again.
- `path_collision` lists conflicting physical spellings. Ask the user to rename one file, then refresh registration and status; never choose a spelling silently.
