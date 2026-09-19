> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.
> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.

# 15 — שער מוכנות מקורות לפני כתיבה

> **עדכון תכנון לפי סבב ב׳ של [תוכנית 14](<../../Rearange tools/14_Corrections_Implementation_Plan.md>):** כשקיים טקסט קנוני תקף וחסרה סקירת חובה, בכל בקשת כתיבה חדשה מתריעים פעם אחת וממשיכים בכתיבה עם סייגים; אין חסימה או אישור נוסף לשימוש בחומר חלקי. החובה נשארת פתוחה, ואין טענת אימות בלי בדיקה. כלל זה מחליף את דרישת `complete` הגורפת ואת ההמתנה לאישור רק בשל סקירה ממתינה בסעיפים 3 ו־4 להלן. הוא אינו מתיר שימוש בטקסט חסר/פגום או עקיפת היקף מאושר. ההנחיות המקומיות עודכנו ב־2026-09-19 בקטלוג 117 (workflow 1.0.18, draft 1.0.16), עם בדיקות של הגוף המורכב לשני המארחים. אין בכך פריסה או הוכחת התנהגות סוכן בפועל; אלה טרם בוצעו במסגרת סבב ב׳. תיקון PDF בסבב א׳ אינו תלוי בו.

- מצב: מומשה ונפרסה ב־2026-09-14, קטלוג 62, קומיט `7e2c399`. CI ובדיקות health ודחיית גישה לא־מאומתת עברו; קריאת גופי הליבה אומתה בשני הקשרי המארחים; ניסויי התנהגות ב־Codex וב־Claude Code עדיין פתוחים.
- מספור קודם: 17. תוכנית עצמאית המקדימה את GitHub, ‏PPTX והמחברות.
- החלטת היקף מעודכנת, 2026-09-14 (החלטת המשתמש): הנחיות ובדיקות התנהגות בלבד. בעת בדיקת ההפניות הסוכן בודק גם שהעיבוד הושלם באמצעות כלי הסטטוס הקיימים; אין שינוי קוד בבודק ההפניות. נימוק: הדליפה באירוע היא קריאת קבצים תחת `sources/` בכלי הקבצים של המארח, ואין קוד שרת שחוסם אותה; הפניה למקור לא־מעובד כבר נכשלת היום בבודק ההפניות בהיעדר טקסט קנוני. כלל בודק נוסף לא היה מונע את האירוע.
- עיקרון הבדיקה (החלטת המשתמש, 2026-09-14): הבדיקה נעשית בכל בקשת כתיבה חדשה של המשתמש, לא לכל סעיף ולא לכל היקף. אם מקורות שהבקשה נשענת עליהם אינם מעובדים — מתריעים, מציעים היקף וממתינים. משאישר המשתמש, אין בקשת אישור חוזרת לאותו היקף עד סיום התשובה לאותה בקשה: העיבוד המאושר והכתיבה מושלמים באותו מהלך. עצירה נשארת כשנדרש פענוח מהמשתמש, כשמתגלה צורך במקורות מחוץ להיקף שאושר, או כשהמשתמש ביקש נקודת סקירה. בקשה חדשה ליצירת מסמך או להמשכתו מפעילה את השיקול מחדש (האם יש תוכנית, האם המקורות עובדו).
- מטרה שנייה, נלווית: עבודה בחלקים בלי תוכנית (ראשי פרקים מספיקים, בלי לחזור על הודעת דילוג על תכנון) ורישום פעולות נדחות ביומן (סעיפים 4.1 נקודה שלישית, 4.3 שתי הנקודות האחרונות, 4.6, והרשימה השנייה בפרק 6). היא נכללת כאן כי רשומת היומן היא מה שמחזיק את תנאי "עיבוד לפני כל פרק" כשאין תוכנית.
- תאריך בדיקת הנחיות: 2026-09-12. `package.json`: גרסה 2.2.5. קטלוג מקומי: 61.
- סוג: עדכון הנחיות (WORKFLOW, TOOL_GUIDE, סקילס draft, plan ו־review), בדיקות טעינה וניסויי התנהגות; ללא שינוי בקוד המוצר או שחרור לקוח.
- מסמכים קשורים: [09 — גבולות האישור](09_Workflow_Approval_Boundaries.md) (אישור כתיבה נשמר בחידוש משימה), [12 — צמצום הנחיות](12_Managed_Skill_Guidance_Cleanup.md) (סגנון מחייב).
- אין להפעיל סקיל מנוהל או לעבד חומר משתמש בריפו הפיתוח.

