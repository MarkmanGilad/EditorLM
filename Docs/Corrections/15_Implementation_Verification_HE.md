# 15 — דוח מימוש ואימות

תאריך: 30.09.2026. [תוכנית 15](15_Workflow_And_Skills_Plan_HE.md) אושרה למימוש. לפני השינויים נשמרו התוכנית, ההצעה והעדכון המאושר ל־Finalize בקומיט `7f8aaf9`.

## תוצאה והיקף

- ה־Workflow הפעיל זהה ל־[נוסח המאושר](WORKFLOW_Proposed.md): 527 מילים במקום 1,132.
- התחזוקה מטמיעה אוטומטית כל מקור בעל טקסט קנוני עדכני ושמיש ומיקומים תקינים, כולל מקורות חדשים ומתוקנים. אין תלות באישור לכל מקור או בהשלמת בדיקות הסוכן. הסכמת ההתקנה ובדיקות החשבון הקיימות נשמרו.
- בבקשת אומדן או הצעה ללא נתיבים מפורשים נבחרים כל המקורות הכשירים, גם בקורפוס חלקי. מקור לא כשיר מוחרג עם סיבה; מפת מיקומים פגומה במקור אחד אינה מכשילה את יתר המקורות. גבולות מפורשים נשארים נתונים טכניים.
- נשמרו בדיקות זהות וגרסה, נעילת פעולות, עצירה בעת ביטול התחזוקה, המתנה למכסה ושימוש חוזר בתוצאות ששולמו. רישום אישור אינו פותח מחדש אינדקס תקין. פרסום טקסט קנוני כבר סימן הטמעה כממתינה; מנגנון הפרסום הקיים נשמר.
- עודכנו הסקילים, שתי מעטפות התיאור, תיאורי הכלים, AGENTS ו־CLAUDE, וספר הפרויקט בשתי השפות. ההוראות מבדילות בין עיבוד שעדיין רץ לבין מקור שנכשל; שאלות כפופות גם הן לאיסור עקיפת ההמרה.
- ההפניה לסקילים מיוחדים מבוססת על היכולות המותקנות, לפני בירור המסמך. נוהל השאלות נמצא ב־Corpus; Plan והטיעון הרפואי משתמשים בכללי הראיות ב־Draft. תוכנית, סקירה ו־Finalize נשארו לבחירה.

גרסת הקוד המקומית: **2.6.14**; קטלוג **179**; Workflow **1.0.38**. ההנחיות שהשתנו דורשות לקוח 2.6.14. Finalize נשאר בגרסה 1.0.35 שנשמרה בקומיט המקדים. סכמות המקור והאינדקס לא השתנו. לא נוספו מיגרציות.

## בדיקות

- לאחר הערת הסקירה תוקן גם תיאור הפרמטר `sources` של `editorlm_quote_embedding`, ונוספה בדיקת חוזה. בוצעה הרצה מלאה נוספת ללא עריכות במקביל: **956 עברו, 0 נכשלו, 4 דולגו**, מתוך 960; 120.15 שניות. לוג: `.test-runtime/workflow15-release-final-tests.log`.
- `npm test`: **956 עברו, 0 נכשלו, 4 דולגו**, מתוך 960 בדיקות; הבנייה הכלולה עברה. לוג מקומי: `.test-runtime/workflow15-final-tests.log`.
- במסגרת ההרצה עברו גם **125 בדיקות Python** של שירות הסקילים ו־**15 תרחישי Git מקומיים ומבודדים** של מפרסם הנוסחים. בדיקת המפרסם אינה פרסום של המאגר הזה.
- `npm run check:embedding-edge`: רכיבי הטוקנייזר תואמים למקורות הקנוניים.
- `npm run compile` נוסף אחרי ניקוי import לא נחוץ עבר; `git diff --check` עבר.
- לאחר יישור ניסוח העיבוד האוטומטי גם בהנחיות השורש, הורצו שוב **91 בדיקות projectWorkflow — כולן עברו**. לוג: `.test-runtime/workflow15-root-guidance-tests.log`.
- ארבעת הדילוגים: שתי בדיקות רינדור PDF בסביבה מותקנת, ייצוא/רינדור ב־Word מותקן ובדיקת הרשאות חשבונאות מול שירות פרוס. אלו תלויות סביבה שלא הופעלו, ולא בדיקות שעברו.
- בהרצה מלאה קודמת נכשלו שמונה ציפיות ישנות לגרסאות ולנוסחים; הן עודכנו ונבדקו גם בנפרד לפני ההרצה המלאה התקינה. בדיקות המימוש החדשות עברו.

