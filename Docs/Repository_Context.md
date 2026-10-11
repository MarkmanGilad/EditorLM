# EditorLM Repository Context

Development branch organization (2026-10-11): [branch map and backups](Implementation_Plans/Development_Branch_Organization_2026-10-11_HE.md). Four local branches remain. [Local main source alignment](Implementation_Plans/Old_Production_Source_Alignment_2026-10-11_HE.md) reproduces the inspected owner extension while preserving deployed service code/catalog 185; remote main and production are unchanged. The new-environment branch retains its newer behavior. Historical-code regression failures are documented; this is not a release approval.

Current delivery policy: cloud-only on Azure. Windows/macOS development and installer distribution are retired by owner decision; existing desktop documents and artifacts are historical. See [the approved cloud-only decision](Implementation_Plans/Cloud_Only_Product_Decision_2026-10-08_HE.md). This overrides older desktop packaging/parity instructions; source history and test assets are preserved.

Navigation index for repository documentation. The [Project Book](Project_Book/00_README.md) and its [Hebrew edition](Project_Book_Hebrew/00_README.md) describe current behavior. Code is the final authority. Cloud is the only supported edition; deployment evidence and the development log are in chapter 11. Source package version, deployed cloud payload and published desktop installers must not be conflated.

## Documentation lifecycle

Billing infrastructure (2026-10-10): the [Azure record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) records the approved separate account/billing Azure host, verified closed independent network and newly approved/created healthy Supabase project `yjpsfrrhmjhaxqwjakgr`. Existing Render/Supabase services remain unchanged. Billing schema/software, callback routing, secrets and Paddle sandbox setup remain pending a reviewed handoff; payments are not activated.

Test maintenance connected (2026-10-09): the [Azure record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) now records live test-control API/admission deployment, the approved pinned signature runtime and public authentication checks. It also records the combined Azure/OCR/billing handoff and the unprovisioned separate account/billing backend as a required isolation boundary; automatic guest updates remain off.

Interrupted activation recovery (2026-10-09): the [installer record](Implementation_Plans/Cloud_Release_Installer_Local_Implementation_HE.md) and [Azure record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) now cover current-generation rollback with durable health verification, concurrency protection and Linux fixtures. Live service barriers and controller integration remain unfinished.

Completed update acknowledgement (2026-10-09): the [dedicated Azure record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) records retry-safe matching of independently verified completion receipts to guest journals, Linux fixture evidence and protection against carrying completion to a replacement VM. Live update activation and restore remain pending.

Workspace sizing (2026-10-09): the owner approved 2 vCPUs / 8 GiB for the new environment, alongside Azure OCR under separate development. The [Azure execution record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) distinguishes the updated source default from unchanged live machines and pending OCR/performance acceptance; the [disposable-compute plan](Future_Plans/Disposable_Workspace_Compute_Plan_HE.md) records the superseding decision.

Guest release preparation (2026-10-09): the [Azure execution record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) and [installer implementation](Implementation_Plans/Cloud_Release_Installer_Local_Implementation_HE.md) now include protected machine credentials, durable preparation/report retries and Linux fixture evidence. No updater service or release activation is claimed.

Machine update delivery (2026-10-09): the [dedicated Azure record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) records dormant per-machine update authentication and verified release-container read/SAS access for the new control identity, with negative checks for unrelated containers. Guest credential provisioning, update scheduling and signed release activation remain open.

Background release preparation (2026-10-09): the [dedicated Azure record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) and [installer implementation](Implementation_Plans/Cloud_Release_Installer_Local_Implementation_HE.md) now document normal editor availability until activation, durable activation fencing and software-filesystem capacity checks before downloads. These are tested source changes, not an activated update service.

New Azure verification (2026-10-09): the [dedicated environment record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md) now records a real Run Command size failure and the verified compact full-inventory fingerprint transport. Independent installation checks retain full file coverage; live signed update/restore and the approval-dependent VSIX build remain pending.

