# EditorLM Repository Context

Current delivery policy: cloud-only on Azure. Windows/macOS development and installer distribution are retired by owner decision; existing desktop documents and artifacts are historical. See [the approved cloud-only decision](Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md). This overrides older desktop packaging/parity instructions; source history and test assets are preserved.

Navigation index for repository documentation. The [Project Book](Project_Book/00_README.md) and its [Hebrew edition](Project_Book_Hebrew/00_README.md) describe current behavior. Code is the final authority. Cloud is the only supported edition; deployment evidence and the development log are in chapter 11. Source package version, deployed cloud payload and published desktop installers must not be conflated.

## Documentation lifecycle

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

The archived [cloud sandbox update runbook](Archive/Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-08_HE.md) records installation on the designated test account, immutable artifact identities, retained customizations and acceptance before identical production rollout. Its adjacent `Cloud_Sandbox_Release_2026-10-08.json` records the actual unsigned sandbox candidate, exact library pins, hashes and verified private-storage readback receipt without secrets.

The requested [cloud self-update rollout plan](Implementation_Plans/Cloud_Self_Update_Rollout_Plan_HE.md) proposes a signed release manifest, per-VM safe activation and rollback, and progressive promotion of the exact sandbox-tested artifacts. It is design work, not an active automatic production updater.

The requested [institutional Linux deployment plan](Implementation_Plans/Institutional_Linux_Deployment_Plan_HE.md) defines a new client-hosted installation, including non-Azure Linux. It separates customer workspace/storage/control components from central account/skill services, identifies current Azure and routing dependencies, and shares immutable releases and the component installer with the self-update plan. It is a design artifact, not an implemented customer installer or data migration.

The indexes below distinguish delivered implementation from remaining work. A plan's existence or move between folders does not grant execution, production access or spending approval.

### Implementation_Plans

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

Cloud release local implementation (2026-10-08): [contract/installer acceptance](Implementation_Plans/Cloud_Release_Installer_Local_Implementation_HE.md) records the approved first code increment: signed envelope/keyring/global sequence, known component profiles, generalized preserving Codex installer, bounded archive preparation, software-only durable recovery and local tests. It has no unsigned deployment or unattended cloud entry point. The rollout plan requires an administrator plan for the office test account and keeps storage/signing/cloud acceptance separately gated.

Cloud release infrastructure checkpoint (2026-10-08): the local-installer acceptance document now records owner-authorized private cloud-releases storage, container-scoped controller read verification and an RBAC/purge-protected empty Key Vault. Signing remains pending owner decisions: Azure Key Vault does not offer the current Ed25519 algorithm, and native GitHub required reviewers were rejected for the private repository (422); the partial empty environment was removed. No signing key, CI federation, release or user-environment update was created.

Cloud signing approved follow-up (2026-10-08): owner-approved ES256/P-256 verification and owner-only main dispatch are implemented with 55 passing local checks. Non-exportable root/release keys, CI managed identity/federation and a main-only cloud-releases environment with public configuration exist; no signing permissions or live proof yet. The installer acceptance document contains the exact Portal/CLI role files, key-scoped assignment, versioned key URI, proof hash and next-day administrative handoff. No release, user deployment or root-key CI access was introduced.

ES256 preparation CI acceptance (2026-10-08): accounts/billing 37842511648 and skill-service 37842511475 passed on b990687a (source 9c03c9ed); Linux has 54 focused passes and one Windows-only skip, with 55 local Windows passes. The installer acceptance document records exact receipts and the next-day signer-role handoff; the proof workflow has not been dispatched and PR #39 stays draft.

Cloud candidate compatibility preparation (2026-10-09): [current trial runbook](Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-09_HE.md) and [frozen evaluation record](Implementation_Plans/Cloud_Sandbox_Release_2026-10-09.json) record the owner-approved Codex 26.1007.21434, Claude 2.1.295 and code-server 4.141/Copilot 0.69 trial. Archive/bundle/helper hashes are frozen; 83 local checks passed with four retired-Codex fixture skips. The current test workspace was identified/woken and idle admission verified, but no candidate was installed. Azure signer role is absent; unsigned activation remains forbidden. A code-server base update is not an existing installer component and retains its separate signed installation/rollback gate.

October 9 trial evidence follow-up: all three frozen archives are cached in the verified test VM only, with independent hash readback and off-machine receipts. Linux isolated actual-bundle mocks passed 27 cases (five fixture skips), native toolbar commands/icons were verified, and accounts/billing 37900402411 plus skill-service 37900402298 passed on f59491ad; deploy was skipped. Active versions remain the old baseline. The runbook explicitly separates cache/test execution from signed activation and records all RTL preparation dependencies in the operator archive.