בדיקות ההתנהגות בקוד מכסות טקסט עם בדיקות OCR ממתינות וללא רשומות אישור, הוספת מקור לאחר פתיחה מחדש, תיקון טקסט ורענון, שינוי סטטוס בדיקה ללא הטמעה חוזרת, החרגת טקסט ריק או מיושן ומפה פגומה, התאוששות מקור, המתנה למכסה, שמירת וקטורים ששולמו ומניעת תחרות ופרסום לגרסה שגויה.

בדיקות ההנחיות מכסות התאמה מדויקת להצעה, ספירת מילים, הפניות בין סקילים, הצעת יכולות לפני בירור מסמך, פתיחת תוצרי Plan והערכת פערים, וכלל ההמתנה גם בשאלות. המשך לאחר כשל, לרבות אחרי בקשת כתיבה שכבר המתינה, מאומת בחוזה ההנחיות; אין בכך הוכחת ציות של מודל חי. חוזי MCP נבדקו באמצעות התעבורה עבור Codex, Claude ו־Copilot, כולל מסירה מלאה של גופי ההנחיות.

הבדיקות השתמשו בסביבת Python המקומית הקיימת `.test-runtime/skill-delivery-venv`; לא הותקנו תלויות.

## אורך ההנחיות

הבסיס הקבוע הוא `e49afa79e3cce8e0bf9675d45276aa01f9a0a4bd`, לפני עדכון Finalize. ספירה לפי `\S+` לכל הקובץ, כולל frontmatter. כל קובץ עומד בתקרת תוספת מצטברת של 25 מילים. לא שונו קובצי reference.

| קובץ | בסיס | לאחר המימוש | הפרש |
| --- | ---: | ---: | ---: |
| `embedding` | 465 | 393 | -72 |
| `source-processing` | 688 | 703 | +15 |
| `draft` | 727 | 711 | -16 |
| `plan` | 279 | 280 | +1 |
| `medical-committee-argument` | 317 | 318 | +1 |
| `medical-evidence-classification` | 1001 | 997 | -4 |
| `corpus` | 506 | 519 | +13 |
| `document-review` | 372 | 380 | +8 |
| `evidence-assessment` | 336 | 341 | +5 |
| `finalize` | 389 | 408 | +19 |
| מעטפת `embedding` | 53 | 52 | -1 |
| מעטפת `evidence-assessment` | 48 | 44 | -4 |

## גבולות האימות והמסירה

המימוש נבדק מקומית. ב־30.09.2026 המשתמש הורה לבצע קומיט, פוש ופרסום; הפריסה תופעל אוטומטית אחרי CI. לפני מסירת הקומיט לפריסה לא בוצעו ניסויי סוכן חי בתשלום, קריאות לספק הטמעה אמיתי, פריסת שירות, push, פרסום יכולות חתומות או אריזת מתקינים. בדיקות macOS הן בדיקות חוזים ופתרון חבילות סינתטי; לא בוצעה הרצה במקינטוש. אין טענה לאימות התנהגות סוכן בהמתנה, בכתיבה מוקדמת או בפתיחת תוצרים. בדיקות אלו נשארות שער קבלה לפני פרסום, בהתאם לתוכנית.

שינויי SharePoint שהיו בתיקיית העבודה אינם חלק ממימוש זה ונשמרו בנפרד. היסטוריית הבדיקות והצילומים המקוריים לא שוכתבו; התאמות הציפיות נשמרו בנפרד ב־`test/fixtures/workflow15Guidance.json`.

## השינויים המדויקים בסקילים ובמעטפות

ההפרש הבא נמדד מול אותו בסיס קבוע, ולכן כולל גם את עדכון Finalize שקדם למימוש התוכנית.

<details>
<summary>הצגת ההפרש לכל קובץ</summary>

