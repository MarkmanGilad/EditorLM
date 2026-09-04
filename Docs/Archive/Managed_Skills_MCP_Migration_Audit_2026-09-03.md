# Managed Skills and MCP Migration Audit — 2026-09-03

> **Archived.** A dated point-in-time audit. Findings it raised are either resolved in later releases or carried in the [completion register](../Implementation/00_Overview.md); do not read it as current state.

## Scope and method

This audit read every managed skill body, every included managed reference, all thirteen local activation envelopes, the repository and project `AGENTS.md` guidance, the protected tool guide, the MCP schemas/dispatch/registration list, and the current managed-tool implementation. It compared the local-to-server relocation and the later direct-script-to-MCP migration with the current Stage 9, Stage 10, Stage 20, implementation log, and OCR triage plan.

The server relocation itself was an unchanged file move. The later MCP migration changed operational wording and exposed the defects recorded below.

## Results by managed skill

| Managed skill | Server relocation | MCP migration finding | Result in this change |
| --- | --- | --- | --- |
| `editorlm-project-subject` | Exact relocation | No managed-script dependency. | Passed. |
| `editorlm-source-processing` | Exact relocation | Incorrectly selected source-wide Agent Vision for Hebrew/handwriting scans, bypassing the OCR triage rule. | Fixed: default OCR first; Agent Vision only for a named materially unclear page/range. |
| `editorlm-resolve-unclear-sources` | Exact relocation | Read the live review queue after publication, although submitted `unresolved` outcomes are removed from that queue. | Fixed: uses the new durable-unresolved MCP operation. |
| `editorlm-embedding` | Exact relocation | Uses existing embedding MCP tools only. | Passed. |
| `editorlm-evidence-review` | Exact relocation | Uses retrieval and original-evidence routes; no script boundary. | Passed. |
| `editorlm-evidence-packet` | Exact relocation | Bounded selection remains routed through `editorlm_build_evidence_pdf`. | Passed. |
| `editorlm-plan` | Exact relocation | Said planning could not be skipped, contradicting the current user-choice workflow. | Fixed: planning is recommended, not mandatory. |
| `editorlm-draft` | Exact relocation | Required a plan even when the user explicitly selected a later workflow action. | Fixed: preserves the ordinary planning default while honoring an explicit skip. |
| `editorlm-review` | Exact relocation | No direct managed-script instruction. | Passed. |
| `editorlm-finalize` | Exact relocation | Finalizer intentionally does not open Word itself, while the skill claimed the output was open. | Fixed: explicitly opens the completed project file through the existing MCP opener. |
| `editorlm-research` | Exact relocation | Uses existing semantic-search and approval boundaries. | Passed. |
| `editorlm-medical-evidence-classification` | Exact relocation | Uses the existing impairment-schedule MCP contract. | Passed. |
| `editorlm-medical-committee-argument` | Exact relocation | Uses the existing medical-evidence and schedule routes. | Passed. |

The thirteen local `.agents/skills/editorlm-*/SKILL.md` envelopes were also checked. Each is a minimal activation envelope that loads its matching protected server skill and does not duplicate server procedures. No envelope change was required.

## Corrected MCP-contract defects

1. The OCR skill used a broad Agent Vision instruction. That selected `--agent-vision`, whose intended behavior is to queue every non-selectable page. The restored policy is: local OCR first; automatic visual review only for empty/noisy output or **more than 20%** content tokens below 70 confidence; targeted Agent Vision later only when relevant OCR cannot be used without material guessing.
2. `editorlm_get_source_review_queue` returned the persisted pre-submission queue rather than filtering submitted corrections. It now returns only pages still needing review.
3. A durable unresolved result was inaccessible after canonical publication. `editorlm_get_source_unresolved_pages` now returns only completed `unresolved` page outcomes, including page number and uncertainty note.
4. The rendered-page MCP implementation checked `.editorlm/artifacts/`, while the managed OCR tool writes `.editorlm/processed/`. It now reads the actual managed location and can also locate a completed source through its stored OCR manifest.
5. The tool guide now states the automatic OCR threshold and the later semantic visual-review rule explicitly.

## Guidance findings retained for follow-up

- The repository-root `AGENTS.md` contains duplicate historical workflow blocks after its current versioned guidance. The current initial blocks and Stage 9 agree on user choice, but the duplicated text is a maintenance risk. It was not edited here because it is broad repository guidance rather than a managed migration asset.
- The source-processing reference correctly retains the later-review rule: inspect a complete page when relevant OCR is illogical, contradictory, or requires material guessing. This is a targeted semantic safeguard, not a fixed sample and not a source-wide Vision instruction.

## Verification added

The MCP tests now verify the true managed OCR location, filtering of submitted review items, durable unresolved-page retrieval after completion, automatic default OCR wording, the targeted later-Vision wording, and final-output opening through the existing project-file MCP operation.
