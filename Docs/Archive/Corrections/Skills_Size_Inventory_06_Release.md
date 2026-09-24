> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Managed guidance inventory — joint release 06

Measured locally on 22 September 2026: client 2.5.1, catalog 160, workflow 1.0.24. This is a release-candidate measurement, not deployment acceptance. Historical [original inventory](Skills_Size_Inventory.md) and the [approved proposal](Skills_Size_Inventory_06_Proposal.md) remain separate snapshots.

## Method and identity

All 38 production units were compared byte-for-byte with the approved proposal: 14 cores, seven references, workflow, two rendered host routers and 14 activation envelopes. Token counts use the repository's pinned `@dqbd/tiktoken` with `o200k_base` and `encode_ordinary`; characters are Unicode code points, words are whitespace-delimited tokens containing a letter or number. Bytes include the checked-out line endings. CLAUDE is rendered using the production router transformation.

Fingerprint: `7f0d1152350300e8adf2b628dabeae0130c232e66c8ed09e33b664736a3e4908`. This is SHA-256 of sorted `relative-proposal-path\tfile-sha256\n` records. A different checkout's line endings require their own measurement; these byte hashes describe this local release input.

Total: **16,425 tokens**, 11,274 words, 83,754 characters, 83,823 UTF-8 bytes. These sums are an inventory, not a single model response. Shared references are counted once.

## Complete MCP response measurement

Both native representations were measured through the actual MCP stdio transport after the release versions were advanced. Every current core and declared reference bundle is delivered whole and its bytes/digest are checked. Claude's technical body duplication is included. Response IDs can cause a small token variation.

| Host | Responses | Largest measured response | Conservative maximum including reserve | Limit | Conservative headroom |
| --- | ---: | ---: | ---: | ---: | ---: |
| codex | 25 | 1949 | 2408 | 9500 | 7092 (74.7%) |
| claude-code | 25 | 3687 | 4614 | 9500 | 4886 (51.4%) |

The complete 30-tool MCP definition catalog is **11,488 tokens**, versus the preserved 10,159-token baseline (+1,329; 13.1%). This catalog is separate from the 9,500-token response limit. These transport checks passed inside the broader run recorded in [verification](06_Implementation_Verification.md); they do not themselves establish agent behavior or installed-editor acceptance.

## Units

| Unit | Role | Words | Characters | Tokens |
| --- | --- | ---: | ---: | ---: |
| `skills/corpus/SKILL.md` | core | 501 | 3493 | 695 |
| `skills/document-review/SKILL.md` | core | 362 | 2798 | 510 |
| `skills/draft/SKILL.md` | core | 737 | 5070 | 1053 |
| `skills/embedding/SKILL.md` | core | 376 | 2699 | 524 |
| `skills/evidence-assessment/SKILL.md` | core | 316 | 2367 | 458 |
| `skills/evidence-packet/SKILL.md` | core | 583 | 4156 | 808 |
| `skills/finalize/SKILL.md` | core | 370 | 2810 | 543 |
| `skills/medical-committee-argument/SKILL.md` | core | 178 | 1450 | 269 |
| `skills/medical-evidence-classification/SKILL.md` | core | 944 | 6973 | 1358 |
| `skills/plan/SKILL.md` | core | 212 | 1493 | 309 |
| `skills/project-subject/SKILL.md` | core | 142 | 1028 | 224 |
| `skills/source-acquisition/SKILL.md` | core | 418 | 3186 | 580 |
| `skills/source-processing/SKILL.md` | core | 523 | 3800 | 746 |
| `skills/source-summary/SKILL.md` | core | 870 | 6559 | 1321 |
| `shared-references/resolve-unclear-sources.md` | reference | 483 | 3524 | 702 |
| `shared-references/handwriting-transcription.md` | reference | 391 | 2978 | 603 |
| `skills/evidence-assessment/references/medical-evidence-gaps.md` | reference | 276 | 2020 | 378 |
| `skills/medical-evidence-classification/references/topic-summary.md` | reference | 744 | 5427 | 991 |
| `skills/finalize/references/docx-templates.md` | reference | 332 | 2494 | 469 |
| `shared-references/hebrew-html.md` | reference | 162 | 1389 | 333 |
| `shared-references/source-references.md` | reference | 423 | 3291 | 676 |
| `workflow/WORKFLOW.md` | workflow | 999 | 7354 | 1370 |
| `bootstrap/AGENTS.md` | router | 130 | 958 | 177 |
| `bootstrap/CLAUDE.md` | router | 130 | 958 | 177 |
| `bootstrap/skills/corpus/SKILL.md` | envelope | 44 | 356 | 75 |
| `bootstrap/skills/document-review/SKILL.md` | envelope | 46 | 381 | 78 |
| `bootstrap/skills/draft/SKILL.md` | envelope | 43 | 342 | 79 |
| `bootstrap/skills/embedding/SKILL.md` | envelope | 50 | 397 | 82 |
| `bootstrap/skills/evidence-assessment/SKILL.md` | envelope | 48 | 401 | 83 |
| `bootstrap/skills/evidence-packet/SKILL.md` | envelope | 48 | 375 | 83 |
| `bootstrap/skills/finalize/SKILL.md` | envelope | 51 | 381 | 89 |
| `bootstrap/skills/medical-committee-argument/SKILL.md` | envelope | 43 | 400 | 82 |
| `bootstrap/skills/medical-evidence-classification/SKILL.md` | envelope | 57 | 485 | 97 |
| `bootstrap/skills/plan/SKILL.md` | envelope | 44 | 331 | 75 |
| `bootstrap/skills/project-subject/SKILL.md` | envelope | 54 | 411 | 87 |
| `bootstrap/skills/source-acquisition/SKILL.md` | envelope | 58 | 484 | 94 |
| `bootstrap/skills/source-processing/SKILL.md` | envelope | 49 | 408 | 80 |
| `bootstrap/skills/source-summary/SKILL.md` | envelope | 37 | 327 | 67 |