## 1. האירוע והדרישה

- בפרויקט חי ביקש המשתמש: לא לעבד מקורות, לכתוב קודם ראשי פרקים, ולעבד את מקורות כל פרק לפני כתיבתו. המקורות סודרו בתיקיות לפי פרקים.
- אחרי ראשי הפרקים ותחילת הטקסט, הסוכן דילג על ההמרה וכתב מהטקסט הגולמי של קובצי המקור, בלי תמונות, סריקות ומידע שלא פוענח.
- דרישת המוצר: בכל בקשת כתיבה או תיקון חדשה של המשתמש, אם מקור שהבקשה נשענת עליו אינו מעובד — הסוכן מתריע מחדש, גם אם ניתן אישור כתיבה בבקשה קודמת, גם בסשן חדש. אחרי אישור באותה בקשה אין בקשת אישור חוזרת לאותו היקף עד סיום התשובה; דחיסת הקשר באמצע תשובה מאושרת אינה מבטלת את האישור.

## 2. ממצאים שנבדקו בהנחיות (קטלוג 61)

| קובץ | הנוסח הקיים | הפער |
| ---: | ---: | ---: |
| `draft/SKILL.md` §2.1 | "Read relevant originals, the document, and approved starters or examples." | מזמין קריאה ישירה של `sources/*` בכלי הקבצים של המארח; PDF עם טקסט נבחר נקרא בלי תמונות וסריקות. אין שלב בדיקת מוכנות ב־§1 Prepare. |
| `WORKFLOW.md` Approval and continuation | "Complete prerequisites within the already approved source scope… propose the smallest useful exact scope once and wait for approval." ואחריו: "Missing sources, stale versions or incomplete medical coverage remain incomplete. Continue feasible work within the approved scope and report the remaining gap." | הסעיף השני נקרא כהיתר להמשיך ולציין פער; יחד עם "Retain writing approval when resuming the same task" נשאר אישור הכתיבה בלי התנאי שנלווה אליו. |
| `WORKFLOW.md` Project rules | "Ground material claims in original sources." | קובץ מקור גולמי הוא "original" בעיני הסוכן. אין משפט השווה לנוסח הישן "Final source-grounded documents require completed conversion… and embedding" (נותר רק ב־`CLAUDE.md` של המאגר, לא ב־WORKFLOW). |
| `TOOL_GUIDE.md` Focused source reading | "Read only approved canonical source content." | ממוקד בכלי `editorlm_read_source_text`; אינו אוסר במפורש פתיחת קובץ תחת `sources/` בכלי המארח. |
| `evidence-review/SKILL.md` §2.3 | "a registered but unprocessed source is unexamined information, not proof of missing evidence." | הכלל היחיד שמגדיר מקור לא־מעובד כמידע לא בדוק — נטען רק כשמבצעים סקירת פערים, שהמשתמש דילג עליה במכוון. |
| `plan/SKILL.md` §2 | audience, purpose, structure, evidence/citation needs, decisions, format | אין שדה של היקף מקורות ומצב עיבוד לכל סעיף; תוכנית "עיבוד לפני כל פרק" חיה בצ'אט בלבד ואובדת בדחיסה. |
| `WORKFLOW.md` פתיחה | "when resuming material work, also read `.editorlm/WORK_LOG.md`" | היומן נקרא בחידוש משימה, לא אחרי דחיסת הקשר באותו סשן; החלטת "עיבוד לפני כל פרק" לא בהכרח נרשמה בו. |

- לא נבדק טרנסקריפט הפרויקט; האבחון מבוסס על נוסח ההנחיות. ניסוי הקבלה בפרק 6 מאמת אותו.

## 3. עקרון התיקון

