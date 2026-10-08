> Archived 2026-10-08. Historical plan/evidence; original status statements below describe their own checkpoint. Current implementation: Project Book; remaining acceptance: chapter 9; dated deployment evidence: chapter 11.

# 14 — ביטול נושא הפרויקט

סטטוס: המימוש המקומי הושלם ב־29.09.2026 לאחר אישור מפורש. השלב, הסקיל ותפקיד המסמך הוסרו, וכלל הצעת התכנון המשולבת בשער המוכנות הוחל. פרויקטים ישנים ומיגרציה נשארו מחוץ לתחום. אריזה, התקנה, פריסה ופרסום לא בוצעו. התוצאות מפורטות ב[דוח האימות המשולב לתיקונים 13–14](14_Implementation_Verification_HE.md). נוצרה ועודכנה: 29.09.2026.

## 1. מטרת השינוי

לבטל את נושא הפרויקט כשלב, כמסמך מנוהל וכסקיל. הכיוון של כל תוצר יגיע מהבקשה הנוכחית ומתוכנית המסמך, אם המשתמש ביקש או אישר תוכנית. לפני ניסוח מסמך חדש במסלול Draft — וכן לפני טיעון רפואי חדש — הסוכן יציע תכנון פעם אחת וימתין לתשובה, אלא אם המשתמש ביקש לכתוב מיד או בלי תוכנית.

נושא הפרויקט נועד לכוון עיבוד מקורות וסיכומי הקשר. במצב שלאחר תוכנית 13, EditorLM ממיר אוטומטית מקורות רשומים נתמכים; העבודה המאושרת שנותרת לסוכן היא השלמת טקסט, סקירות, כיסוי ותיאור מקור, ואינה זקוקה למסמך כיוון כללי. האזכורים שנותרו משתמשים בנושא כאחד מכמה אותות הקשר, אך הבקשה, היקף המקורות המאושר ותוכנית מסמך ישימה מספקים את ההקשר הנדרש בלי קובץ פרויקט נוסף.

## 2. התוצאה הרצויה והגבולות

### 2.1 הסרת נושא הפרויקט

- אין שלב Project Subject ב־Workflow, אין סקיל `editorlm-project-subject` או מעטפת, ואין תפקיד `subject`, placeholder, שורת הגדרה או קישור עבורו ב־`PROJECT_SETTINGS.md` או ב־`PROJECT_MAP.md`.
- `PROJECT_MAP.md` אינו משאיר כותרת “Project direction” שמכילה רק הגדרות; הכותרת משתנה ל־“Project configuration”.
- אין מסמך חלופי, תקציר פרויקט, שדה “נושא” בתוכנית או הוראה המסבירה למשתמש שהמנגנון הוסר. מסמך רקע שהמשתמש מבקש הוא מסמך רגיל ב־`work/`.
- עיבוד מקורות נשען על הבקשה ועל היקף המקורות שהמשתמש אישר. כאשר המשתמש לא בחר פעולה, הסוכן מציג את אפשרויות `Choose the next action` הקיימות ב־Workflow, בלי להגדיר נושא פרויקט ובלי ליצור הקשר קבוע.
- פרויקטים קיימים, קבצים קיימים, תאימות ומיגרציה מחוץ לתחום. אין למחוק, להעביר, לשנות שם או לפרש מחדש קובץ נושא קיים, ואין להוסיף מסלול מיגרציה, קריאה סלחנית או ניקוי.

### 2.2 הצעת תכנון חד־פעמית

- הכלל חל רק על בקשה ראשונה לנסח מסמך כתיבה חדש במסלול Draft או טיעון רפואי חדש. הוא אינו חל על תיקון מסמך קיים, יצירת תוכנית, הערכת ראיות, עיבוד או מיון מקורות, סיכום רפואי משולב שאושר, חבילת ראיות, Review/Verify או Finalize.
- אם אין תוכנית ולא התקבלה החלטת תכנון למסמך, הסוכן מציע תכנון בקצרה וממתין. אם Writing readiness מחייב אזהרה לפי המקורות שעליהם הבקשה נשענת, האזהרה והצעת התכנון נמסרות באותה הודעה. אין כתיבה או קובץ תוכנית באותה תגובה.
- בקשה מפורשת “כתוב עכשיו” או “בלי תוכנית” מדלגת על ההצעה. דחיית ההצעה מובילה לכתיבה ישירה, ואין מציעים שוב תכנון לאותו מסמך. אין מצב או artifact חדש לצורך ההחלטה; בהמשך משימה מסתמכים על השיחה ועל `WORK_LOG.md` לפי כללי הרישום הקיימים.
- תוכנית נוצרת רק לפי בקשה מפורשת או קבלת ההצעה. אישור ליצור תוכנית אינו אישור לתוכנה, ואישור תוכן התוכנית אינו כשלעצמו אישור לכתוב מסמך שלא התבקש.
- בקשה נוכחית גוברת על תוכנית קיימת. רק תוכנית המסמך הנוכחי משמשת הקשר; תוכנית ישנה או סותרת אינה מפעילה דרישות שהמשתמש ביטל.
- סקיל Plan ממשיך לרשום מטרה, קהל, מבנה, פורמט וצורכי ראיות. אין להוסיף לו שדה “נושא”.

