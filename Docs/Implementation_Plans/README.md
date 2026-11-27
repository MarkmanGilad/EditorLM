# Implementation plans and active work

This folder holds approved implementation plans and committed maintenance that do not have a dedicated topic folder. Placement records status; it does not approve new code, spending, production operations or a deployment. Completed implementation moves to `Docs/Archive/`, with current behavior in the Project Book and remaining acceptance in chapter 9.

| Work | Status / location |
| --- | --- |
| [Azure OCR replacement](Azure_OCR_Replacement_Plan_HE.md) | Owner-approved implementation on `codex/azure-ocr`; local integration under test. Activation depends on Billing 11, consent/region, service rollout and Linux acceptance. Azure superiority is already decided. |
| [Audio and video transcription](Audio_Video_Transcription_Plan_HE.md) | Owner-approved direction (2026-11-27), OpenAI preferred. Revised the same day: the diarize model shuts down 2027-02-26 and `gpt-transcribe` returns no timestamps or speakers, so the route (local segmentation, added diarization, or another speech service) awaits a Hebrew quality trial and owner decision. Includes local `ffmpeg` extraction, disconnect recovery, segment-level speaker correction, consent for existing recordings and documentation updates. Plan only; implementation, paid provider calls, tariff, consent and rollout are not approved. |
| [Cloud-only product decision](Cloud_Only_Product_Decision_2026-10-08_HE.md) | Approved current policy: desktop distribution retired; cloud remains active. Company-owned Azure deployment is discussion only. |
| [Institutional Linux deployment](Institutional_Linux_Deployment_Plan_HE.md) | Requested design for client-hosted Linux, including non-Azure servers; central account/skills remain EditorLM services. Shares release/install/update components; implementation and customer deployment are not approved. |
| [Cloud self-update rollout](Cloud_Self_Update_Rollout_Plan_HE.md) | Requested design revised after review: one manifest includes EditorLM/runtime, complementary persistent-update and reset/re-signup fresh-install test accounts, a global cross-channel release sequence, off-machine evidence, controller-mediated identity/download/reporting, CI signing/key rotation and bootstrap/fleet promotion. Not implemented or activated. |
| [Cloud sandbox update runbook](../Archive/Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-08_HE.md) | Archived historical installation/test receipt; Gmail account/VM were later deleted. Frozen software archives remain recorded; full acceptance requires a newly authorized rebuilt cycle. Candidate is unsigned and not promoted. |
| [One active computer per account](Single_Active_Computer_Per_Account.md) | Approved plan, not implemented. A personal cloud VM is not the proposed cross-device server work lease. |
| [Compatibility maintenance](Compatibility_Maintenance.md) | Retire the existing desktop Codex workaround only after its upstream-fix acceptance. |
| Billing | [Development order](../Billing/01_Development_Order_HE.md), [operations](../Billing/13_Operations_and_Retention.md), [paid implementation](../Billing/11_Paid_Billing_Implementation_HE.md), [user/cloud lifecycle](../Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md); free implementation delivered, paid work open. |
| Installation | Desktop installer, Hyper-V and Mac parity plans are archived under [Archive/Installation](../Archive/Installation/README.md) after the cloud-only decision; no active desktop work. |
| Corrections | All correction plans are archived under [Archive/Corrections](../Archive/Corrections/README.md). Correction 11 was archived without implementation and remains an open gap in chapter 9. |
| Cloud | [Current implementation](../Project_Book/13_Cloud_Edition.md), [remaining acceptance](../Project_Book/09_Future_Planning_and_Known_Gaps.md); broader resource administration is still an undecided future proposal. |

[Future Plans](../Future_Plans/README.md) is reserved for undecided ideas, not this backlog.

- [התאמת מקור main לפריסה הישנה — 2026-10-11](Old_Production_Source_Alignment_2026-10-11_HE.md): בסיס הקוד שנבדק, גבולות הזהות ובדיקות השחזור; ללא פריסה.