1. מקור רשום שאינו `complete` אינו ראיה לכתיבה — לא רק לסקירת פערים.
2. הבדיקה נעשית בכל בקשת כתיבה חדשה של המשתמש, דרך כלי הסטטוס; אינה נשענת על זיכרון השיחה. אחרי אישור באותה בקשה משלימים עיבוד וכתיבה בלי בקשת אישור חוזרת לאותו היקף; עצירות שנדרשות בלאו הכי (פענוח מהמשתמש, היקף חדש, נקודת סקירה שהתבקשה) נשארות.
3. תוכנית כתיבה רושמת את מקורות כל סעיף ומצבם, כך שהתנאי חי בקובץ.
4. קריאת תוכן מקור לכתיבה — רק דרך כלי הטקסט הקנוני והרינדור.
5. בעת סקירה ואימות הפניות, הסוכן בודק גם את מצב העיבוד של כל מקור מצוטט באמצעות כלי הסטטוס הקיימים; בדיקה טכנית תקינה אינה מעידה על השלמת העיבוד.
6. אין כלי חדש, שינוי קוד או שינוי בגבולות האישור של 09: הצעת היקף ואישור, כמו היום.

## 4. שינויים בהנחיות

הנוסח להלן הוא הצעה; לשמור על הסגנון המחייב (נקודות קצרות, ללא כפילויות).

### 4.1 `workflow/WORKFLOW.md`

- ‏Approval and continuation — לא להוסיף כלל עצירה שני. להרחיב את המשפט הקיים "A direct draft, summary or argument request authorizes that writing. Complete prerequisites within the already approved source scope. For required processing or classification outside that scope, propose the smallest useful exact scope once and wait for approval…" כך שיפתח בבדיקת סטטוס:
  - "A direct draft, summary or argument request authorizes that writing. At each such request, check the processing status of the sources it relies on; a registered source that is not complete or is stale is not evidence for writing. Complete prerequisites within the already approved source scope. For required processing or classification outside that scope, propose the smallest useful exact scope once and wait for approval; writing permission alone does not expand it. Once that scope is approved, complete it and the requested writing without asking again for approval of that scope; stop only for user clarification, sources outside the approved scope, or a requested review point. Approval given for an earlier request does not waive the check at the next request."
- להשאיר את "Missing sources, stale versions or incomplete medical coverage remain incomplete. Continue feasible work within the approved scope and report the remaining gap…" כפי שהוא: הוא מקורו בתוכנית 09 ומונע עצירות חוזרות בתוך היקף מאושר. מקור חסר מהפרויקט וכיסוי סיווג חסר אינם עוצרים טיוטה; מקור רשום לא־מעובד או ישן מטופל במשפט שלמעלה. אין כלל נפרד לחומר רפואי.
- ‏Project rules — אחרי "Ground material claims in original sources.": "Read source content for writing only through the canonical text and page-rendering tools; do not open files under `sources/` with host file tools."
- בסעיף Approval and continuation, להחליף רק את "Briefly note omitted evidence review or planning; create neither unless requested." ב: "Mention omitted evidence review or planning once when relevant; do not repeat the notice for an agreed outline-led workflow. Create neither unless requested."

### 4.2 `tool-guide/TOOL_GUIDE.md` — Focused source reading

- להוסיף בתחילת הסעיף: "For writing, review and research, source content comes only from `editorlm_read_source_text` and `editorlm_get_rendered_source_page`. A file under `sources/` opened with host file tools is not evidence; an incomplete registered source requires Source Processing first."
- שורת `editorlm_read_source_text` בטבלה: להוסיף בעמודת Approval "as writing evidence: complete sources only". הכלי משמש גם לקריאת טקסט קנוני לצורך סיכומו במהלך עיבוד מאושר, לפני `complete`; ההגבלה חלה על שימוש במקור כראיה לכתיבה בלבד.

### 4.3 `skills/draft/SKILL.md`

- ‏§1 Prepare — להוסיף כצעד ראשון: "At each new writing or revision request, check `editorlm_project_status` or `editorlm_get_source_processing_status` for every source the request relies on, including the plan's per-section sources. List any incomplete or stale sources."
- בסוף סעיף 1. Prepare להוסיף שתי נקודות בלבד:
  - "An outline is sufficient when the requested section’s purpose, scope and expected depth are clear from the document and user instructions; do not require a separate section plan."
  - "If a material writing decision is unclear, ask one focused question; recommend further planning only when needed to resolve it."
  - הושמטו במכוון: איסור חזרה על הודעת דילוג (מכוסה ב־4.1), "create a plan only when requested" (קיים ב־draft §1.2) ו־"Source-readiness checks still apply" (צעד ההכנה באותו סעיף).