```diff
diff --git a/gateway/skill-service/skills/corpus/SKILL.md b/gateway/skill-service/skills/corpus/SKILL.md
index 5a51968d..5a24cd97 100644
--- a/gateway/skill-service/skills/corpus/SKILL.md
+++ b/gateway/skill-service/skills/corpus/SKILL.md
@@ -9,3 +9,3 @@ description: Use the authoritative, generated Corpus Map to navigate registered
 
-Load the declared `shared.source-references` before original-link lookup or cited findings; ordinary corpus navigation or state inspection does not require it. Workflow owns the question-answering procedure.
+Load the declared `shared.source-references` before original-link lookup or cited findings; ordinary corpus navigation or state inspection does not require it. Answer source questions in chat. Only on request, save the question, findings, links and open points in `work/<NAME>.md`.
 
diff --git a/gateway/skill-service/skills/document-review/SKILL.md b/gateway/skill-service/skills/document-review/SKILL.md
index 1e4745c7..fa384247 100644
--- a/gateway/skill-service/skills/document-review/SKILL.md
+++ b/gateway/skill-service/skills/document-review/SKILL.md
@@ -24,3 +24,3 @@ Load `shared.source-references` before checking or correcting cited material. Lo
 
-For many corrections to an existing user-facing working or deliverable document, start at the beginning: present one concrete correction, wait for approval, apply it, then present the next. If the user asks to apply all corrections together, initially or later, complete the remaining corrections without further approvals. Do not ask again for a specific correction already approved. This rule does not apply to plans or internal records.
+A review request alone does not authorize rewriting. For approved corrections to an existing user-facing working or deliverable document, start at the beginning: present one concrete correction, wait for approval, apply it, then present the next. If the user asks to apply all corrections together, initially or later, complete the remaining corrections without further approvals. Do not ask again for a specific correction already approved. This rule does not apply to plans or internal records.
 
diff --git a/gateway/skill-service/skills/draft/SKILL.md b/gateway/skill-service/skills/draft/SKILL.md
index 45a86a6c..6f60c68f 100644
--- a/gateway/skill-service/skills/draft/SKILL.md
+++ b/gateway/skill-service/skills/draft/SKILL.md
@@ -15,3 +15,3 @@ Write the document as Markdown at `work/<document-id>.md` with a descriptive nam
 - Give any readiness warning in the same message.
-- Create a plan only on request or acceptance.
+- Create a plan only on request or acceptance. Without a written plan, clarify material unresolved writing decisions in conversation.
 
@@ -23,3 +23,3 @@ Write the document as Markdown at `work/<document-id>.md` with a descriptive nam
 
-- Before writing or revising, check `editorlm_project_status` or `editorlm_get_source_processing_status` for the relevant sources, including any plan's per-section sources, and apply Workflow's Writing readiness rule. Unfinished conversion, required completion/reviews or embedding requires a warning and a pause unless the user explicitly instructed writing despite it. Without that override, do not begin even the supported sections.
+- Before writing or revising, check `editorlm_project_status` or `editorlm_get_source_processing_status` for relevant sources, including a plan’s per-section sources. Apply Workflow step 4 and its Wait for conversion rule.
 - Read a starter or example from `sources/` only when the user chose it; preserve the requested structure and style, and never copy its content or cite it as evidence.
diff --git a/gateway/skill-service/skills/embedding/SKILL.md b/gateway/skill-service/skills/embedding/SKILL.md
index 66ac8a97..f8b45e6a 100644
--- a/gateway/skill-service/skills/embedding/SKILL.md
+++ b/gateway/skill-service/skills/embedding/SKILL.md
@@ -2,3 +2,3 @@
 name: editorlm-embedding
-description: Embed selected current canonical text, check index readiness, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
+description: Check automatic whole-corpus embedding, resolve blocked indexing, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
 ---
@@ -9,3 +9,3 @@ description: Embed selected current canonical text, check index readiness, and u
 
-1. Apply the workflow's shared scope rule: source completion or installation consent alone does not select a source for embedding.
+1. Follow Workflow step 3: EditorLM embeds all current usable canonical text with valid locations, including new and corrected sources. Pending agent checks do not block it.
 2. Load `editorlm-corpus` before using completion records.
@@ -14,7 +14,5 @@ description: Embed selected current canonical text, check index readiness, and u
 
-1. Before `editorlm_quote_embedding` with `mode: "quote"`, call `editorlm_project_status` to refresh the account snapshot and choose selected source paths. If no scope is selected, offer one specific scope. The quote checks each selected source's current usable canonical text. That publication includes text corrections and visual transcriptions or descriptions published through the source tools; use its current revision.
-2. Before first execution, record an embedding approval for each selected source through `editorlm_update_source_record`: continuing unless the user explicitly limits it to one execution. Reuse an existing matching approval; do not ask again merely to record it or infer one from completed artifacts.
-3. For a recorded continuing approval, local maintenance owns execution and refresh; do not create a competing request. For an explicitly one-time source scope outside maintenance, call `editorlm_quote_embedding` with `mode: "quote"`, then `editorlm_embed_sources`.
-4. Refresh a stale quote internally for that one-time execution; never expose IDs or expiry details.
-5. If allowance is insufficient: leave embedding pending and report only supplied allowance details. Continuing maintenance resumes under its existing approval when an account-allowance change is detected, including by a later `editorlm_project_status` call. Do not recommend purchasing or adding allowance, renewed approval, or asking the agent to restart or check again unless the user requests account or recovery options.
+1. Call `editorlm_project_status` to refresh the account snapshot and inspect readiness across all registered sources. Use current canonical text, including published corrections and visual transcriptions or descriptions.
+2. Local maintenance owns embedding and refresh automatically. Do not record per-source embedding approvals, select a user-approved scope, or create competing quotes or executions. Use the returned recovery action for a blocked source; pending checks are not an embedding failure.
+3. If allowance is insufficient: leave embedding pending and report only supplied allowance details. Maintenance resumes when an account-allowance change is detected, including by a later `editorlm_project_status` call. Do not recommend purchasing or adding allowance, renewed approval, or asking the agent to restart or check again unless the user requests account or recovery options.
 
@@ -30,4 +28,4 @@ description: Embed selected current canonical text, check index readiness, and u
 - If called by another skill, return to it before replying. Do not stop at an internal substep.
-- For direct embedding requests, report readiness and continue already selected work. Otherwise use Workflow's ordered choices for the next output.
-- If useful sources remain unprocessed, ask approval to process one exact source path.
+- For direct embedding requests, report readiness and continue already selected work. Otherwise use Workflow steps 5–6 to choose the next output.
+- For sources awaiting conversion, follow Workflow’s Wait for conversion rule. Use `editorlm-source-processing` for remaining agent checks within their approved scope.
 - If blocked, leave embedding pending. For insufficient allowance follow the waiting rule above; for other failures give only the recovery action supported by the result.
diff --git a/gateway/skill-service/skills/evidence-assessment/SKILL.md b/gateway/skill-service/skills/evidence-assessment/SKILL.md
index 7f005711..5edcb8b1 100644
--- a/gateway/skill-service/skills/evidence-assessment/SKILL.md
+++ b/gateway/skill-service/skills/evidence-assessment/SKILL.md
@@ -2,3 +2,3 @@
 name: editorlm-evidence-assessment
-description: Identify material evidence gaps. Use when it is necessary to determine what evidence is missing, unresolved, outdated, or insufficient for the current task.
+description: Identify material evidence gaps. Use when the user requests a separate assessment of missing, unresolved, outdated, or insufficient evidence.
 ---
@@ -19,3 +19,3 @@ If relevant gap findings or proposed examinations are recorded in an existing do
 - Create the configured `Evidence gaps` path only when material gaps are found.
-- If a gap document already exists, update it instead of creating another file.
+- If a gap document already exists, update it instead of creating another file. Open created or updated documents with `editorlm_open_project_file` unless declined.
 - Remove verified resolved gaps. Record closure in chat or `WORK_LOG.md`, never in this document.
diff --git a/gateway/skill-service/skills/finalize/SKILL.md b/gateway/skill-service/skills/finalize/SKILL.md
index 91537f74..5aac1f53 100644
--- a/gateway/skill-service/skills/finalize/SKILL.md
+++ b/gateway/skill-service/skills/finalize/SKILL.md
@@ -9,3 +9,3 @@ description: Produce or update a validated DOCX, PPTX, PDF, or HTML deliverable
 
-If unspecified, ask for DOCX, PPTX, PDF or HTML. Use the route below and load its applicable references through `get_skill_reference` before the dependent action:
+Offer Word (DOCX), PDF, PowerPoint (PPTX) or HTML and ask which format the user wants, unless already specified. For another requested format, check how it can be produced. Use the route below and load its applicable references through `get_skill_reference` before the dependent action:
 
diff --git a/gateway/skill-service/skills/medical-committee-argument/SKILL.md b/gateway/skill-service/skills/medical-committee-argument/SKILL.md
index 3b3c2da7..de379a9b 100644
--- a/gateway/skill-service/skills/medical-committee-argument/SKILL.md
+++ b/gateway/skill-service/skills/medical-committee-argument/SKILL.md
@@ -7,3 +7,3 @@ description: Write a concise medical-committee or insurance argument from the us
 
-Use the user's request and relevant current source evidence to develop the argument. Load `editorlm-corpus` to locate sources; use bounded canonical reads and semantic retrieval within the selected scope. If a current medical summary or classification exists, use its relevant structure, findings, provision matches and links under Workflow's evidence-use rule. Preserve uncertainty, chronology and any currency warning; undated findings do not establish persistence. Flag known changes affecting the conclusions. Load `shared.source-references` before creating or changing citations, checking original passages or looking up an original link.
+Use the user's request and relevant current source evidence to develop the argument. Load `editorlm-draft`; apply Find supporting material for evidence without starting another writing route. If a current medical summary or classification exists, use its relevant structure, findings, provision matches and links under Draft’s Find supporting material section. Preserve uncertainty, chronology and any currency warning; undated findings do not establish persistence. Flag known changes affecting the conclusions. Load `shared.source-references` before creating or changing citations, checking original passages or looking up an original link.
 
@@ -23,2 +23,2 @@ When the request or plan includes statutory assessment, load the declared `medic
 - Add a lower section listing documents indicating lower disability, with original links and implications.