### 2.3 סדר מול מוכנות המקורות

- בבקשה למסמך חדש, הסוכן בודק את מוכנות המקורות שעליהם הבקשה נשענת לפני החזרת השליטה. אם נדרשות גם הצעת תכנון וגם אזהרת מוכנות, שתיהן נמסרות באותה הודעה ונוצרת עצירה אחת.
- תשובת המשתמש צריכה להכריע את בחירת התכנון ואת הפעולה הנדרשת לפי Writing readiness: השלמת המקורות או הוראה מפורשת לכתוב למרות הפער. אין להסיק override מדחיית התכנון בלבד; אם התשובה חלקית, מבקשים רק את ההכרעה החסרה ולא חוזרים על ההצעה או האזהרה.
- אם התכנון מתקבל, בעת בקשת הסקירה של התוכנית נבדקת המוכנות שוב לפי המקורות שהתוכנית מייחסת למסמך. פער חדש או מורחב מדווח באותה בקשת סקירה, ולא בעצירה נוספת אחריה.
- בתיקון מסמך קיים אין הצעת תכנון; שער המוכנות חל מיד כרגיל.

### 2.4 התאמת תקנות

- `medical.regulation-matching` נטען כאשר הבקשה או התוכנית כוללות הערכה סטטוטורית. במקרה של סתירה, הבקשה גוברת.

## 3. בסיס טכני שנבדק

- ההנחיות הפעילות הן `gateway/skill-service/workflow/WORKFLOW.md` וגופי הסקילים בשירות. `resources/project-shell/AGENTS.md` אינו מזכיר נושא או תכנון. `AGENTS.md` ו־`CLAUDE.md` בשורש מתארים את התנהגות המוצר לצורכי פיתוח ויעודכנו בלי יישור כללי ביניהם.
- הצעת התכנון קיימת ב־Workflow וב־Draft בלי חובת המתנה. הן הפסקאות הגבוהות והן פסקאות ה־user-choice ב־`AGENTS.md` וב־`CLAUDE.md` מורות כיום לכתוב באותה תגובה; צריך לתקן את שתיהן.
- Writing readiness נמצא ב־`WORKFLOW.md:44` וב־`skills/draft/SKILL.md:22`. במסמך חדש יש לשלב את אזהרת המוכנות בהצעת התכנון, ואם תוכנית נוצרת — לבדוק שוב את המקורות בבקשת הסקירה שלה.
- `upgradeProjectSubjectStartGuidance` ב־`src/project/projectInitializer.ts` מרענן בפועל את כלל נכסי הפרויקט המנוהלים. רק שמו קשור לנושא.
- `validateCoreSkillDeclaration` משווה בין הצהרת `editorlm.core` לבין מעטפות הליבה הארוזות. הגרסאות ההיסטוריות תחת `gateway/skill-service/capability-releases/` אינן מזכירות את הסקיל ואינן משתנות; `scripts/build-capability-packages.cjs` בונה מן ה־manifest חבילת ליבה חדשה, שאותה צריך לבדוק לצד ספירות הסקילים. אין לשנות snapshot פרטי או קובץ `.test-runtime`.
- רשומת `PROJECT_SUBJECT.md` ב־`projectStructureMigration.ts` היא שריד פעיל בלבד. היא תימחק בלי להוסיף התנהגות מיגרציה חלופית ובלי בדיקות לפרויקטים ישנים.

## 4. מפת השינויים בקוד, בנכסים ובתיעוד

