# Local Project Token Usage

Status: verified Windows/VSIX candidate 2.0.22 on 2026-09-06; no live installation performed.

Release 2.0.22 makes Refresh usage a filled primary button before hover; its
behavior and measurements are unchanged. Includes the 2.0.21 guarded migration.

Release 2.0.20 adds project-history prioritization and persistent project identity.
The earlier 2.0.19 binaries do not contain these fixes.

## Approved scope

The local Account page displays current-project token usage, separate from the
account allowance: totals by agent and model, agent subtotals across models, and
daily input/output/cache-read/cache-creation/total counts. There are no prices,
cost estimates, price lookups or additional provider calls. Changing the EditorLM
account does not reset the project's usage history.

## Isolation and persistence

- A bounded worker reads local Codex/Claude JSONL usage metadata. It imports only
  records attributable to the current project or its subdirectories. It stores
  no prompts, messages, document text, vectors, credentials or account email.
- `.editorlm/usage.sqlite` is a separate, versioned ledger with hashed event IDs,
  timestamps, models, token counts, hashed input-file cursor IDs and allowlisted
  parser state. Cursor advancement and imported events commit together. Replayed
  messages, copied logs and repeated refreshes do not add consumption twice.
  Collected history survives removal of the host log. A project timezone is fixed
  on first collection and used for daily grouping.
- `.editorlm/project-identity.json` holds an immutable random UUID, creation time
  and hashes of the original path and physical directory instance. Project initialization creates it best-effort;
  usage collection adopts existing projects when it is absent. Identity-storage
  failure cannot fail setup, login or source processing. Invalid IDs are not
  overwritten. The usage ledger binds to exactly one UUID and rejects a mismatched
  identity instead of merging or erasing data. Embedding index/query calculations
  and account allowance are unchanged.
- Reopening, changing accounts, reinstalling project settings, moving a folder,
  or restoring its complete backup retains the ID and collected totals. Deleting
  the project and creating a new one at the same path without the identity creates
  a new UUID. A copied folder carrying the identity is the same logical project,
  not automatically an independent case; no cross-machine synchronization exists.
- Agent logs do not natively carry this UUID. Import therefore uses hashed
  directory/time windows tied to the identity. Version 2.0.21 can extend the original
  unchanged location window to the current folder's creation time when physical
  directory identity matches and both PROJECT_MAP.md and the existing usage ledger
  predate UUID creation, with consistent creation-time ordering. New initialization,
  moves, restored directories, symlinks and ambiguous metadata do not qualify.
  This narrow upgrade migration replays cursors transactionally without duplicating
  imported events or changing the UUID. Other pre-identity usage is not assigned.
  Already imported legacy counts are preserved, explicitly
  labelled as earlier path-only attribution, not retroactively verified. Embedding
  records stored inside the project's index/journal remain importable.
- Moves and restored directory instances close their earlier location window at
  its last observation and open a new window at detection. Collected events remain
  intact and replays deduplicate; unobserved gaps are conservatively excluded.
  Thus an old path reused by another case does not extend the old project's window.
  This is local observed attribution, not a guarantee that all past agent activity
  can be recovered. Back up the complete `.editorlm` directory, not only the UUID.
- The worker starts 15 seconds after activation and refreshes every two minutes,
  only in a single trusted local initialized project. The account page also
  offers Refresh usage. Its status, worker and busy flag are separate from email,
  browser-account, balance and sign-out actions. A worker failure is a usage-only
  error. Reads are limited to 64 MiB per pass, 8 MiB per JSON line, eight directory
  levels and bounded history discovery; workers have a 45-second timeout and a
  192 MiB heap limit. Incomplete tail lines resume on a later pass.
- Header probes prioritize the current project's histories ahead of unrelated
  backlog (up to 128 KiB per header and 16 MiB total probe bytes). A session body
  gets at most 16 MiB of the 64 MiB pass so a large Codex file cannot starve Claude.
  Unknown and foreign-header histories remain eligible afterwards because sessions
  can change working folders; actual records and identity windows decide attribution.