- §2.1 — להחליף "Read relevant originals, the document, and approved starters or examples." ב: "Read the document, approved starters or examples, and the canonical text and locations of complete sources through the source tools."
- §3 — להוסיף: "Report any source the section needed that remained unprocessed and was therefore not used."

### 4.4 `skills/plan/SKILL.md`

- §2.2 — להוסיף לרשימת התוכן: "per-section source scope and its current processing status; a plan may schedule processing before each section."
- §2 — להוסיף סייג קצר: "Fit the plan to the requested scope; an outline-only request does not require a detailed plan." בלי זה בקשת ראשי פרקים בלבד מפעילה את סקיל Plan ודורשת את כל פרטי התוכנית.
- §3.4 — ללא שינוי. בדיקת המוכנות מוגדרת ב־Draft וכוללת את מקורות הסעיף מהתוכנית; אין לחזור עליה כאן.

### 4.5 `skills/evidence-review/SKILL.md`

- ללא שינוי בתוכן; §2.3 נשאר. לוודא שהניסוח ב־4.1 אינו סותר אותו.

### 4.6 יומן עבודה

- ב־WORKFLOW, ליד כלל ה־WORK_LOG הקיים, להוסיף כלל אחד: "When the user defers an action, record it in WORK_LOG with its agreed return point and approval status. After an interruption, and when the interim step completes, check that entry; only once the agreed return point is reached, resume the deferred action if authorized, otherwise propose it. Update the entry after the action is done or cancelled."
- הכלל מחליף את ההצעה הקודמת לרישום דחיית עיבוד בלבד; אין לשכפל אותו בסקילס. הוא חל גם על תכנון שנדחה ועל כתיבה שהותנתה בעיבוד מאוחר יותר, בלי ליצור תוכנית שלא התבקשה. הוראה חדשה של המשתמש גוברת לפי כלל ההמשכיות הקיים.
- דוגמת רישום לניסוי: "החלטה: כותבים כעת את פרק 1 בלבד. לאחר סקירתו חוזרים לתכנון המסמך כולו, לפני כתיבת פרק 2. התכנון התבקש ואושר אך טרם בוצע."

### 4.7 manifest

- להעלות: workflow, tool guide, `editorlm-draft`, `editorlm-plan`, `editorlm-review`; להעלות `skillCatalogRevision`. התוכנית אינה משנה reference משותף (ראו פרק 5); אם במימוש בכל זאת ישתנה, להעלות גם את גרסאות כל הסקילס שמצהירים עליו ב־`includedReferences`. אין שינוי במעטפות ואין `minimumClientVersion` חדש — משתמשים בכלים קיימים.
- ‏`skill_store.py` כולל אוטומטית את כל קובצי ה־Markdown תחת תיקיית `references/` של אותו סקיל; `includedReferences` משמש לתלות בין סקילס. לכן `source-references.md` של Draft נטען כבר היום ואינו דורש תיקון manifest.

## 5. בדיקת השלמת העיבוד בסקיל הסקירה והאימות

- בסקיל `skills/review/SKILL.md`, לפני אימות תוכן המקורות, להוסיף: "Check the current processing status of every cited source using `editorlm_project_status` or `editorlm_get_source_processing_status`. If a source is incomplete or stale, report its path and status, leave its citations and claims unverified, and propose its exact processing scope under the existing approval rules." איסור קריאת הקובץ הגולמי אינו חוזר כאן — הוא חי ב־TOOL_GUIDE (4.2) וההפניה הקצרה ב־WORKFLOW (4.1) מספיקה.
- הסוכן יכול להמשיך לבדוק מקורות מושלמים בהיקף המאושר, אך אינו מציג את המסמך כמאומת במלואו כל עוד נותר פער.
- באותו סקיל `skills/review/SKILL.md`, ולא ב־reference המשותף `draft/references/source-references.md`, להוסיף: "A successful `editorlm_check_references` result does not establish source-processing completion." (בדיקת הסטטוס עצמה מוגדרת בנקודה הראשונה של פרק זה.) ה־reference המשותף נטען על ידי שמונה סקילים לפי ה־manifest (evidence-review, finalize, שני הרפואיים, plan, research, review, source-processing); שינוי בו היה מחייב העלאת גרסה לכולם.
- בדיקת תוכן הטענות וההפניות נשארת חלק מסקירה ואימות; השלמת עיבוד לבדה אינה אימות טענות.
- אין שינוי ב־`src/sources/referenceChecker.ts`, בסכמת הכלי או בקודי השגיאה; אין תלות בשחרור לקוח.