Azure OCR replacement (2026-10-09): [approved implementation plan](Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md), developed on `codex/azure-ocr`; [dedicated service contract and local verification](../gateway/ocr-service/README.md). Includes source queue integration, geometry, preservation and recovery, plus an option-by-option Tesseract parity audit and verified Azure language-support findings. The source-processing service skill and MCP descriptions distinguish automatic multilingual OCR from conversation/document language settings. The owner approved USD 0.003 per OCR page and the shared-credit billing rules, recorded in Billing 00/11 and the plan. The owner subsequently approved a bounded, no-credit trial in the old cloud environment only: 1,000 submitted pages per account, central durable metering and explicit provider consent. Paid use still requires Billing 11; the old trial gateway and four clients have a partial live receipt, while two active workspaces await idle installation and user consent/processing acceptance. No new-environment activation occurred. The plan also records the 296-page live timing diagnosis, a tested rotation/PNG preparation optimization and a five-second metadata fallback for missed readiness events; sampled timings are not a new end-to-end OCR measurement. The three-file correction `e9c77749` is installed and independently verified on the owner’s old workspace after idle confirmation; its inclusion in the new-environment client remains a separate rollout requirement. A subsequent live run measured 3:21/4:16 to text availability for 111/185 pages. The conversion-only animated badge is installed and independently verified on the old owner workspace; native visual acceptance remains pending. Review images on demand were approved for implementation and old-environment rollout on 2026-10-10 after the additional 106-page file retained 76 native-text pages and recognized only 30 with Azure. The requested [on-demand review-image plan](Implementation_Plans/OCR_Review_Images_On_Demand_Plan_HE.md) maps agent image needs, preserves the existing bounded PDF inventory repair, and requires measured selection of pre-OCR flattening, normalized crop geometry, image-free reuse, source-version limits and coordinated rollout. Saved inventory counts cover the two Osmo2 PDFs and five prior problem PDFs. The exact prior 41-page defense PDF now has verified direct-PDF Azure conversion in Osmo3: all pages yield empty native extraction; preserved vector commands reached Azure; text and embedding finished while review remains pending. The plan preserves text-first routing and removes a blanket zero-vector prerequisite; no additional provider call was needed for this diagnosis. Implementation `2f841824` and the hover-safe spinner `cd124fff` are installed together on the old owner VM, with independent eleven-file hash/asset and service-health verification. Installed-code replay preserved canonical hashes and reviews without additional provider calls: post-result publication was 1.345/1.051/3.502/6.122 seconds for the 41/106/111/185-page samples; the two large scans improved by 95.8%/93.5%. First image took 0.085–0.261 seconds; cached image 0.019–0.023 seconds, with unchanged review revision on rerun. Compatible review-image guidance `34be212e` passed CI and hosting auto-deployment, live catalog 185. Live Explorer hover still awaits user visual acceptance; the new environment remains a separate rollout.


| Location | Purpose |
| --- | --- |
| `Docs/Project_Book/`, `Docs/Project_Book_Hebrew/` | Thirteen mirrored chapters: current product/implementation, evidence and history. |
| `Docs/Future_Plans/` | Undecided future ideas only; no committed implementation backlog. |
| `Docs/Implementation_Plans/` | Approved plans and committed maintenance without an existing topic folder; status and authorization remain explicit. |
| `Docs/Billing/` | Billing policy, delivered free access, evidence, paid implementation and operations still to complete. |
| `Docs/Containers/` | Owner-requested (2026-10-10) full plan to replace one VM per user with per-user containers on shared AKS nodes; awaiting decisions, nothing implemented. |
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

- [Office web two-phase plan](Future_Plans/Office_Web_Personal_Connection_Plan_HE.md): approved OneDrive implementation in `codex/office-web-wopi`; old-Azure rollout first for all active users, independent of new billing, then the new environment. Old-tenant registration, encrypted storage and Office code are deployed; the owner explicitly enabled all existing and future active accounts with `EDITORLM_OFFICE_USERS=*` on 2026-10-10. Direct Microsoft connection and the Chromium form-redirect correction are deployed on the old service and existing/future workspaces; a follow-up adds the Microsoft `client_info` callback field and removes rendered intermediate pages for an already-matched browser account. Live editing and saving remain unverified. CSPP is the conditional second phase. The owner-requested canonical path is retained; no separate Codex plan.