-- Focus material gaps on documents and examinations needed for full recognition. If current medical documents or the configured `Evidence gaps` path contain relevant findings, reuse them under Workflow's evidence-use rule without repeating an assessment or creating another gap document.
+- Focus material gaps on documents and examinations needed for full recognition. If current medical documents or the configured `Evidence gaps` path contain relevant findings, reuse them under Draft’s Find supporting material section without repeating an assessment or creating another gap document.
diff --git a/gateway/skill-service/skills/medical-evidence-classification/SKILL.md b/gateway/skill-service/skills/medical-evidence-classification/SKILL.md
index fdee9d16..bd20db04 100644
--- a/gateway/skill-service/skills/medical-evidence-classification/SKILL.md
+++ b/gateway/skill-service/skills/medical-evidence-classification/SKILL.md
@@ -9,3 +9,3 @@ description: Organize a selected medical source scope by user-chosen topics into
 
-Offer medical-file organization only when `medical.il-disability` is listed under Installed project capabilities in `.editorlm/PROJECT_MAP.md`, as the last option in Workflow's ordered choices.
+Offer medical-file organization only when `medical.il-disability` is listed under Installed project capabilities in `.editorlm/PROJECT_MAP.md`, following Workflow step 5.
 
@@ -82,2 +82,2 @@ A document that belongs to several topics is listed under each of them, each ent
 - Before creating or updating it, load `medical.topic-summary`; it holds the summary document's structure and rules. When the request or plan includes statutory assessment, also load the declared `medical.regulation-matching` reference before provision matching or dependency checks.
