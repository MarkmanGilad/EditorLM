# EditorLM Repository Context

## Release branches

| Branch | Deployment |
| --- | --- |
| `cloud-legacy` | Original cloud, public entry site and existing Render services. Default branch. |
| `cloud-azure` | Dedicated Azure environment, controller and signed cloud releases. |
| `desktop` | Windows and macOS desktop application, shared VSIX and internal installer catalog. |

Start short-lived feature branches from their target release branch. Integrate cross-edition changes explicitly and verify each affected edition. Remove temporary branches after integration and preserve published release tags. Historical receipts retain the branch names used at the time.

PPTX media repair candidate (2026-10-23): [verification and handoff](Implementation_Plans/PPTX_Media_Resilience_2026-10-23.md) documents isolated legacy branch `codex/pptx-media-resilience`, Office Viewer 0.86.6, local media failures, safe static source processing and original 48-slide acceptance. Not deployed; old Azure reauthentication and Linux/live acceptance remain pending. The new-Azure transfer must preserve its later renderer changes. Static OLE/animation fidelity remains explicitly limited.

Legacy OCR token restoration (2026-10-14): [service contract](../gateway/ocr-service/README.md) and [verification record](Project_Book/11_Current_State_Verification.md) record the restored and live 50 tokens/page shared balance, replacing the historical page cap. Source `d54db1d1`, successful CI/automatic deployment, production accounting rollback test and client/bootstrap receipts are documented; user end-to-end acceptance remains separate. No new-Azure billing change or user-data migration is included.

Development branch organization (2026-10-13, completed): only `main` (legacy), `codex/azure-integrated-rollout` (new Azure) and `feature/issue-reporting` remain locally and remotely. The [recovery/handoff plan](Implementation_Plans/Legacy_Cloud_Recovery_New_Azure_Handoff_2026-10-11_HE.md) now owns the cleanup receipt, preserved unfinished work, recovery map and operating procedure. The primary checkout is clean on main; secondary checkouts remain detached and preserved. This dated record supersedes earlier statements below that remote main or branch cleanup remained unchanged; it does not claim a new cloud deployment.

Cloud agent sign-in repair (2026-10-13): [verification record](Project_Book/11_Current_State_Verification.md) documents the Claude gallery-update regression, the native pre-activation compatibility guard for Claude and Codex, fleet repair, deferred activation for connected sessions and retained bootstrap assets selected through controller configuration. Automatic updates remain enabled for versions with verified adapters; unknown versions preserve the installed working copy.

Handwriting OCR review (2026-10-12): owner-approved source commit `a71fd8aa` adds the separately calibrated handwriting-quality rule without blocking embedding or changing skills. [Project Book verification](Project_Book/11_Current_State_Verification.md) and the [OCR plan](Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md) record the 300-page replay, installation on all five existing Azure-OCR workspaces, and the updated old-environment bootstrap. Seven workspaces without Azure OCR still require an engine-rollout decision. Bulk refresh of existing projects' managed tool copies was rejected by automatic approval review and awaits explicit owner approval; current open projects are not claimed to use the new rule.

Old-production source alignment (2026-10-11): [verified component baseline, reproduction check and retained regression findings](Implementation_Plans/Old_Production_Source_Alignment_2026-10-11_HE.md). Local main represents the inspected owner-workspace code and unchanged hosted services; remote main and the live deployment remain unchanged. This is not fleet-wide equivalence or a release approval.

Current delivery policy: cloud-only on Azure. Windows/macOS development and installer distribution are retired by owner decision; existing desktop documents and artifacts are historical. See [the approved cloud-only decision](Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md). This overrides older desktop packaging/parity instructions; source history and test assets are preserved.

Navigation index for repository documentation. The [Project Book](Project_Book/00_README.md) and its [Hebrew edition](Project_Book_Hebrew/00_README.md) describe current behavior. Code is the final authority. Cloud is the only supported edition; deployment evidence and the development log are in chapter 11. Source package version, deployed cloud payload and published desktop installers must not be conflated.

## Documentation lifecycle