The archived [cloud sandbox update runbook](Archive/Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-08_HE.md) records installation on the designated test account, immutable artifact identities, retained customizations and acceptance before identical production rollout. Its adjacent `Cloud_Sandbox_Release_2026-10-08.json` records the actual unsigned sandbox candidate, exact library pins, hashes and verified private-storage readback receipt without secrets.

The requested [cloud self-update rollout plan](Implementation_Plans/Cloud_Self_Update_Rollout_Plan_HE.md) proposes a signed release manifest, per-VM safe activation and rollback, and progressive promotion of the exact sandbox-tested artifacts. It is design work, not an active automatic production updater.

The [project transfer plan](Implementation_Plans/Project_Transfer_Between_Users_Plan_HE.md) defines a one-time project hand-off through temporary Azure storage, plus file export/import. The controller owns metadata and resolves recipients to stable account IDs through authenticated SQL; the account service proxies requests and never stores project content or transfer records. Owner-approved review corrections were implemented locally on 2026-10-09: fixed archive ordering, checked project snapshots with SQLite backup, bounded extraction, exact reserved sizes, fixed creation-time expiry policy, persistent late-write cleanup, shared controller errors, nginx routing and matched response budgets. Section 15 records independent tests. Relevant code is `src/project/transfer/`, `src/ui/cloudProjectTransfer.ts`, `infrastructure/azure/workspace_transfers.py`, `workspace_http.py`, `workspace_nginx.py`, and `gateway/account-service/transfer_routes.py`; the unapplied RPC is `gateway/account-service/sql/resolve_transfer_recipient.sql`. Activation tests were approved on 2026-10-09: section 16 records successful Azure ARM validation, a rolled-back live Supabase RPC rehearsal, and separate account/container-scoped storage bindings replacing broad resource-group data permissions. No deployment occurred; the designated office test account is absent and requires registration and plan assignment before two-account verification. Live SAS, cleanup and costs remain open.

The requested [institutional Linux deployment plan](Implementation_Plans/Institutional_Linux_Deployment_Plan_HE.md) defines a new client-hosted installation, including non-Azure Linux. It separates customer workspace/storage/control components from central account/skill services, identifies current Azure and routing dependencies, and shares immutable releases and the component installer with the self-update plan. It is a design artifact, not an implemented customer installer or data migration.

The indexes below distinguish delivered implementation from remaining work. A plan's existence or move between folders does not grant execution, production access or spending approval.

### Implementation_Plans

- [החלפת Tesseract ב־Azure OCR](Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md): תוכנית שהתבקשה ב־2026-10-09, ללא מימוש או הפעלה. הבעלים הכריע ש־Azure עדיף; אין שער השוואה נוסף מול Tesseract, והקבלה בודקת את תקינות השילוב במוצר. מחליפה את המנוע הפעיל ללא גיבוי מקומי, כוללת שחזור טבלאות, תור עמיד, בדיקות ותיקונים קיימים, פרטיות וחשבונאות, וקבלה בסביבת Azure החדשה. תוצאות הניסוי מצרפיות בלבד; חומר רפואי נשאר מחוץ למאגר.

- [Dedicated Azure separation](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md): both new integration workspaces are ready; office editor access, live bidirectional synthetic transfers and Linux imports passed. The shared recipient RPC is explicitly approved and restricted to the two test accounts. Signed-delivery broker/downloader code is tested but inactive; packaged UI, recurring updates, signed restore and archive acceptance remain open. Paid billing from its separate branch must pass combined testing before any retirement of the old server. No customer cutover or production promotion.
- [Compatibility maintenance](Implementation_Plans/Compatibility_Maintenance.md)
- [Implementation plans and active work](Implementation_Plans/README.md)
- [מחשב פעיל אחד לכל חשבון EditorLM](Implementation_Plans/Single_Active_Computer_Per_Account.md)
- [העברת פרויקט בין משתמשים](Implementation_Plans/Project_Transfer_Between_Users_Plan_HE.md)