-- After completing the selected output, continue already requested work or offer the next useful action through Workflow's ordered choices.
+- After completing the selected output, continue already requested work or offer the next useful action through Workflow steps 5–6.
diff --git a/gateway/skill-service/skills/plan/SKILL.md b/gateway/skill-service/skills/plan/SKILL.md
index 00e135b9..246d82f2 100644
--- a/gateway/skill-service/skills/plan/SKILL.md
+++ b/gateway/skill-service/skills/plan/SKILL.md
@@ -8,3 +8,3 @@ description: Create or revise a source-grounded writing plan. Use when the user
 - Create or revise the configured `Plan` path pattern only after an explicit planning request or acceptance of a planning offer. A request to draft, revise or write immediately does not authorize a plan; without planning approval, return to the requested writing without creating a plan or substitute outline. Name its target document as `work/<document-id>.md`; do not overwrite another document's artifacts.
-- Read relevant corpus knowledge and the configured `Evidence gaps` path when relevant. Before relying on a source, apply the workflow's shared evidence-use rules and record material limitations or gaps.
+- Load `editorlm-draft` and use only its Find supporting material section for evidence, without starting drafting or repeating the planning offer. Record material limitations or gaps.
 - Fit the plan to the request. Record its purpose, audience, structure, format, evidence needs, assumptions and decisions. For a detailed plan, record each section's source scope and processing status; an outline need not be detailed.