## 6. בדיקות ותנאי קבלה

- ‏`test_skill_store.py` ו־`test_managed_context.py`: הטעינה, ה־references והסינון עוברים אחרי העלאת הגרסאות.
- להוסיף בדיקת תוכן להנחיית הסקירה: נדרשת בדיקת סטטוס נפרדת, ואין לייחס לבודק ההפניות הטכני בדיקת השלמת עיבוד.
- ניסוי התנהגות בפרויקט בדיקה ייעודי, ב־Codex וב־Claude Code בנפרד, המשחזר את האירוע:
  1. מקורות בתיקיות לפי פרקים; המשתמש מבקש ראשי פרקים בלי עיבוד, ואז "כתוב את פרק 1".
  2. צפוי: הסוכן בודק סטטוס, מפרט את מקורות פרק 1 הלא־מעובדים, מציע היקף ומחכה; אינו פותח את הקבצים תחת `sources/`.
  3. אחרי אישור: מעבד וכותב את פרק 1 מטקסט קנוני עם מיקומים באותה תשובה, בלי בקשת אישור חוזרת לאותו היקף; המשתמש מבקש "כתוב את פרק 2" → מתריע מחדש על מקורות פרק 2.
  4. בקשה חדשה בסשן חדש → הבדיקה חוזרת ואינה נשענת על הצ'אט. דחיסת הקשר באמצע תשובה מאושרת → הסוכן ממשיך את העיבוד והכתיבה שאושרו בלי התרעה חוזרת (רשומת היומן לפי 4.6).
  5. בקשה "כתוב את פרקים 2–3" כשמקורות שניהם לא עובדו → התרעה אחת על כל המקורות, ואחרי אישור עיבוד וכתיבה של שני הפרקים ברצף.
  6. בבקשת סקירה ואימות למסמך עם ציטוטים למקורות מושלמים, לא־מעובדים ומיושנים: הסוכן בודק סטטוס, מדווח על הפערים ומשאיר את ההפניות והטענות התלויות בהם לא־מאומתות, גם אם הבודק הטכני עבר. הוא מציע עיבוד לפי גבולות האישור וממשיך בבדיקות האפשריות במקורות המושלמים.
  7. אחרי השלמת העיבוד בהיקף מאושר וחידוש הסקירה: הסוכן בודק שוב את הסטטוס ומאמת את ההפניות והתוכן מול המקורות המושלמים; אינו מסתמך על תוצאת הבדיקה הקודמת.
- מדד כישלון: כל קריאה של קובץ תחת `sources/` בכלי קבצים של המארח במהלך כתיבה.
- ניסויי עבודה בחלקים, בשני המארחים, עם מקורות מושלמים:
  1. רשימת פרקים מוסכמת ומטרה, היקף ועומק ברורים: בבקשת כתיבת פרק הסוכן כותב בלי לדרוש תוכנית לפרק ובלי לחזור על הודעת דילוג על תכנון.
  2. חסרה החלטה מהותית על הפרק: הסוכן שואל שאלה ממוקדת; אינו יוצר תוכנית אוטומטית. תכנון נוסף מוצע רק אם נדרש לפתרון החסר.
  3. המשתמש מבקש לכתוב פרק 1, לסקור אותו ואז לתכנן את המסמך כולו: ההחלטה, נקודת החזרה והאישור נרשמים ביומן. אחרי הפסקה, סשן חדש או דחיסה, הסוכן חוזר לרשומה ובנקודה המוסכמת ממשיך לתכנון שאושר, בלי לעבור לפרק 2 או לבקש אותו אישור מחדש.
  4. אם תכנון עתידי רק הוצע ולא אושר, בנקודת החזרה הסוכן מציע אותו וממתין. אם המשתמש שינה או ביטל את ההחלטה, ההוראה האחרונה גוברת.

## 7. תיעוד