### Billing

Owner clarification (2026-10-09): trial credits are configured in the admin interface; 400 is the approved initial setting, not a code constant or fallback. Billing 00/11 require consistent versioned offer/display/allocation values, prospective changes preserving existing grants, and no ten-hour promise because embedding shares the balance. This updates the plan only, not live trial settings.

Owner decision and clarification (2026-10-09): customer-hosted base pricing is per authorized user, not concurrent connection or a flat organization fee. The user-facing balance unit is קרדיטים / credits. All customer collection, including setup, customization and support, goes through Paddle; the direct-invoicing alternative is removed. Billing 00/11 and the institutional Linux plan are aligned. Final per-user prices, company membership billing details and provider acceptance of the service products remain prerequisites before selling those products; no automatic payment-provider fallback is authorized.

Owner decision (2026-10-09): an account-service outage preventing reservation renewal grants an already-running workspace up to two hours of operator-funded grace beyond its last confirmed reservation coverage. If the outage persists, block new work and drain existing work safely; uncovered completion time is also operator-funded. Billing 00/11/12 define durable outage state, no retry/restart extension, uncertain-reservation reconciliation, no retroactive grace charges and prospective recovery after verified entitlement/reservation. This is distinct from confirmed insufficient balance and does not authorize new unreserved VM starts. Policy and acceptance updated; no service activation.

Owner clarification (2026-10-09): warn after 30 continuous minutes without work and disconnect the session after 45 minutes total, leaving 15 minutes after the warning. Billing 00/11/12 require saved edits, verified absence of editor/background work across connections, and safe shutdown without another hour of waiting. Renewed work resets the timer; unknown activity prevents disconnection. Acceptance is a gate before charging for machine time. This is a policy update, not evidence of deployment; the separate 48-hour archival clock starts only after verified deallocation.

Owner decision (2026-10-09): a documented legal data-delivery request may be handled through an authorized administrator after identity/ownership verification even with zero credits or expired ordinary access. Billing 00/11/12 specify the bounded export workflow and acceptance; Billing 07 adds proposed Hebrew/English wording for the next privacy version in an internal addendum. The previously published policy and its HTML preview remain unchanged. This is approved product policy, not a legal-compliance finding, implementation or publication.

Owner decision (2026-10-09): archive cloud compute after 48 continuous hours of verified deallocation for trial, free-license and paying users; delete the VM/OS disk/NIC while preserving the personal disk and recovery state. Billing 00/12 and the disposable-compute plan are aligned. Trial personal-data deletion remains 90 days after trial expiry, or 7 days for an empty trial, with existing notices and eligibility safeguards. This records policy, not live activation; full restore acceptance remains required. Subsequent billing-review decisions are recorded above.

Owner-approved planning alignment (2026-10-09): Billing 11 sections 0.1 and 6.1 define the existing-balance decision gate and parallel Billing/Azure development contract. Billing 00 preserves the approved credit model/prices; 01 aligns the development order and removes retired desktop acceptance gates; 12 references the shared lifecycle contract. Planned work uses a separate `codex/billing` worktree with a documented baseline, isolated test data/services and coordinated CI integration. This is a documentation update, not implementation, authorization for a migration, deployment or payment activation. Existing-balance conversion remains outside scope under AGENTS.md pending a separate owner decision.