Azure OCR replacement (2026-10-09): [approved implementation plan](Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md), developed on `codex/azure-ocr`; [dedicated service contract and local verification](../gateway/ocr-service/README.md). Includes source queue integration, geometry, preservation and recovery, plus an option-by-option Tesseract parity audit and verified Azure language-support findings. The source-processing service skill and MCP descriptions distinguish automatic multilingual OCR from conversation/document language settings. The owner approved USD 0.003 per OCR page and the shared-credit billing rules, recorded in Billing 00/11 and the plan. The owner subsequently approved a bounded, no-credit trial in the old cloud environment only: 1,000 submitted pages per account, central durable metering and explicit provider consent. Paid use still requires Billing 11; the old trial gateway and four clients have a partial live receipt, while two active workspaces await idle installation and user consent/processing acceptance. No new-environment activation occurred. The plan also records the 296-page live timing diagnosis, a tested rotation/PNG preparation optimization and a five-second metadata fallback for missed readiness events; sampled timings are not a new end-to-end OCR measurement. The three-file correction `e9c77749` is installed and independently verified on the owner’s old workspace after idle confirmation; its inclusion in the new-environment client remains a separate rollout requirement. A subsequent live run measured 3:21/4:16 to text availability for 111/185 pages. The conversion-only animated badge is installed and independently verified on the old owner workspace; native visual acceptance remains pending. Review images on demand were approved for implementation and old-environment rollout on 2026-10-10 after the additional 106-page file retained 76 native-text pages and recognized only 30 with Azure. The requested [on-demand review-image plan](Implementation_Plans/OCR_Review_Images_On_Demand_Plan_HE.md) maps agent image needs, preserves the existing bounded PDF inventory repair, and requires measured selection of pre-OCR flattening, normalized crop geometry, image-free reuse, source-version limits and coordinated rollout. Saved inventory counts cover the two Osmo2 PDFs and five prior problem PDFs. The exact prior 41-page defense PDF now has verified direct-PDF Azure conversion in Osmo3: all pages yield empty native extraction; preserved vector commands reached Azure; text and embedding finished while review remains pending. The plan preserves text-first routing and removes a blanket zero-vector prerequisite; no additional provider call was needed for this diagnosis. Implementation `2f841824` and the hover-safe spinner `cd124fff` are installed together on the old owner VM, with independent eleven-file hash/asset and service-health verification. Installed-code replay preserved canonical hashes and reviews without additional provider calls: post-result publication was 1.345/1.051/3.502/6.122 seconds for the 41/106/111/185-page samples; the two large scans improved by 95.8%/93.5%. First image took 0.085–0.261 seconds; cached image 0.019–0.023 seconds, with unchanged review revision on rerun. Compatible review-image guidance `34be212e` passed CI and hosting auto-deployment, live catalog 185. Live Explorer hover still awaits user visual acceptance; the new environment remains a separate rollout.


| Location | Purpose |
| --- | --- |
| `Docs/Project_Book/`, `Docs/Project_Book_Hebrew/` | Thirteen mirrored chapters: current product/implementation, evidence and history. |
| `Docs/Future_Plans/` | Undecided future ideas only; no committed implementation backlog. |
| `Docs/Implementation_Plans/` | Approved plans and committed maintenance without an existing topic folder; status and authorization remain explicit. |
| `Docs/Billing/` | Billing policy, delivered free access, evidence, paid implementation and operations still to complete. |
| `Docs/Archive/` | Completed/superseded plans and historical evidence by origin; never the current implementation specification. Since 2026-10-08 this includes the closed `Installation/`, `Corrections/` and `Copilot/` topics and the historical sandbox receipt under `Implementation_Plans/`. |

When implementation finishes, update the owning book chapter, archive the plan and retain unfinished acceptance in chapter 9 with evidence in chapter 11. Archive placement does not assert acceptance passed. Update this index when adding, moving, renaming or materially repurposing a Markdown document.

## Project Book / ספר הפרויקט