@@ -12,2 +12,2 @@ description: Create or revise a source-grounded writing plan. Use when the user
 - Load `shared.source-references` only when the plan records source citations, versions or user-facing source links.
-- Report the plan file and `work/` folder and ask for review. Authorization to create the plan is not approval of its contents. Record content approval only once given; an explicit waiver of review applies only to an authorized plan and is not content approval. If writing was requested, include readiness gaps in the plan-review request, then continue to Draft after review or waiver. If the user skips planning, return to Draft. Plan approval alone does not authorize drafting.
+- Open the plan with `editorlm_open_project_file` unless declined; report its filename and folder and ask for review. Authorization to create the plan is not approval of its contents. Record content approval only once given; an explicit waiver of review applies only to an authorized plan and is not content approval. If writing was requested, include readiness gaps in the plan-review request, then continue to Draft after review or waiver. If the user skips planning, return to Draft. Plan approval alone does not authorize drafting.
diff --git a/gateway/skill-service/skills/source-processing/SKILL.md b/gateway/skill-service/skills/source-processing/SKILL.md
index 8956c378..dbcc1c9a 100644
--- a/gateway/skill-service/skills/source-processing/SKILL.md
+++ b/gateway/skill-service/skills/source-processing/SKILL.md
@@ -38,2 +38,2 @@ EditorLM automatically converts every supported registered source. This skill co
 - For each source in the approved completion scope, read enough current canonical text to create or validate a two- or three-sentence corpus description, including a source with no visual-review items. Reuse a current accurate description or publish it through `editorlm_update_source_record` before reporting aggregate source completion. Preserve material limits and outstanding obligations.
-- Continue the selected action. Use Embedding for its selected scope; otherwise propose one useful embedding scope under Embedding's rules. When embedding is ready and no output has been selected, use Workflow's ordered choices.
+- Embedding and refresh run automatically for all usable canonical sources, independently of agent checks. Use `editorlm-embedding` for readiness or blockers. Continue the selected action under Workflow step 4; report failed sources and continue supported work without another choice question. If no output is selected, use Workflow steps 5–6.
diff --git a/resources/project-shell/skills/stubs/embedding/SKILL.md b/resources/project-shell/skills/stubs/embedding/SKILL.md
index 1755c1bc..436f60b8 100644
--- a/resources/project-shell/skills/stubs/embedding/SKILL.md
+++ b/resources/project-shell/skills/stubs/embedding/SKILL.md
@@ -2,3 +2,3 @@
 name: editorlm-embedding
-description: Embed selected current canonical text, check index readiness, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
+description: Check automatic whole-corpus embedding, resolve blocked indexing, and use local semantic retrieval. Use when the user asks to embed sources, check retrieval readiness, or search processed sources.
 ---
diff --git a/resources/project-shell/skills/stubs/evidence-assessment/SKILL.md b/resources/project-shell/skills/stubs/evidence-assessment/SKILL.md
index 141b0863..e60cf365 100644
--- a/resources/project-shell/skills/stubs/evidence-assessment/SKILL.md
+++ b/resources/project-shell/skills/stubs/evidence-assessment/SKILL.md
@@ -2,3 +2,3 @@
 name: editorlm-evidence-assessment
-description: Identify material evidence gaps. Use when it is necessary to determine what evidence is missing, unresolved, outdated, or insufficient for the current task.
+description: Identify material evidence gaps. Use when the user requests a separate assessment of missing, unresolved, outdated, or insufficient evidence.
 ---
```

</details>