Owner deployment decision (2026-10-09): billing implementation targets the new Azure environment, and billing changes are deployed there only. The old server remains active until combined acceptance testing on the new environment and a separately approved cutover. Billing 00/01/11/12 preserve this boundary: a separate branch alone does not isolate shared account services, databases or CI; those paths must not change the old server's behavior. Payment activation and retirement of the old server remain separate approval gates. See [Billing 11, section 6.1](Billing/11_Paid_Billing_Implementation_HE.md) and the [Azure separation record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md).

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
- [11 — מימוש גבייה לצד רישיונות חינם](Billing/11_Paid_Billing_Implementation_HE.md): המימוש והפריסה מיועדים ל־Azure החדש בלבד. השרת הישן נשאר פעיל עד קבלה משולבת ואישור מעבר נפרד; CI ושירותים משותפים חייבים להיות מבודדים לפני פריסת הגבייה.
- [12 — ניהול משתמשים, זכאות ומשאבי ענן](Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md) — כולל חוזה איפוס שני חשבונות הבדיקה, הרשמות קודמות וזכאות ניסיון.
- [13 — תפעול ושימור נתונים](Billing/13_Operations_and_Retention.md)

### Containers

- [מפתח התיקייה](Containers/README.md)
- [00 — תוכנית כללית: סביבות משתמש בקונטיינרים](Containers/00_Containers_General_Plan_HE.md): הצעה מלאה מ־2026-10-10 לבקשת הבעלים — קונטיינר לכל משתמש על מכונות משותפות ב־AKS עם דיסק אישי קבוע, במקום מכונה, ארכוב 48 שעות ועדכון עצמי לכל מכונה. כלכלה ורגישות לצפיפות, חלופות, שלבים, השפעה על עבודה פתוחה והחלטות. לא אושרו מימוש או הקפאה.
- [01 — מדידת צפיפות](Containers/01_Density_Measurement_HE.md), [02 — תמונת קונטיינר](Containers/02_Container_Image_HE.md), [03 — אשכול, רשת ובידוד](Containers/03_AKS_Network_Isolation_HE.md), [04 — בקר, תבנית ודיסק](Containers/04_Controller_Template_Storage_HE.md), [05 — פעילות, עצירה ועדכון](Containers/05_Activity_Stop_Updates_HE.md), [07 — קבלה והעברה](Containers/07_Migration_Acceptance_HE.md): שלבי המימוש.
- [06 — מה משתנה בגבייה](Containers/06_Billing_Impact_HE.md): המודל המסחרי נשמר; משתנים מקור מדידת השעות, משמעות הדרגה, העלות לשעה והארכוב. רשימת מסמכי Billing לעדכן רק אחרי החלטה.

### Future_Plans

- [Office בדפדפן — OneDrive ובהמשך CSPP](Future_Plans/Office_Web_Personal_Connection_Plan_HE.md): מימוש OneDrive אושר ונמצא בענף `codex/office-web-wopi`; ההפעלה מיועדת תחילה לכל משתמש פעיל ב־Azure הישן, ללא המתנה ל־billing, ובהמשך לסביבה החדשה. הרישום, המאגר והקוד נפרסו במערכת הישנה; ניסוי קצר הופעל בחשבון הבדיקה של הבעלים לפני בדיקת שלושת העורכים ופתיחה לכולם. CSPP הוא שלב שני מותנה. נשמר הנתיב הקנוני לבקשת הבעלים, ללא תוכנית נפרדת לקודקס.