| קבצים | שינוי |
| --- | --- |
| `gateway/skill-service/skills/project-subject/`; `resources/project-shell/skills/stubs/project-subject/` | הסרת גוף הסקיל והמעטפת. |
| `gateway/skill-service/manifest.json`; `src/gateway/managedContentCompatibility.ts`; `scripts/build-capability-packages.cjs` וצרכני הקטלוג | הסרת `editorlm-project-subject`, העלאת revision/גרסאות של הגופים ששונו, הסרת רצפת התאימות שלו, ובדיקת חבילת הליבה המחוללת. הסקריפט עצמו משתנה רק אם מתגלה הנחה קשיחה. |
| `src/core/workDocumentPaths.ts`; `src/core/projectSettings.ts` | הסרת התפקיד `subject`, שורת “Project Subject” והתווית ממסלולי שתי השפות ומשתי גרסאות המבנה. |
| `src/project/projectAssets.ts`; `resources/project-shell/PROJECT_MAP.md` | הסרת `PROJECT_SUBJECT_PATH` ו־`PROJECT_SUBJECT_LINK`; מחיקת הקישור ושינוי הכותרת ל־“Project configuration”. |
| `src/project/projectStructureMigration.ts` | מחיקת רשומת `PROJECT_SUBJECT.md` בלבד; אין מסלול מיגרציה חלופי. |
| `src/project/projectInitializer.ts`; `src/extension.ts`; קריאות הבדיקה | שינוי שם בלבד מ־`upgradeProjectSubjectStartGuidance` ל־`refreshManagedProjectShell`, בלי שינוי התנהגות. |
| Workflow, Draft, Plan, Source Processing, Evidence Assessment, Document Review, הסקילים הרפואיים וה־references המפורטים בסעיף 5 | הסרת ההקשר הישן, קביעת הצעת התכנון וסדרה מול Writing readiness. |
| `AGENTS.md`; `CLAUDE.md` | הסרת הזרימה, הבלוק והסטטוס הקנוני של Project Subject; תיקון כל ההוראות הסותרות לכתיבה ישירה באותה תגובה. |
| בדיקות ו־fixtures בסעיף 7.2 | הסרת הסקיל מרשימות הליבה, עדכון הספירות וה־golden assets, בדיקת היעדר, ושינוי תרחישי הקבלה כך שהכיוון נמצא בבקשה. |
| ספר הפרויקט בשתי השפות; `Docs/Archive/Future_Plans/Skills_Improvement_Requires_Review.md`; `Docs/Repository_Context.md`; `Docs/Corrections/00_Repair_Overview.md` | עדכון מצב המוצר, מספרי הסקילים, מפת הקבצים והזרימה; הסרת קישור חי לסקיל שנמחק. דוחות היסטוריים ו־`Docs/Archive/` נשארים ללא שינוי. |

## 5. נוסחי ההנחיות — החלפות מדויקות

הנתיבים בסעיפים 5.1–5.2 יחסיים ל־`gateway/skill-service/`. מספרי השורות הם עזר ניווט למצב שאחרי תוכנית 13 וייבדקו מחדש לפני המימוש. כל קובץ הנחיות קיים מתקצר בסך הכול, וכל החלפה בתוך סקיל אינה ארוכה מן המקור. החריג היחיד ברמת ההחלפה הוא נקודת הצעת התכנון ב־Workflow, שמתארכת בארבעה פריטי `\S+`; קובץ ה־Workflow כולו עדיין מתקצר. מחיקת סקיל שלם נרשמת בנפרד ואינה “מקזזת” הארכה בקובץ אחר.

### 5.1 הצעת התכנון וסדר המוכנות

| קובץ ועוגן | לפני | אחרי |
| --- | --- | --- |
| `workflow/WORKFLOW.md`, פסקת Default stages | ``Briefly offer planning before drafting unless already offered or decided for that document. Create or revise a plan only on explicit request or approval; otherwise proceed to Draft, including medical arguments, without a plan or substitute outline. Silence is not approval; approving plan creation does not approve its contents.`` | ארבע נקודות מדויקות:<br>``- Before drafting a new document or medical argument without a planning decision, offer planning and wait unless the user asked to write now or without a plan.``<br>``- Create or revise plans only on request or acceptance.``<br>``- If declined, draft without a substitute outline.``<br>``- Approving plan creation does not approve its content.`` |
| `workflow/WORKFLOW.md`, Writing readiness | ``briefly state what remains and pause writing.`` | ``state what remains, with any planning offer, and pause.`` |
| `skills/draft/SKILL.md`, Offer planning before writing | ``Always briefly recommend planning before drafting, unless it has already been offered or decided for this document. Create a plan only after an explicit planning request or acceptance of that offer. A writing request, silence or lack of approval never authorizes a plan.`` | שלוש נקודות מדויקות:<br>``- New document without a planning decision: offer planning and wait, unless the user asked to write now or without a plan.``<br>``- Give any readiness warning in the same message.``<br>``- Create a plan only on request or acceptance.`` |
| `skills/draft/SKILL.md`, אישור וסקירה | ``If planning is requested or accepted, load `editorlm-plan`, create the plan, and ask for review. Permission to create a plan is separate from approval of its contents; do not call it approved until the user approves it. If the user explicitly waives review of an authorized plan, continue requested writing without claiming approval.`` | ``If planning is requested or accepted, load `editorlm-plan`, create the plan, and ask for review. If the user explicitly waives review, continue requested writing.`` |
| `skills/draft/SKILL.md`, מסלול דחייה | ``If planning is not approved, declined, or the user asks`` | ``If planning is declined, or the user asks`` |
| `skills/plan/SKILL.md`, Handoff | ``If writing was already requested, continue to Draft after review or an explicit review waiver; if the user chooses to skip planning, continue writing without further plan work. Plan approval alone does not authorize drafting.`` | ``If writing was requested, include readiness gaps in the plan-review request, then continue to Draft after review or waiver. If the user skips planning, return to Draft. Plan approval alone does not authorize drafting.`` |
| `skills/medical-committee-argument/SKILL.md`, כלל התכנון | ``Apply Draft's optional-planning rule to the argument: briefly recommend planning, but create or revise a plan only when the user explicitly requests or approves planning. If planning is not approved, declined, or immediate writing is requested, write directly without a plan and without asking again. There is no mandatory medical-plan exception. For an authorized plan, use the request and located evidence, including relevant current medical artifacts when available; make the structure, committee, requested outcome and relevant period clear. Keep permission to create it separate from approval of its contents.`` | ``Apply Draft's planning rule. For an authorized plan, use the request and located evidence, including relevant current medical artifacts when available; make the structure, committee, requested outcome and relevant period clear.`` |

