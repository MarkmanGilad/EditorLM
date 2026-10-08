# Compatibility maintenance

Existing product maintenance with an upstream trigger; not an undecided new feature. No external check or package update is authorized by moving this record.

## Retire the temporary Codex message-queue workaround

At the owner's explicit request on 3 October 2026, EditorLM applies the two fixes from [OpenAI issue 49975](https://github.com/openai/codex/issues/49975#issuecomment-5948285058) to compatible Windows Codex builds throughout **26.930.x**, without restricting sub-versions or whole-bundle hashes. All other version families are skipped. Unique code anchors, required queue-method structure, vendor identity, full preflight and concurrent-change protection remain mandatory. Incompatible future code is refused rather than edited blindly. No automatic download or version pin is added. The owner will follow OpenAI's upstream resolution.

After OpenAI releases a fix, verify normal sending, active-run follow-ups, receipt-based queue removal and preservation of undelivered messages without the workaround. Then delete `src/integrations/codexQueuePatch.ts`, `src/integrations/codexQueuePatchIntegration.ts`, their activation hook and dedicated tests; update both Project Book editions. Publication of a newer build alone does not establish that OpenAI fixed the bug. Do not extend this approval beyond the 26.930 family without a new owner decision.


Record completion and verification in Project Book chapters 8 and 11. The pinned cloud adapters have their separate version/hash contracts in chapter 13.
