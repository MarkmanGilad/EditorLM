# Future proposals — undecided

This folder contains only ideas whose implementation has not been decided. It is not the delivery backlog. Approved or ongoing work belongs in [Implementation Plans](../Implementation_Plans/README.md) or its topic folder; completed implementation plans belong in the archive. Partial approval of a principle does not authorize implementation of a proposal.

Path-preservation exception: disposable workspace compute was explicitly approved for development in the new Azure environment on 2026-10-09. Its directly referenced source plan remains here; the [dedicated Azure implementation record](../Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) tracks implementation, deployment and unfinished acceptance. Location does not make this approved work undecided again.

The [Hebrew PDF extraction record](Hebrew_PDF_Text_Extraction_Fix_Plan_HE.md#verification) and [public audit sample](Hebrew_PDF_Text_Extraction_Sample_HE.md) retain their existing links for the tagging proposal. Desktop 2.7.59 implements both extraction phases and manual reprocessing. Tagging remains undecided.

| Proposal | Open decision |
| --- | --- |
| [Customer-managed Azure processing for Desktop](Desktop_Customer_Azure_Processing_Plan_HE.md) | Proposed personal and organization-code access to the customer's Azure resources for embeddings, search queries and OCR. Implementation awaits approval. |
| [Tagging decision brief](Markdown_Tagging_Decision_Brief_HE.md) · [Detailed tagging plan](Markdown_Tagging_Plan_HE.md) | Pending approval. Validate Hebrew PDF extraction, then test direct selection and restored highlights in the PDF and Word viewers before usability trials. The proposed first version includes mapped scans, whole documents, manual passage selection, tag filtering by initial, and review of saved passages. File search stays with existing tools. |
| [Product help and agent issue reporting](Agent_Product_Help_Plan_HE.md) | Proposed guide audit, full guide and chapter reads, hosted semantic help, and user-approved incident reports delivered to the administrator. |
| [Office web: OneDrive first, CSPP second](Office_Web_Personal_Connection_Plan_HE.md) | Canonical-path exception: Phase A implementation is approved and underway on `codex/office-web-wopi`; old Azure first for all active users, independent of new billing, then the new environment. Local tests only; live setup/acceptance pending. CSPP remains conditional. |
| [Detected text defects and visual review](Detected_Text_Defects_Visual_Review_Plan_HE.md) | Principle/order agreed; proposed corrective tool/publication changes are not yet approved for implementation. |
| [Tabular and numeric source behavior](Tabular_Numeric_Source_Behavior_HE.md) | Behavior proposal; no implementation decision. |
| [SharePoint integration](SharePoint_Integration_Initial_Ideas_HE.md) | Initial ideas and organizational questions only. |
| [Disposable workspace compute and retained document disk](Disposable_Workspace_Compute_Plan_HE.md) | Development approved for the new Azure environment, including automatic archive, self-update and project copying. Local integration and private test infrastructure are in progress. Live acceptance remains open; no customer migration. Original path retained for the owner's direct reference. |
| [Transparent version history](Work_Version_History_Plan_HE.md) | Reviewed 2026-11-27. Proposes per-device history of saved `work/` files outside the project folder, conflict-aware restore through the agent or Explorer, and separate validation for open Office documents. Pending owner approval. |
| [Agent issue reporting specification](Agent_Issue_Reporting_Plan_HE.md) | Reporting is incorporated into the product help plan. Aggregate download counts remain a separate proposal. |
| [Open technical decisions](Open_Technical_Decisions.md) | Optional retrieval/evaluation, update UI, user-level skills, upstream-viewer choices and OCR path design. |
| [Remaining skill proposals](Remaining_Skill_Proposals_HE.md) | Optional questions to reassess against current guidance, not the retired skill inventory. |
| `AI_Tools_Data_Security_Plan.docx` | Retained external proposal in its original format; no implementation status inferred. |

The container-workspace proposal (2026-10-10) moved to its own folder, [`Docs/Containers/`](../Containers/README.md), at the owner's request. Billing and scale operations moved to `Docs/Billing/`; Mac parity is archived under `Docs/Archive/Installation/` after the cloud-only decision; the approved one-active-computer plan and conditional compatibility upkeep are in `Docs/Implementation_Plans/`. Email-code sign-in and PDF inventory repair plans moved to `Docs/Archive/Future_Plans/`; remaining acceptance is preserved in [Project Book chapter 9](../Project_Book/09_Future_Planning_and_Known_Gaps.md). The old skill inventory is archived; implemented skill restructuring is described in chapter 4.

Exception retained at the owner-requested canonical path: [Office web two-phase plan](Office_Web_Personal_Connection_Plan_HE.md). OneDrive implementation is approved and underway in its separate branch; old Azure comes first without waiting for billing, then the new environment. CSPP remains conditional. This is not an undecided Phase A proposal.