| Chapter | English | Hebrew |
| --- | --- | --- |
| 00 | [README](Project_Book/00_README.md) | [README](Project_Book_Hebrew/00_README.md) |
| 01 | [Product Overview](Project_Book/01_Product_Overview.md) | [סקירת המוצר](Project_Book_Hebrew/01_סקירת_המוצר.md) |
| 02 | [User Workflow](Project_Book/02_User_Workflow.md) | [תהליך העבודה של המשתמש](Project_Book_Hebrew/02_תהליך_העבודה_של_המשתמש.md) |
| 03 | [Technical Architecture and Repository](Project_Book/03_Technical_Architecture_and_Repository.md) | [הארכיטקטורה הטכנית ומבנה המאגר](Project_Book_Hebrew/03_הארכיטקטורה_הטכנית_ומבנה_המאגר.md) |
| 04 | [Managed Skills and Agent Hosts](Project_Book/04_Managed_Skills_and_Agent_Hosts.md) | [מיומנויות מנוהלות ומארחי סוכנים](Project_Book_Hebrew/04_מיומנויות_מנוהלות_ומארחי_סוכנים.md) |
| 05 | [VS Code Extension](Project_Book/05_VS_Code_Extension.md) | [הרחבת VS Code](Project_Book_Hebrew/05_הרחבת_VS_Code.md) |
| 06 | [MCP and Local Tools](Project_Book/06_MCP_and_Local_Tools.md) | [MCP וכלים מקומיים](Project_Book_Hebrew/06_MCP_וכלים_מקומיים.md) |
| 07 | [Hosted Services Auth and Data](Project_Book/07_Hosted_Services_Auth_and_Data.md) | [שירותים מתארחים אימות ונתונים](Project_Book_Hebrew/07_שירותים_מתארחים_אימות_ונתונים.md) |
| 08 | [Testing Build Installation and Operations](Project_Book/08_Testing_Build_Installation_and_Operations.md) | [בדיקות בנייה התקנה ותפעול](Project_Book_Hebrew/08_בדיקות_בנייה_התקנה_ותפעול.md) |
| 09 | [Future Planning and Known Gaps](Project_Book/09_Future_Planning_and_Known_Gaps.md) | [תכנון עתידי ופערים ידועים](Project_Book_Hebrew/09_תכנון_עתידי_ופערים_ידועים.md) |
| 10 | [File Catalog](Project_Book/10_File_Catalog.md) | [קטלוג הקבצים](Project_Book_Hebrew/10_קטלוג_הקבצים.md) |
| 11 | [Current State Verification](Project_Book/11_Current_State_Verification.md) | [אימות המצב הנוכחי](Project_Book_Hebrew/11_אימות_המצב_הנוכחי.md) |
| 12 | [Glossary](Project_Book/12_Glossary.md) | [מילון מונחים](Project_Book_Hebrew/12_מילון_מונחים.md) |
| 13 | [Cloud Edition](Project_Book/13_Cloud_Edition.md) | [גרסת הענן](Project_Book_Hebrew/13_גרסת_הענן.md) |

Start with chapter 13 for cloud entry, Azure runtime, identity, storage, compute lifecycle and operations; chapters 1–3 explain shared product/workflow/data boundaries. Chapters 4–8 own components and release procedures. Chapter 9 separates unfinished implementation, acceptance and undecided proposals. Chapter 10 maps files; chapter 11 is the current verification/development log and historical release register.

## Active topic documents