- [תוכנית דיווח תקלות וספירת הורדות](Future_Plans/Agent_Issue_Reporting_Plan_HE.md)
- [תוכנית קצרה — OCR ממוקד, בדיקה ויזואלית ושמירת התיקונים](Future_Plans/Detected_Text_Defects_Visual_Review_Plan_HE.md)
- [מכונה חד־פעמית ודיסק מסמכים קבוע — שילוב בסביבת Azure החדשה](Future_Plans/Disposable_Workspace_Compute_Plan_HE.md): תוכנית מעודכנת 2026-10-09 הכוללת שחזור וארכוב אוטומטי, עדכון עצמאי והעברת עותקי פרויקטים. ניסוי שחזור סינתטי עבר; התחברות ושיחת Codex אמיתית אומתו לפני החלפה, אך הבדיקה המלאה לאחר החלפה עדיין פתוחה. תוקנו חישובי החיסכון והמכסה: גם מכונות deallocated נספרות. מתועדים מצב המימוש המקומי, פערי ההפעלה בענן, בידוד הסביבה החדשה ושערי הקבלה לפני מעבר משתמשים. הפיתוח בסביבה החדשה אושר; הנתיב המקורי נשמר לפי ההפניה של הבעלים. סטטוס הפריסה והקבלה העדכני ברישום Azure הנפרד.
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
- Development-root cleanup (2026-10-10): removed the installed `.agents/skills/editorlm-*/` copies and generated workflow appendices from root `AGENTS.md` / `CLAUDE.md`; retained their development guidance and the canonical templates/service skills. Removed installation-added read-only rules from `.vscode/settings.json`. No root `sources/`, `work/`, or `.editorlm/index.sqlite` was present. Preserved `.editorlm/ocr-experiment/`, test environments, conflict copies and historical releases; recovery copies and a hash manifest are local under ignored `output/cleanup-backups/2026-10-10-editorlm-shell/`.

This reconciliation used local code and existing verification records. It did not rerun cloud deployment, submit quota requests, change accounts, publish installers or create a new migration.

Billing consolidation (2026-10-08): active documents are numbered 00–13. Billing 01 owns the development order; 11 owns payment implementation; 12 owns integrated user/cloud lifecycle and the immediate guarded test reset; 13 owns operations/retention. The redundant remaining-work index is retained in [Archive/Billing](Archive/Billing/Accounts_and_Billing_Remaining_Work_2026-10-08.md). The cloud plan is no longer an undecided Future_Plans item. New inactivity/storage thresholds remain decisions. The operator reset and Windows launcher are local tooling, not a deployed customer-deletion feature. Cloud pricing (2026-10-08): the credit model, cloud resource add-ons, tool price list and the two deployments (EditorLM cloud, customer-hosted Linux server) are merged into Billing 00 sections 3, 4.12–4.14 and 10; documents 01, 11 (section 0) and 12 carry the aligned implementation notes. No separate pricing proposal document remains.

Cloud update scope clarification (2026-10-08): `Implementation_Plans/Cloud_Self_Update_Rollout_Plan_HE.md` explicitly covers both existing environments and the software/bootstrap package for new environments, with shared release identity, safe promotion, separate receipts and rollback. Automatic rollout remains a requested design, not an active updater.

Bootstrap retention and Yoav deployment (2026-10-08): chapter 11 records the guarded active controller package (Codex 26.1002.51308 plus approved PDF/language repairs), independent readback and the returned read-only heartbeat. Chapter 13 describes current behavior; the self-update plan now covers both bootstrap packages and existing environments. Automatic rollout remains unimplemented.

Self-update review correction (2026-10-08): the plan now treats the deleted Gmail sandbox as history, requires rebuilt fresh-install and seeded-update cycles with frozen previous/candidate releases and off-machine evidence, includes EditorLM in the common manifest, and specifies narrow controller-mediated download/report identity, protected CI signing/key rotation, replay prevention, disk cleanup and bounded wake activation. The sandbox runbook/JSON retain their historical hashes while marking account/VM deletion and acceptance open. This documentation revision grants no environment or deployment permission.

Second self-update review (2026-10-08): the two-account model is preserved—persistent office update testing and full Gmail reset/re-signup for fresh provisioning, using the existing reset path rather than a new account-preserving rebuild operation. The plan now uses one global release sequence across channels, rejects downgrade-by-channel-switch, and anonymizes the unrelated user deployment reference. Existing Billing 12 wording matches the current Gmail-only interactive launcher. This revision changed no reset tool or cloud environment.

Documentation archive pass (2026-10-08): at the owner's request the `Installation`, `Corrections` and `Copilot` topic folders were closed and moved under `Archive/`, together with the historical cloud sandbox runbook and release JSON. Active folders are now the Project Book, `Future_Plans/`, `Implementation_Plans/` and `Billing/`. Correction 11 remains an unimplemented open gap in chapter 9. This was document organization only; no code, skill, environment or deployment change.