- Codex discovery uses `CODEX_HOME` or `~/.codex`, including sessions and archived
  sessions. Claude uses `CLAUDE_CONFIG_DIR` or `~/.claude/projects`, including
  subagent logs. Only environment overrides visible to the extension are used;
  custom extension-only roots and other machines are not silently guessed.
- Existing source-batch measurements are read through a **read-only** connection
  to `index.sqlite`, with no schema migration and no waiting on its write locks.
- After a semantic query returns a valid vector, one narrow observation call
  appends only a hashed original request ID, date, model and measured token count
  to `.editorlm/query-usage.jsonl`. Recovery uses the original request ID for
  deduplication; a local cache hit records nothing. The helper catches all storage
  errors, so recording cannot fail the search. The existing request, recovery,
  ranking, permissions and cache behavior are unchanged. The helper is under
  `embedding/`, already included in the retained MCP runtime; no installer/runtime
  assembly changes are needed.
- The existing file watcher bypasses only the new usage ledger/SQLite sidecars,
  identity file and query journal, avoiding unnecessary panel refreshes on observations. Every
  other file follows the existing behavior unchanged.
- Usage-page caches distinguish physical directory/identity generations at the
  same path; completed workers for a removed directory do not publish its results
  for the replacement project. First-time identity creation does not start a
  duplicate worker when background and account-page refreshes overlap.

## Interpretation and coverage

Claude input, output, cache reads and cache creation are separate buckets. Codex
input already includes cache reads; the displayed uncached input subtracts them,
and reasoning is not added again to output. Codex cache creation cannot reliably
be separated by this adapter and is shown as unavailable, never a fabricated zero.
Totals use the host's reported input plus output. Unknown categories and unknown
totals stay null; a missing provider is reported as unavailable rather than zero.

All summaries are explicitly **partial local coverage**. Host logs are not a
guaranteed stable API and may have been deleted, moved, disabled or written on
another machine. Counter resets, gaps, missing IDs/dates, oversized or malformed
records, unsupported fields and conflicting replays are not silently inferred.
Persisted parse-gap warnings remain visible. An inherited initial Codex counter
uses only identifiable new usage, not a guessed attribution of earlier totals.
Semantic-query history from before this version (or failed recording) cannot be
reconstructed. None of these numbers is presented as a bill or complete lifetime
account usage.

## Verification

Fixture-only tests cover counter deltas, replay/fork deduplication, independent
sessions, model changes, timezone/day grouping, incomplete lines, bounded imports,
durability after log deletion, data minimization, SQLite contention and read-only
embedding access, concurrent query journaling, query recovery/cache hits, failed
recording without failed search, text-only bilingual UI and account lifecycle.
The 60 focused account/embedding/usage tests passed. Release verification passed
449 Node tests (zero failures, two optional skips) and all 103 Python managed-service
tests, plus isolated VSIX loading and packaged usage-module byte parity checks.

No running user project, account, installed extension or agent configuration was
modified during development. Native installed-VS Code acceptance remains pending.

Follow-up fixtures additionally exercise a large unrelated history backlog,
per-file fairness, metadata probes, mixed-folder histories, UUID durability,
deletion/recreation, moves and backup restore (including intervening path reuse),
legacy-ledger preservation, mismatched/invalid IDs and unchanged setup/settings
behavior. See the implementation log for the follow-up regression result.
Full follow-up regression passed 464 Node tests (two optional skips) and 103 Python
tests; after the final worker-coalescing guard, compile and all 52 focused tests
passed again. These are automated fixture results, not installed-VS Code acceptance.
Final 2.0.20 release verification passed 465 Node tests (zero failures, two optional
skips) and all 103 Python tests, isolated VSIX loading, nine-module package byte
parity and the EXE build. The source/version/docs are included in the owner-requested
release commit and push; ignored installers are not committed.