- [Managed HTML/PDF layout guidance](../gateway/skill-service/skills/finalize/references/pdf-layout.md): server-delivered Finalize reference with styled HTML/browser PDF, print CSS, Hebrew tables/lists, hidden intermediates and visual verification; architecture in [Chapter 4](Project_Book/04_Managed_Skills_and_Agent_Hosts.md#htmlpdf-layout-guidance).

- [Old-cloud recovery and new-Azure handoff (2026-10-11)](Implementation_Plans/Legacy_Cloud_Recovery_New_Azure_Handoff_2026-10-11_HE.md): restored complete Azure OCR/on-demand image/spinner packaging, Documents-only setup tree, preserved agent selectors and Office/OneDrive, local OCR retirement, release evidence and required acceptance before the separate new-Azure rollout. Updated 2026-10-13 with preserved branch snapshots, the installed owner consolidation, Linux validation and independent source/service checks, completed fresh-test-account reset and remaining source/bootstrap alignment gates.

- [Office web two-phase plan](Future_Plans/Office_Web_Personal_Connection_Plan_HE.md): approved OneDrive implementation in `codex/office-web-wopi`; old-Azure rollout first for all active users, independent of new billing, then the new environment. Old-tenant registration, encrypted storage and Office code are deployed; the owner explicitly enabled all existing and future active accounts with `EDITORLM_OFFICE_USERS=*` on 2026-10-10. Direct Microsoft connection and the Chromium form-redirect correction are deployed on the old service and existing/future workspaces; a follow-up adds the Microsoft `client_info` callback field and removes rendered intermediate pages for an already-matched browser account. Live editing and saving remain unverified. CSPP is the conditional second phase. The owner-requested canonical path is retained; no separate Codex plan.

The archived [cloud sandbox update runbook](Archive/Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-08_HE.md) records installation on the designated test account, immutable artifact identities, retained customizations and acceptance before identical production rollout. Its adjacent `Cloud_Sandbox_Release_2026-10-08.json` records the actual unsigned sandbox candidate, exact library pins, hashes and verified private-storage readback receipt without secrets.

The requested [cloud self-update rollout plan](Implementation_Plans/Cloud_Self_Update_Rollout_Plan_HE.md) proposes a signed release manifest, per-VM safe activation and rollback, and progressive promotion of the exact sandbox-tested artifacts. It is design work, not an active automatic production updater.

The requested [institutional Linux deployment plan](Implementation_Plans/Institutional_Linux_Deployment_Plan_HE.md) defines a new client-hosted installation, including non-Azure Linux. It separates customer workspace/storage/control components from central account/skill services, identifies current Azure and routing dependencies, and shares immutable releases and the component installer with the self-update plan. It is a design artifact, not an implemented customer installer or data migration.

The indexes below distinguish delivered implementation from remaining work. A plan's existence or move between folders does not grant execution, production access or spending approval.

### Implementation_Plans

- [Audio and video transcription plan](Implementation_Plans/Audio_Video_Transcription_Plan_HE.md): owner-approved direction (2026-11-27), OpenAI preferred; two agent-selectable providers (OpenAI `gpt-transcribe` and Azure AI Speech fast transcription) are being implemented on a separate branch, with Hebrew quality checked during first-version acceptance. Covers local audio extraction, a visible transcript under `work/transcripts/` with user corrections, time-range/speaker locations, partial transcription, disconnect recovery, shared token/credit accounting and required Project Book, skill, guide and legal updates. Nothing released or activated.
- [Compatibility maintenance](Implementation_Plans/Compatibility_Maintenance.md)
- [Implementation plans and active work](Implementation_Plans/README.md)
- [מחשב פעיל אחד לכל חשבון EditorLM](Implementation_Plans/Single_Active_Computer_Per_Account.md)

### Billing

- [00 — תכנון כללי: גביית כספים וניהול הכספים](Billing/00_Billing_General_Plan_HE.md)
- [01 — מצב המימוש וסדר השלמת מערכת התשלומים](Billing/01_Development_Order_HE.md)
- [02 — הכנות ללא פיתוח להפצת ניסיון חינמי](Billing/02_Preparation_Without_Development_HE.md)
- [03 — שלב 1: מסלולים, תוכניות וזכאות](Billing/03_Stage_1_Plans_And_Entitlements_HE.md)
- [04 — שלב 2: ניהול מסלולים ותוכניות ללא כסף](Billing/04_Stage_2_Admin_Management_HE.md)
- [05 — שלב 3: הרשמה באתר, ניסיון והפצת האפליקציה](Billing/05_Stage_3_Web_Trial_And_Release_HE.md)
- [06 — טיוטת תנאי שימוש לניסיון חינמי / Free Trial Terms Draft](Billing/06_Trial_Terms_Draft_HE_EN.md)
- [07 — טיוטת מדיניות פרטיות / Privacy Policy Draft](Billing/07_Privacy_Policy_Draft_HE_EN.md)
- [08 מדריך לניסיון החינמי של EditorLM](Billing/08_Free_Trial_User_Guide_HE_EN.md)
- [09 נוהל תמיכה ועצירת הרשמה לניסיון](Billing/09_Trial_Operator_Runbook_HE.md)
- [10 — מחוון משתמשים למנהל המערכת](Billing/10_Admin_User_Dashboard_HE.md)
- [11 — מימוש גבייה לצד רישיונות חינם](Billing/11_Paid_Billing_Implementation_HE.md)
- [12 — ניהול משתמשים, זכאות ומשאבי ענן](Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md)
- [13 — תפעול ושימור נתונים](Billing/13_Operations_and_Retention.md)

### Future_Plans

- [תוכנית דיווח תקלות וספירת הורדות](Future_Plans/Agent_Issue_Reporting_Plan_HE.md)
- [תוכנית קצרה — OCR ממוקד, בדיקה ויזואלית ושמירת התיקונים](Future_Plans/Detected_Text_Defects_Visual_Review_Plan_HE.md)
- [Open Technical Decisions](Future_Plans/Open_Technical_Decisions.md)
- [Future proposals — undecided](Future_Plans/README.md)
- [הצעות סקילים שנותרו לבחינה](Future_Plans/Remaining_Skill_Proposals_HE.md)
- [חיבור EditorLM ל־SharePoint ולתיק הארגוני — רעיונות ראשוניים](Future_Plans/SharePoint_Integration_Initial_Ideas_HE.md)
- [התנהגות EditorLM עם מידע טבלאי ומספרי](Future_Plans/Tabular_Numeric_Source_Behavior_HE.md)
- [עבודה חיה עם מסמכי Office — Word, Excel ו־PowerPoint במהדורה המקומית](Future_Plans/Live_Office_Editing_Local_Plan_HE.md)
- [שמירת גרסאות שקופה — חזרה אחורה כשהסוכן קלקל](Future_Plans/Work_Version_History_Plan_HE.md)

## Archive navigation

- [All correction plans and evidence](Archive/Corrections/README.md), including the former open overview, Correction 11 (archived 2026-10-08 without implementation; open gap in chapter 9), 13–19 and the exact approved WORKFLOW snapshot.
- [Copilot plans, registry/host implementation, skill-delivery experiments, release verification and retained operator SQL](Archive/Copilot/README.md); the topic folder was closed on 2026-10-08.
- [Retired desktop installation plans](Archive/Installation/README.md): Windows installer repair, Hyper-V test environment, native Mac installer and macOS parity, archived 2026-10-08 under the cloud-only decision; their unfinished desktop acceptance is no longer scheduled.
- [Cloud sandbox update receipt](Archive/Implementation_Plans/README.md): historical 2026-10-08 installation on the later-deleted Gmail test account and VM; its recorded hashes remain referenced by the self-update plan.
- [Cloud feasibility and transition evidence](Archive/Installation/Cloud_Editor_Feasibility_HE.md): historical checkpoints; superseded by chapter 13 and later chapter-11 entries.
- [Email-code sign-in plan](Archive/Future_Plans/Email_Code_Sign_In_Plan_HE.md) and [PDF inventory repair](Archive/Future_Plans/PDF_Inventory_Resource_Limits_Repair_Plan_HE.md): implementation delivered; uncompleted live/platform checks remain in chapter 9.
- [Historical skill inventory](Archive/Future_Plans/Skills_Improvement_Requires_Review.md): superseded structure and measurements; undecided residual questions are in the new future-proposals document.
- Earlier history remains under `Archive/Product/`, `Architecture/`, `Implementation/`, `Operations/`, `Accounts_and_Billing/`, `Document_plan/`, `Rearange_tools/`, `Corrections/` and `Future_Plans/`.

## Maintained implementation references

- [Managed service](../gateway/skill-service/README.md): authenticated delivery and compatibility contract.
- [Copilot RTL maintained distribution](../vendor/copilot-rtl/README.md) and [provenance](../vendor/copilot-rtl/UPSTREAM.md).
- `infrastructure/azure/`: cloud implementation and focused tests; detailed ownership map in chapter 13.
- `resources/project-shell/` and `src/project/projectAssets.ts`: managed project assets; never initialize the development repository as a user project.

This reconciliation used local code and existing verification records. It did not rerun cloud deployment, submit quota requests, change accounts, publish installers or create a new migration.

Billing consolidation (2026-10-08): active documents are numbered 00–13. Billing 01 owns the development order; 11 owns payment implementation; 12 owns integrated user/cloud lifecycle and the immediate guarded test reset; 13 owns operations/retention. The redundant remaining-work index is retained in [Archive/Billing](Archive/Billing/Accounts_and_Billing_Remaining_Work_2026-10-08.md). The cloud plan is no longer an undecided Future_Plans item. New inactivity/storage thresholds remain decisions. The operator reset and Windows launcher are local tooling, not a deployed customer-deletion feature. Cloud pricing (2026-10-08): the credit model, cloud resource add-ons, tool price list and the two deployments (EditorLM cloud, customer-hosted Linux server) are merged into Billing 00 sections 3, 4.12–4.14 and 10; documents 01, 11 (section 0) and 12 carry the aligned implementation notes. No separate pricing proposal document remains.

Cloud update scope clarification (2026-10-08): `Implementation_Plans/Cloud_Self_Update_Rollout_Plan_HE.md` explicitly covers both existing environments and the software/bootstrap package for new environments, with shared release identity, safe promotion, separate receipts and rollback. Automatic rollout remains a requested design, not an active updater.

Bootstrap retention and Yoav deployment (2026-10-08): chapter 11 records the guarded active controller package (Codex 26.1002.51308 plus approved PDF/language repairs), independent readback and the returned read-only heartbeat. Chapter 13 describes current behavior; the self-update plan now covers both bootstrap packages and existing environments. Automatic rollout remains unimplemented.

Self-update review correction (2026-10-08): the plan now treats the deleted Gmail sandbox as history, requires rebuilt fresh-install and seeded-update cycles with frozen previous/candidate releases and off-machine evidence, includes EditorLM in the common manifest, and specifies narrow controller-mediated download/report identity, protected CI signing/key rotation, replay prevention, disk cleanup and bounded wake activation. The sandbox runbook/JSON retain their historical hashes while marking account/VM deletion and acceptance open. This documentation revision grants no environment or deployment permission.

Second self-update review (2026-10-08): the two-account model is preserved—persistent office update testing and full Gmail reset/re-signup for fresh provisioning, using the existing reset path rather than a new account-preserving rebuild operation. The plan now uses one global release sequence across channels, rejects downgrade-by-channel-switch, and anonymizes the unrelated user deployment reference. Existing Billing 12 wording matches the current Gmail-only interactive launcher. This revision changed no reset tool or cloud environment.

Documentation archive pass (2026-10-08): at the owner's request the `Installation`, `Corrections` and `Copilot` topic folders were closed and moved under `Archive/`, together with the historical cloud sandbox runbook and release JSON. Active folders are now the Project Book, `Future_Plans/`, `Implementation_Plans/` and `Billing/`. Correction 11 remains an unimplemented open gap in chapter 9. This was document organization only; no code, skill, environment or deployment change.

## הליך כניסה מקוצר בענן הקיים

- [מימוש ושחרור שלושת המסכים](Implementation_Plans/Onboarding_Three_Screens_Implementation_HE.md): נפרס לסביבה הישנה ואומת ב־2026-10-11; בחירת חשבון שמור או אחר, ניסיון והקמת פרויקט, שמירת הספינר והמשך לפרויקט קיים. בדיקת הרשמה מלאה בידי המשתמש עדיין נדרשת.
- [מסמך העבודה עם צילומי המקור](Future_Plans/Onboarding_Simplification_HE.md) ו[הדמיה בעברית](Future_Plans/Onboarding_Three_Screens_HE.html). תוכניות בתשלום הן הצעה עתידית בלבד.

2026-10-11 approved OCR correction: the [OCR plan](Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md) and [legacy/new-Azure handoff](Implementation_Plans/Legacy_Cloud_Recovery_New_Azure_Handoff_2026-10-11_HE.md) record restoration of exact Tesseract review criteria (no percentage cap), unchanged independent visual obligations, and automatic embedding publication monitoring. New cutoff calibration and unfinished token billing remain separate.