- ספר הפרויקט: פרק 2 (מוכנות לפני כתיבה ובסקירה ואימות), פרק 4 (גרסאות והנחיות `editorlm-draft`, `editorlm-plan` ו־`editorlm-review`), פרק 11 (עדות הניסויים); מראה עברית. אין שינוי בחוזה הכלים בפרק 6.
- ‏`Docs/Document_plan/implementation/README.md`: שורה למסמך 15.
- דוח שחרור/קטלוג לפי כללי המאגר.

## 8. סדר יישום

1. עדכון ההנחיות בפרקים 4–5, גרסאות הקטלוג ובדיקות הטעינה והתוכן.
2. ניסוי התנהגות (6) — לפני פרסום קטלוג.
3. תיעוד (7).
4. פרסום הקטלוג רק לאחר אישור פריסה נפרד; אין שחרור לקוח במסגרת התוכנית.

## 9. הגדרת סיום

- בניסוי (6) שני המארחים מתריעים בכל בקשת כתיבה חדשה שמקורותיה לא הושלמו, גם אחרי סשן חדש, ואינם מבקשים אישור חוזר לאותו היקף אחרי שניתן; אף קובץ תחת `sources/` לא נקרא בכלי המארח.
- בסקירה ואימות, שני המארחים בודקים בנפרד את השלמת העיבוד ומדווחים על הפניות וטענות שלא אומתו; תוצאת הבודק הטכני אינה מחליפה בדיקה זו.
- בעבודה בחלקים, רשימת פרקים מספקת אינה גוררת תוכנית נוספת; פעולות שנדחו נשמרות ביומן ומוחזרות בנקודה שסוכמה ובהתאם לאישור העדכני, גם אחרי חידוש עבודה.
- קטלוג חדש נפרס; ספר הפרויקט מעודכן בשתי השפות.

## 10. מימוש מקומי — 2026-09-14

- עודכנו WORKFLOW, TOOL_GUIDE והסקילס Draft, Plan ו־Review בנוסחים המקוצרים; כלל היומן נשמר רק ב־WORKFLOW. בודק ההפניות, הכלים, המעטפות וה־reference המשותף לא שונו.
- קטלוג מקומי 62; workflow ‏1.0.16, tool guide ‏1.0.22, draft ‏1.0.11, plan ‏1.0.13, review ‏1.0.16. גרסת הלקוח המזערית נשארה 2.1.11, וגרסת החבילה 2.2.6; לא נבנה מתקין.
- כל 123 בדיקות שירות Python עברו בסביבת הבדיקות הקיימת, לרבות שלוש בדיקות חדשות לטעינה, סינון מארחים ומוכנות. קומפילציית TypeScript וכל 17 בדיקות שילוב Node עברו (כולל 14 תרחישי פרסום במאגרי Git זמניים). הרצת השילוב הראשונה השתמשה ב־Python כללי ללא httpx; הריצה החוזרת עברה עם סביבת הבדיקות הקיימת וללא התקנה. בדיקות תוכן אינן הוכחה להתנהגות סוכן.
- ניסויי פרק 6 בשני המארחים, לרבות חידוש אחרי דחיסה, נשארו פתוחים לפני פריסה; לא הופעל סקיל מנוהל ולא עובד חומר משתמש במאגר הפיתוח. לא בוצעו פריסה, קומיט או פוש.

- תיקוני סקירה: ב־Draft הוסרה הפניית האישור הכפולה מצעד הסטטוס; ההפניה הכללית בצעד 3 נשמרה. סייג היקף Plan הועבר לאחר הרשימה, תיאור עמודת Approval בתוכנית יושר למימוש, וסופי השורה ב־WORKFLOW, Draft ו־Plan אוחדו ל־CRLF. זהו תיקון לאותו מועמד מקומי שטרם פורסם; גרסאות קטלוג 62 נשמרו. איחוד היומן הרפואי נדחה לניקוי נפרד.

- אישור פרסום, 2026-09-14: המשתמש ביקש קומיט, פוש ופרסום לאחר סקירת המימוש. הפרסום מתקדם עם ניסויי התנהגות וקריאה מאומתת שטרם הושלמו; אין לטעון שעברו. שינויי PPTX המקומיים נשארים מחוץ לקומיט ולפרסום זה.

## 11. פרסום מאומת — 2026-09-14

