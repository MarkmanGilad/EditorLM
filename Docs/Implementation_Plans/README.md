# Implementation plans and active work

This folder holds approved implementation plans and committed maintenance that do not have a dedicated topic folder. Placement records status; it does not approve new code, spending, production operations or a deployment. Completed implementation moves to `Docs/Archive/`, with current behavior in the Project Book and remaining acceptance in chapter 9.

| Work | Status / location |
| --- | --- |
| [Audio and video transcription](Audio_Video_Transcription_Plan_HE.md) | Owner-approved direction (2026-11-27), OpenAI preferred. Revised the same day: the diarize model shuts down 2027-02-26 and `gpt-transcribe` returns no timestamps or speakers, Owner decision 2026-11-28: implement route A (`gpt-transcribe` with local segmentation, no speakers at first) end to end on a separate branch behind an isolated provider adapter, and check Hebrew quality during first-version acceptance; another provider is compared only if needed. Revised 2026-11-28: a visible transcript per recording under `work/transcripts/`, user word corrections that flow to search and citation, full time ranges in search results, partial-transcription recovery and listening approval bound to the media hash. Includes local `ffmpeg` extraction, disconnect recovery, segment-level speaker correction, consent for existing recordings and documentation updates. Implementation started on a separate branch; paid provider calls, tariff, consent and rollout are not approved. |
| [Azure OCR replacement](Azure_OCR_Replacement_Plan_HE.md) | Owner-approved implementation on `codex/azure-ocr`; local integration under test. Activation depends on Billing 11, consent/region, service rollout and Linux acceptance. Azure superiority is already decided. |
| [Dedicated Azure separation](Dedicated_Azure_Separation_2026-10-09.md) | Approved integration of disposable compute, automatic archive, signed updates and project copy. Test controller/storage/signing infrastructure prepared; local checks passed. Delivery/bootstrap integration and live acceptance remain open. Existing production users remain in their environment. |
| [Cloud-only product decision](Cloud_Only_Product_Decision_2026-10-08_HE.md) | Approved current policy: desktop distribution retired; cloud remains active. Company-owned Azure deployment is discussion only. |
| [Institutional Linux deployment](Institutional_Linux_Deployment_Plan_HE.md) | Requested design for client-hosted Linux, including non-Azure servers; central account/skills remain EditorLM services. Shares release/install/update components; implementation and customer deployment are not approved. |
| [Cloud self-update rollout](Cloud_Self_Update_Rollout_Plan_HE.md) | Approved implementation; ES256 and owner-only exact-ID/hash promotion approved. Local generation-aware installer/promotion checks passed; test Key Vault and private container prepared. Workflow activation, broker/scheduler, operational gates and cloud acceptance remain open. |
| [Cloud release local installer](Cloud_Release_Installer_Local_Implementation_HE.md) | Signed installer foundation extended with ES256, persistent release trust and separate journals per VM generation. Cloud test suites passed 74 local tests. No automatic rollout or production promotion. |
| [Project transfer between users](Project_Transfer_Between_Users_Plan_HE.md) | One-time project hand-off through temporary Azure storage and file export/import. Review fixes verified locally; activation tests approved 2026-10-09. Sections 15–16 record tests, a successful Azure ARM validation and rolled-back Supabase RPC rehearsal, plus a least-privilege correction. No deployment; the designated office test account still requires product registration and plan assignment. |
| [Cloud sandbox update runbook](../Archive/Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-08_HE.md) | Archived historical installation/test receipt; Gmail account/VM were later deleted. Frozen software archives remain recorded; full acceptance requires a newly authorized rebuilt cycle. Candidate is unsigned and not promoted. |
| [One active computer per account](Single_Active_Computer_Per_Account.md) | Approved plan, not implemented. A personal cloud VM is not the proposed cross-device server work lease. |
| [Compatibility maintenance](Compatibility_Maintenance.md) | Retire the existing desktop Codex workaround only after its upstream-fix acceptance. |
| Billing | [Development order](../Billing/01_Development_Order_HE.md), [operations](../Billing/13_Operations_and_Retention.md), [paid implementation](../Billing/11_Paid_Billing_Implementation_HE.md), [user/cloud lifecycle](../Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md); free implementation delivered, paid work open. |
| Installation | Desktop installer, Hyper-V and Mac parity plans are archived under [Archive/Installation](../Archive/Installation/README.md) after the cloud-only decision; no active desktop work. |
| Corrections | All correction plans are archived under [Archive/Corrections](../Archive/Corrections/README.md). Correction 11 was archived without implementation and remains an open gap in chapter 9. |
| Cloud | [Current implementation](../Project_Book/13_Cloud_Edition.md), [remaining acceptance](../Project_Book/09_Future_Planning_and_Known_Gaps.md); broader resource administration is still an undecided future proposal. |

[Future Plans](../Future_Plans/README.md) is reserved for undecided ideas, not this backlog.

- [ניסוי עדכוני הענן מ־2026-10-09](Cloud_Sandbox_Update_Runbook_2026-10-09_HE.md) — הכנה קפואה ובדיקות מקומיות; התקנת מועמד בענן ממתינה לחתימה וקבלת מתקין בסיס. [רישום הערכה מדויק](Cloud_Sandbox_Release_2026-10-09.json).

## Development organization — 2026-10-11

[Branch consolidation and read-only production audit](Development_Branch_Organization_2026-10-11_HE.md): local consolidation complete; main unchanged; full production equivalence and remote-branch cleanup remain open.

- [התאמת מקור main לפריסה הישנה — 2026-10-11](Old_Production_Source_Alignment_2026-10-11_HE.md): אימות קוד הרכיבים המותקנים, ללא פריסה, ותיעוד הבדיקות שאינן עוברות על הקוד ההיסטורי.