Cloud release local implementation (updated 2026-10-09): [contract/installer acceptance](Implementation_Plans/Cloud_Release_Installer_Local_Implementation_HE.md) covers signed metadata, generation-aware installation/recovery, private download, independent installed-state inspection and pinned-input candidate assembly. Five verified inputs and a passwordless read-only CI identity are now staged in the dedicated `release-inputs` container. The isolated `codex/dedicated-azure-release` checkout is versioned 2.6.49; npm dependency downloads await explicit approval after automatic review rejected them, so no VSIX or CI candidate exists yet. Latest test maintenance admission passed local controller checks and nginx syntax validation without activation. Recurring updates, signed restore, archive acceptance, paid billing and the actual build/promotion cycle remain open. See [the current execution record](Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md); no unsigned deployment or production promotion is authorized by these results.

Cloud release infrastructure checkpoint (2026-10-08): the local-installer acceptance document now records owner-authorized private cloud-releases storage, container-scoped controller read verification and an RBAC/purge-protected empty Key Vault. Signing remains pending owner decisions: Azure Key Vault does not offer the current Ed25519 algorithm, and native GitHub required reviewers were rejected for the private repository (422); the partial empty environment was removed. No signing key, CI federation, release or user-environment update was created.

Cloud signing approved follow-up (2026-10-08): owner-approved ES256/P-256 verification and owner-only main dispatch are implemented with 55 passing local checks. Non-exportable root/release keys, CI managed identity/federation and a main-only cloud-releases environment with public configuration exist; no signing permissions or live proof yet. The installer acceptance document contains the exact Portal/CLI role files, key-scoped assignment, versioned key URI, proof hash and next-day administrative handoff. No release, user deployment or root-key CI access was introduced.

ES256 preparation CI acceptance (2026-10-08): accounts/billing 37842511648 and skill-service 37842511475 passed on b990687a (source 9c03c9ed); Linux has 54 focused passes and one Windows-only skip, with 55 local Windows passes. The installer acceptance document records exact receipts and the next-day signer-role handoff; the proof workflow has not been dispatched and PR #39 stays draft.

Cloud candidate compatibility preparation (2026-10-09): [current trial runbook](Implementation_Plans/Cloud_Sandbox_Update_Runbook_2026-10-09_HE.md) and [frozen evaluation record](Implementation_Plans/Cloud_Sandbox_Release_2026-10-09.json) record the owner-approved Codex 26.1007.21434, Claude 2.1.295 and code-server 4.141/Copilot 0.69 trial. Archive/bundle/helper hashes are frozen; 83 local checks passed with four retired-Codex fixture skips. The current test workspace was identified/woken and idle admission verified, but no candidate was installed. Azure signer role is absent; unsigned activation remains forbidden. A code-server base update is not an existing installer component and retains its separate signed installation/rollback gate.

October 9 trial evidence follow-up: all three frozen archives are cached in the verified test VM only, with independent hash readback and off-machine receipts. Linux isolated actual-bundle mocks passed 27 cases (five fixture skips), native toolbar commands/icons were verified, and accounts/billing 37900402411 plus skill-service 37900402298 passed on f59491ad; deploy was skipped. Active versions remain the old baseline. The runbook explicitly separates cache/test execution from signed activation and records all RTL preparation dependencies in the operator archive.
## הליך כניסה מקוצר בענן הקיים

- [מימוש ושחרור שלושת המסכים](Implementation_Plans/Onboarding_Three_Screens_Implementation_HE.md): כניסה, ניסיון והקמת פרויקט; משתמש קיים ממשיך ב־Explorer ומנהל פתיחה ויצירה בפאנל הפרויקטים.
- [מסמך העבודה עם צילומי המקור](Future_Plans/Onboarding_Simplification_HE.md) ו[הדמיה בעברית](Future_Plans/Onboarding_Three_Screens_HE.html). תוכניות בתשלום הן הצעה עתידית בלבד.