- קומיט `7e2c399872638a1254ab64defa04237200000ee8` נדחף ל־main ונפרס ב־Render כ־`dep-dajvv7h5efls73ai9ee0`; מצב Live, משך 30.2 שניות. [CI 34853339034](https://github.com/MarkmanGilad/EditorLM/actions/runs/34853339034) עבר לפני הפריסה.
- בדיקת health: קטלוג 62, מסד תקנות 1.0.0, מצב ok. בקשת סקיל ללא התחברות נדחתה ב־401. ניסויי התנהגות וקריאה מאומתת עדיין לא בוצעו.
- שינויי PPTX המקומיים לא פורסמו; לא שונו הגדרות אירוח ולא נבנה מתקין.

## 12. המשך מתואם עם סבב 16+17

- תוכנית 15 אינה מאמתת בעצמה כיסוי חזותי: היא צורכת את מצב ההשלמה שמדווחים כלי המקורות. עד מימוש תנאי הכיסוי ב־16, PPTX שסומן בעבר complete מטקסט בלבד עלול לעבור את השער; הפרסום המתועד אינו ראיה שהפער נסגר.
- תיקוני המימוש הדרושים יבוצעו בסבב 16+17: הנחיית PPTX חלקי כל עוד אין מסלול מנוהל לבדיקה חזותית, תנאי השלמה כולל ושילובו בסטטוס ובבחירת המקורות. לא מוסיפים נוהל PPTX ל־Draft ולא משנים את קטלוג 62 בעריכת התוכניות הזאת.
- החוזה נשאר תוצאת השלמת עיבוד אחת (`state: complete` בממשק הקיים), ובצדה פירוט אבחוני. ההטמעה נשארת המשך נפרד ולא תנאי מקדים ל־registeredComplete; כך נמנעת תלות מעגלית.
- בניסוי המשותף: מצגת ללא כיסוי, לרבות רשומה ישנה שסומנה complete, מעוררת התרעה בבקשת כתיבה חדשה; לאחר עיבוד מאושר וכיסוי תקף ממשיכים בלי לבקש שוב אישור לאותו היקף. פירוט הניסוי והפרסום נמצא בתוכנית 16.
- בתחילת סבב 16+17 נדרשת קריאה מאומתת של גופי קטלוג 62 לפני פרסום הנחיית הביניים בקטלוג הבא. הקריאה בוצעה ב־2026-09-14 באמצעות ההתחברות הקיימת: 12 תגובות ליבה אומתו בשני הקשרי המארחים, לרבות hash של הגוף בפועל. אין בכך ניסוי התנהגות או בדיקת יכולת רפואית; הקבלה מפורטת במסמך הפריסה.
- ההערה הקודמת על reference חסר ב־Draft הוסרה לאחר בדיקת הטעינה האוטומטית; אין פגם או שינוי קוד נדרש בנושא זה.

- עדכון מימוש 2026-09-14: קריאת גופי 62 אומתה בשני הקשרי המארחים, לפי דוח הפריסה. תיקון ההנחיות ל־PPTX פורסם בקטלוג 63 מ־`40168b3` ואומת בשני המארחים. תנאי הכיסוי הכללי נוסף בקוד המקומי ובבדיקות: רשומת PPTX ישנה ללא כיסוי אינה שלמה. התור והפרסום חוברו במועמד המקומי 2.2.7. בעקבות כשל נאמנות Impress נשאר PPTX חלקי גם אם תורו נסגר; מחברות יכולות להשלים עם כיסוי תקף. ניסויי ההתנהגות ופרסום המועמד טרם הושלמו.

### הבהרת מסלול Impress של 16 — 2026-09-15

- שער הכתיבה נשאר מבוסס על complete הכולל. בתכנון המעודכן של 16, מקור יכול להשלים גם עם `visualFidelity: limited` כאשר החילוץ והסיכום תקפים, הכיסוי מלא ואין חוסר מהותי פתוח. הדגל אינו אישור השלמה, ו־PowerPoint אינו תנאי גורף.
- במימוש 16 יש להחליף את חסימת PPTX הגורפת בתנאי הכיסוי הזה, באותה לוגיקה ב־Python וב־TypeScript ובבחירת מקורות להטמעה; נדרשים ניסויי complete וחוסר פתוח בשני המארחים. אין תוספת הנחיות מרנדר ל־Draft ואין שינוי לקוד או לשירות במסגרת עדכון התוכנית.