ה־diff המאושר צריך לשמר במפורש שהכלל חל על טיעון רפואי דרך Workflow, אך לא להעתיק את כלל התכנון לכל סקיל פלט אחר.

ספירת `\S+`, כולל סימני הרשימה, להחלפות בסעיף זה: Workflow planning ‏49→53; Workflow readiness ‏7→9; Draft planning ‏43→40; Draft authorization ‏54→25; Draft decline ‏10→8; Plan handoff ‏35→34; Medical Committee Argument planning ‏89→31. לפי הדמיית כל ההחלפות המפורטות בתוכנית, `WORKFLOW.md` כולו מתקצר מ־1,161 ל־1,140 מילים (21−), `draft/SKILL.md` מ־765 ל־729 (36−), ו־`plan/SKILL.md` מ־285 ל־279 (6−). אלה תנאי סף ל־diff בפועל, לא אומדן שמותר לחרוג ממנו כלפי מעלה.

כלל ההפרדה המפורש בין אישור יצירת תוכנית לאישור תוכנה נשאר ב־Workflow וב־Plan בלבד; Draft והסקיל הרפואי מפנים לכללים אלה ואינם חוזרים עליהם.

### 5.2 הסרת נושא הפרויקט

| קובץ ועוגן | לפני | אחרי |
| --- | --- | --- |
| `workflow/WORKFLOW.md`, שלב 3 | ``3. **Project Subject** — define and agree the compact direction for source processing.`` | מחיקת השורה; מספור השלבים הבאים מחדש ל־3–10. |
| `workflow/WORKFLOW.md`, Evidence Assessment | ``gaps for the subject/task before`` | ``gaps for the task before`` |
| `workflow/WORKFLOW.md`, Shared rules | ``Approval of the Project Subject sets direction; it does not authorize processing or writing.`` | מחיקת המשפט. |
| `skills/source-processing/SKILL.md`, Approval | ``A Project Subject says what the project is about. Before Source Processing`` | ``Before Source Processing`` |
| `skills/plan/SKILL.md`, קריאת הקשר | ``Read Project Subject and relevant corpus knowledge, and an existing the configured `Evidence gaps` path when relevant.`` | ``Read relevant corpus knowledge and the configured `Evidence gaps` path when relevant.`` |
| `skills/draft/SKILL.md`, מסמכי `work/` | ``(project subject, plan, the evidence-gap document`` | ``(plan, the evidence-gap document`` |
| `skills/evidence-assessment/SKILL.md:3`; מעטפת `resources/project-shell/skills/stubs/evidence-assessment/SKILL.md:3` | ``insufficient for the Project Subject and current task.`` | ``insufficient for the current task.`` |
| `skills/evidence-assessment/SKILL.md`, Purpose | ``relevant to the Project Subject and current task:`` | ``relevant to the current task:`` |
| `skills/evidence-assessment/SKILL.md`, missing originals | ``material to the Project Subject and current task.`` | ``material to the current task.`` |
| `skills/document-review/SKILL.md`, Review | ``against the Project Subject, existing plan and user requirements.`` | ``against the existing plan and user requirements.`` |
| `skills/medical-evidence-classification/SKILL.md`; `references/topic-summary.md`; `skills/medical-committee-argument/SKILL.md`; `shared-references/medical-regulation-matching.md` | ``Project Subject or request`` / ``Project Subject or current request`` | ``request or plan``. |
| `manifest.json`, `evidence.medical-gaps` | ``according to the Project Subject and current task.`` | ``according to the current task.`` |
| `manifest.json`, `medical.regulation-matching` | ``Required when the Project Subject or request includes`` | ``Required when the request or plan includes`` |
| `resources/project-shell/PROJECT_MAP.md`, הכותרת | ``## Project direction`` | ``## Project configuration`` |
| `resources/project-shell/PROJECT_MAP.md`, הקישור | ``- [Project Subject]({{PROJECT_SUBJECT_LINK}}) — compact directional context for source processing.`` | מחיקת השורה. |

במימוש יש להחיל את ההחלפה הרפואית על כל שלושת המופעים ב־`topic-summary.md` ולבדוק שאין וריאציה נוספת; הטבלה אינה מתירה החלפה עיוורת בתוך מסמך היסטורי.

### 5.3 `AGENTS.md` ו־`CLAUDE.md` בשורש

כל ההחלפות להלן מדויקות. המספרים הם ספירת `\S+` של הקטע לפני ואחרי.

| קובץ ועוגן | לפני | אחרי | מילים |
| --- | --- | --- | --- |
| שניהם, רצף ההתנהגות העליון | ``3. After sources are registered, Codex helps define a compact `work/PROJECT_SUBJECT.md`. As soon as the user supplies enough direction, Codex writes the file immediately and asks the user to review it; it does not ask separately whether to create it. Its prose body is one paragraph of 3–5 sentences and no more than 120 words. Requested changes are applied directly; once the user says it is ready, Codex continues to the next workflow action.`` | מחיקת הפריט ומספור מחדש. | מחיקה |
| שניהם, פתיחת פריט Source Processing העליון | ``Codex normally proposes subject-directed source processing and waits for explicit approval.`` | ``Codex normally proposes source processing and waits for explicit approval.`` | 11→10 |
| שניהם, פסקת “This order is guidance” | ``This order is guidance, not enforcement. A direct request for a later action is the user's choice to proceed without omitted recommended steps: Codex briefly notes the recommendation and continues in the same response without asking whether to follow it. A direct Draft request proceeds without creating a plan. Create a document-specific plan only when planning is requested. After creating or updating a user-facing document, it reports both the file name and containing folder. These choices do not waive source protection, truthful verification status, or separate permission for external actions.`` | ``Workflow order is recommended, not mandatory. Continue direct later-action requests in the same response after briefly noting omitted recommendations, except for one planning offer before a new Draft or medical argument. Create a document plan only when requested or accepted. After creating or updating a user-facing document, report its file name and folder. These choices do not waive source protection, truthful verification or separate permission for external actions.`` | 90→68 |
| שניהם, הבלוק המסומן | מן השורה ``<!-- editorlm-project-subject-start: v9 -->`` ועד השורה שלפני ``<!-- editorlm-agent-workflow:`` | מחיקת הטווח כולו; marker ה־agent-workflow נשאר. | מחיקה |
| שניהם, כלל user-choice | ``The workflow order is a recommendation, not a restriction. A direct request for a later action is the user's choice to proceed without omitted recommended steps. Briefly note the recommendation and continue in the same response; do not ask whether to follow it or proceed. Never create an omitted artifact automatically. Preserve source-file protection, truthfulness, and separate permission for web searches, downloads, non-EditorLM providers, package installation, or environment changes.`` | ``The workflow order is a recommendation, not a restriction. Continue direct later-action requests in the same response after briefly noting omissions, except for one planning offer before a new Draft or medical argument. Never create an omitted artifact automatically. Preserve source-file protection, truthfulness, and separate permission for web searches, downloads, non-EditorLM providers, package installation, or environment changes.`` | 69→57 |
| `AGENTS.md`, פסקת יצירת מסמך | ``When the user directly asks to create a document without an existing plan, mention planning once and create only the requested document in the same response; never create `work/<document-id>.PLAN.md` unless the user requests planning. An explicit request to process one existing source defines and approves only that local scope; note omitted Project Definition if needed, then proceed without another choice question and do not inspect unrelated sources.`` | ``For a new Draft without a plan or planning decision, offer planning with any source-readiness warning, then wait, unless asked to write now or without a plan. Create no plan without request or acceptance. A request to process one named source approves only that scope; continue without another choice question or unrelated-source inspection.`` | 67→53 |
| `CLAUDE.md`, פסקת יצירת מסמך | ``When the user directly requests writing, create only the requested document; do not create a plan or verification report unless requested. An explicit request to process one existing source defines and approves only that local scope; note omitted Project Definition if needed, then proceed without another choice question and do not inspect unrelated sources.`` | ``For a new Draft without a plan or planning decision, offer planning with any source-readiness warning, then wait, unless asked to write now or without a plan. Create no plan without request or acceptance. A request to process one named source approves only that scope; continue without another choice question or unrelated-source inspection.`` | 54→53 |
| `AGENTS.md`, פסקת נושא | `` `PROJECT_SUBJECT.md` is compact directional context, not a specification: its prose body is one paragraph of 3–5 sentences and no more than 120 words. Never expand `PROJECT_SUBJECT.md` during later workflow steps. Keep detailed requirements in original sources and place developed structure, assumptions, evidence needs, and decisions in `work/<document-id>.PLAN.md` or the relevant working artifact.`` | מחיקת הפסקה. | מחיקה |
| `CLAUDE.md`, פסקת נושא | `` `work/PROJECT_SUBJECT.md` is compact directional context, not a specification: its prose body is one paragraph of 3–5 sentences and no more than 120 words. Never expand it during later workflow steps. Keep detailed requirements in original sources and place developed structure, assumptions, evidence needs, and decisions in `work/<document-id>.PLAN.md` or the relevant working artifact.`` | מחיקת הפסקה. | מחיקה |
| `AGENTS.md`, פריט Project definition | ``2. **Project definition:** After sources are registered, activate `editorlm-project-subject` to define the subject that will guide processing. If the user asks to derive the subject from one or more documents, follow that skill's narrow approval and local-reading path; do not make the user paste the document into chat. Once the subject is clear enough, write its draft immediately, ask the user to review the file, and mark it agreed after approval; never add a separate ask-before-drafting step.`` | מחיקת הפריט ומספור מחדש. | מחיקה |
| `AGENTS.md`, פתיחת פריט Source processing | ``3. **Source processing:** Normally after the Project Subject is agreed, activate `editorlm-source-processing` and scope processing to that subject.`` | ``2. **Source processing:** Activate `editorlm-source-processing` for the approved sources.`` | 18→9 |
| `CLAUDE.md`, פריט Project definition | ``2. **Project definition:** After sources are registered, on `Start Project Definition`, use `skills/defaults/project-subject/SKILL.md` to help the user state what they want to write and how the sources should support it. Once the subject is clear enough, write the file immediately and ask the user to review it; never add a separate ask-before-writing step.`` | מחיקת הפריט ומספור מחדש. | מחיקה |
| `CLAUDE.md`, פתיחת פריט Source processing | ``3. **Source processing:** Normally after the user has reviewed the Project Subject, on `Assess Source Processing`, use `skills/defaults/source-processing/SKILL.md` and scope processing to that subject.`` | ``2. **Source processing:** On `Assess Source Processing`, use `skills/defaults/source-processing/SKILL.md` for the approved sources.`` | 24→13 |
| שניהם, Determining current project status | ``work/PROJECT_SUBJECT.md` for the subject, `` | מחיקת הקטע בלבד. | 4→0 |

החריג הוא רק עצירת התכנון המשולבת באזהרת מוכנות, לא הרשאה לעקוף את השער או להוסיף אישור למסלול שאינו Draft/טיעון רפואי.

### 5.4 diff, fixtures וספירת מילים

- לפני מימוש ההנחיות, ליצור diff שמכיל רק Workflow, גופי סקילים, references, מעטפות פעילות ו־`AGENTS.md`/`CLAUDE.md`; להציגו בנפרד משינויי קוד, manifest, fixtures ותיעוד.
- לצרף ספירת `\S+` לפני ואחרי לכל קובץ הנחיות פעיל. כל קובץ קיים שמשתנה חייב להתקצר בסך הכול; הסקיל והמעטפה שנמחקו מדווחים כקבצים שנמחקו.
- ספירת היעד ליתר הגופים וה־references: Source Processing ‏697→688; Evidence Assessment ‏345→336; מעטפת Evidence Assessment ‏51→48; Document Review ‏374→372; Medical Evidence Classification ‏1,003→1,002; `topic-summary.md` ‏571→568; Medical Committee Argument ‏376→317; `medical-regulation-matching.md` ‏311→309. אם ה־diff בפועל אינו משיג לפחות את הצמצום הזה, מקצרים את הנוסח ולא מפצים עליו במחיקת קובץ אחר.
- fixture חדש, למשל `test/fixtures/projectSubjectRemovalGuidance.json`, רשאי לשמור מחרוזות “לפני” הכוללות Project Subject מפני שהוא משחזר baseline ארכיוני. גם fixtures מוקדמים שנדרשים לשרשרת השחזורים רשאים לשמור נוסח ישן. חריגים אלה אינם הנחיות פעילות ויפורטו בדוח האימות.
- `optionalPlanningGuidance.json`, `hebrewWorkFilenamesGuidance.json` ו־`workflowShorteningGuidance.json` יעודכנו רק ככל שנדרש לשמירת שרשרת טרנספורמציות חד־משמעית; אין לשכתב את snapshot הארכיון שעליו הבדיקה מבוססת.

## 6. סדר המימוש

1. לקבע כבסיס את מצב העבודה המקומי של תוכנית 13 ולוודא שאין שינוי לא שייך בקבצים החופפים.
2. להכין ולהציג לאישור את ה־diff של ההנחיות ואת ספירת המילים לפי סעיף 5.4. אישור התוכנית לבדו אינו אישור לעריכת ההנחיות.
3. לאחר אישור ה־diff, להסיר את הסקיל והמעטפת ולעדכן את Workflow, הסקילים, references, `AGENTS.md` ו־`CLAUDE.md`.
4. להסיר את תפקיד המסמך, ה־placeholders והרשומה הישנה, ולשנות את שם פונקציית הרענון ואת כל קריאותיה. אין להוסיף מיגרציה או טיפול בפרויקטים קיימים.
5. לעדכן manifest, גרסאות ורצפות תאימות באמצעות מסלול פרסום הסקילים הקיים; לבנות את חבילות היכולת ולוודא שהצהרת הליבה תואמת בדיוק למעטפות שנותרו.
6. לעדכן tests, fixtures ותרחישי קבלה, ואז להריץ את הבדיקות הממוקדות, בדיקות שירות הסקילים ו־`npm test`.
7. לעדכן את ספר הפרויקט בשתי השפות, את מסמך שיפורי הסקילים הפעיל, את אינדקס התיעוד ואת מפת התיקונים. מסמכי ארכיון ודוחות היסטוריים אינם משתנים.
8. להכין דוח אימות משולב עם תוכנית 13. אריזת VSIX/Windows/macOS, בדיקה חיה בתשלום, פריסת שירות או פרסום מתקינים דורשים הוראה מפורשת נפרדת. אם אושר מועמד הפצה, מעלים את `package.json`/`package-lock.json`, בונים Windows ו־macOS מאותו VSIX ומריצים את שערי ההפצה הקיימים.

## 7. בדיקות

### 7.1 בדיקות קבלה

| תרחיש | תוצאה נדרשת |
| --- | --- |
| פרויקט חדש באנגלית ובעברית | אין קובץ נושא, תפקיד נתיב, שורת settings, placeholder, קישור, סקיל או מעטפה; מפת הפרויקט מציגה “Project configuration”. |
| קטלוג וחבילת ליבה | השם שהוסר אינו מוחזר מן השירות ואינו מוכרז בחבילת `editorlm.core`; הצהרת הליבה עוברת `validateCoreSkillDeclaration`. |
| Codex, Claude Code ו־Copilot | הנכסים המחוללים לכל host אינם כוללים מעטפה או גילוי של הסקיל שהוסר; מיומנויות משתמש ויכולות אחרות נשמרות. |
| “מה עכשיו?” בלי משימה מוגדרת | הסוכן מציג את אפשרויות `Choose the next action` הקיימות; הוא אינו מגדיר נושא פרויקט או מציע מסמך כיוון קבוע. |
| בקשה למסמך Draft חדש בלי תוכנית | הצעת תכנון אחת והמתנה; אם נדרשת אזהרת מוכנות, היא נכללת באותה הודעה ובאותה עצירה. אין כתיבה ואין קובץ תוכנית באותה תגובה. |
| הסכמה לתכנון | נוצרת תוכנית עם מטרה, קהל, מבנה, פורמט וצורכי ראיות; מתבקשת סקירה. כתיבה ממשיכה רק אחרי סקירה או ויתור מפורש, ובכפוף למוכנות המקורות. |
| דחיית תכנון | אם המקורות מוכנים, הכתיבה מתחילה בלי הצעה חוזרת. אם אינם מוכנים, אין אזהרה שנייה: אותה תשובה צריכה לאשר השלמה או כתיבה למרות הפער; אם הכריעה רק את התכנון, נשאלת רק ההכרעה החסרה. |
| “כתוב עכשיו” או “בלי תוכנית” | אין הצעת תכנון; הכתיבה מתחילה רק אם שער המוכנות מאפשר זאת או שהתקבל override מפורש. |
| תיקון מסמך קיים | אין הצעת תכנון; כללי תיקון הדרגתי ומוכנות מקורות נשמרים. |
| טיעון רפואי חדש | חלה אותה הצעה חד־פעמית כמו ב־Draft. |
| מיון רפואי, סיכום משולב, חבילת ראיות, Review או Finalize | אין הצעת תכנון חדשה מכוח תוכנית 14. |
| הערכה סטטוטורית בבקשה או בתוכנית ישימה | נטען `medical.regulation-matching`; תוכנית ישנה שסותרת בקשה נוכחית אינה מפעילה אותו. |
| הערכת פערי ראיות | מתבצעת ביחס למשימה הנוכחית בלי תלות בנושא פרויקט. |
| בקשת עיבוד מקור ישירה | המקור והמשימה שבבקשה מספיקים להגדרת ההיקף; אין בקשת Project Subject. |
| פער מקורות חדש לאחר קבלת תכנון | הפער נכלל בבקשת סקירת התוכנית; אין עצירה נפרדת אחריה, אין הצעת תכנון חוזרת ואין כתיבה לפני השלמה או override. |

אין בדיקות קבלה, fixtures או טענות תאימות לפרויקטים קיימים או למיגרציה.

### 7.2 בדיקות אוטומטיות, fixtures וסקריפטים

- בדיקות ישירות: `agentHostBaseline`, `copilotSharedAssets`, `modularProject`, `projectWorkflow`, `workDocumentPaths`, `serverSkillAssets`, `managedContentCompatibility`, `capabilityService`, `mcpGuidance` ובדיקות בניית capability packages. לעדכן ציפיות ספירה נגזרות ולא רק מערכים שמכילים את שם הסקיל.
- רשימות ליבה ו־golden assets: `test/projectFixture.ts`, `test/projectWorkflow.test.ts`, `test/agentHostBaseline.test.ts`, `test/copilotSharedAssets.test.ts`, `test/modularProject.test.ts`, `test/fixtures/agentHostBaseline.json`.
- fixtures של הנחיות: `hebrewWorkFilenamesGuidance.json`, `optionalPlanningGuidance.json`, `workflowShorteningGuidance.json` ו־fixture ההסרה החדש. `serverSkillAssets.test.ts` צריך לבנות את הגוף הצפוי באותו סדר שבו השינויים חלו.
- שירות הסקילים: ב־`test_capability_routes.py` וב־`test_schedule_app.py` להחליף את בקשת הסקיל שהוסר בסקיל ליבה קיים, להוסיף בדיקה שהשם הישן אינו זמין, ולעדכן את מספר הסקילים ב־`test_skill_references.py` ובכל בדיקת קטלוג נגזרת.
- מסלולים ונכסים: `workDocumentPaths.test.ts` בודק שאין subject בשתי שפות; `projectWorkflow.test.ts` בודק את שם פונקציית הרענון החדש ואת היעדר ה־placeholder והקישור. ברשימת סיווג הקבצים שלו מחליפים את `PROJECT_SUBJECT.md` השרירותי בשם רגיל כגון `PROJECT_NOTES.md`; נשארות רק בדיקות היעדר שליליות. אין להוסיף תרחיש legacy או migration.
- סקריפטים ידניים: `plan14_host_acceptance.cjs`, `prepare06BehaviorAcceptance.cjs`, `prepare06FreshMedicalAcceptance.cjs`, `prepare06PrivateMedicalAcceptance.cjs`, `prepareAutomaticParsingConversationAcceptance.cjs`, `run13SourceContractAcceptance.cjs`. להסיר יצירה, העתקה, hash או שימוש בקובץ נושא ולהעביר כל כיוון דרוש לבקשת התרחיש.
- בדוח, ב־fixture החדש ובכותרות אימות יש לכנות שינוי זה **Correction 14**, כדי לא לבלבל אותו עם `test/plan14_host_acceptance.cjs` ההיסטורי מתוכנית אחרת.
- בדיקות התנהגות חיות נפרדות מבדיקות סטטיות. אין להריץ מודל בתשלום, לפרוס שירות, להתקין חבילה או לפרסם בלי אישור מפורש.

### 7.3 שערי איתור שרידים

שער מוצר פעיל חייב להחזיר אפס תוצאות:

```powershell
rg -n -i 'project.?subject|PROJECT_SUBJECT|Project Definition|subject-directed|subject/task|נושא הפרויקט' src gateway resources AGENTS.md CLAUDE.md
```

שער הבדיקות נבדק בנפרד. מותרים רק fixture טרנספורמציה שמכיל נוסח baseline ב־`before` ו־assertion שלילי שבודק שהשם אינו מופיע. כל התאמה אחרת תחת `test/`, ובפרט יצירה, העתקה, hash או שימוש בקובץ נושא בתרחיש קבלה, היא כישלון.

ספר הפרויקט בשתי השפות והמסמך הפעיל `Docs/Archive/Future_Plans/Skills_Improvement_Requires_Review.md` אינם מכילים את המנגנון לאחר המימוש; תוכנית 14, artifacts של תוכנית 13, דוחות היסטוריים ו־`Docs/Archive/` נשארים כראיות היסטוריות.

יש לבדוק גם את ה־manifest, חבילת היכולת והנכסים שנמסרים בפועל לשלושת המארחים, ולא להסתפק בחיפוש טקסט בקוד המקור.

## 8. תנאי סיום והפצה

המימוש מוכן לבדיקה משולבת עם תוכנית 13 כאשר:

- אין נושא פרויקט בקוד הפעיל, בהנחיות, בנכסים, בקטלוג או בחבילת הליבה;
- הצעת התכנון החד־פעמית והסדר מול Writing readiness עובדים לפי סעיף 7.1;
- כל קובץ הנחיות פעיל קיים שמשתנה התקצר, וה־diff אושר;
- הבדיקות הממוקדות, בדיקות Python ו־`npm test` עברו;
- ספר הפרויקט בשתי השפות, אינדקס התיעוד ומסמך שיפורי הסקילים תואמים למצב החדש;
- דוח האימות מפריד בין בדיקות אוטומטיות, בדיקות host assets, בדיקות התנהגות חיות ובדיקות שלא בוצעו.

אין מכוח אישור התוכנית בלבד הרשאה לארוז, להתקין, לפרוס או לפרסם. אם פעולות אלה יאושרו, תוכניות 13 ו־14 ייכללו באותו מועמד Windows/macOS ובאותו VSIX; פריסת השירות קודמת לפרסום לקוח שדורש את גרסאות ההנחיות החדשות, והפרסום יתבצע רק לאחר שערי ההפצה והבדיקה החיה שאושרו.
