# תיקונים הכרחיים ומומלצים בסקילס ובהנחיות — עד סגירת המימוש

עודכן: 20.09.2026. **מסמך מעקב זמני: יימחק בסיום המימוש (commit, פרסום שירות וגרסת לקוח).**

חמשת הפריטים בחלק א הם התיקונים מתוך [מסמך האישור המלא (בארכיון)](../Archive/Future_Plans/Skills_Corrections_For_Approval.md) שבלעדיהם הסוכן נכשל בפועל או פועל בניגוד לכלל שנקבע: ציטוטים שהבודק פוסל, סיכום מיותר או ביטול פטור בשוגג, הטמעה שנעצרת בכל פער פתוח, הטמעה ללא היקף נבחר, וסירוב לסיכום ליקויים שהתבקש. ארבעת הפריטים בחלק ב (ת02, ת08, ת10, ת11) אינם כשל, אבל בלעדיהם נוצרות עצירות מיותרות או עבודה כפולה. חמשת הפריטים הנותרים במסמך האישור (ת01, ת06, ת09, ת12, ת13) הם שיפורי ניסוח וניתוב בלבד ואינם מנוהלים כאן.

בבדיקת עץ העבודה ב־20.09.2026 כל תשעת הפריטים כבר מוחלים מקומית בנוסח המאושר, ללא commit. עמודת „מצב” מתעדת את שלב הסגירה הנותר לכל פריט. הסימון „סגור” יינתן רק לאחר commit, ולפריטי הלקוח לאחר גרסת לקוח.

## מקור הכלל שכל תיקון מיישר אליו

- [WORKFLOW — Approval and continuation, Valid portions of sources](../../gateway/skill-service/workflow/WORKFLOW.md): הטמעה מחייבת היקף נבחר; בחירה שנכללה בבקשה נשמרת ללא אישור נוסף; טקסט קנוני עדכני עם מיקום מקורי תקף זכאי להטמעה בהיקף מפורש לפני השלמת סקירה או סיכום; כיסוי רפואי לא שלם נשאר לא שלם והעבודה הנתמכת נמשכת; סיכום ליקויים מחייב בקשה או אישור מפורש.
- [Corpus Map — Summary policy](../../gateway/skill-service/skills/source-processing/references/corpus-map.md): במקור בעל פטור תקף מדווחים תיאור, גרסה והשלמה בלי נתיבי סיכום, הקשר, סוג ו־hashes.
- [referenceChecker.ts](../../src/sources/referenceChecker.ts): `validVersion` בודק את שני ה־hashes בלבד ומקבל שדות נוספים; מסלול `inspect` דורש `sourceId`, `versionId` בתבנית `v1`, `v2`… ו־`canonicalRevision` שלם, ואחרת מסמן `unverifiable`.

## א. תיקונים הכרחיים

<table dir="rtl" style="direction:rtl;text-align:right;width:100%;border-collapse:collapse;">
<thead style="background:#e7edf4;"><tr><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">מספר</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">התיקון</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">התקלה ללא התיקון</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">יעד</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">מצב</th></tr></thead>
<tbody>
<tr><td style="padding:8px;border:1px solid #d7dee8;">ח1 (ת07)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-1">דוגמאות הגרסה כוללות זהות וגרסה מלאה</a></td><td style="padding:8px;border:1px solid #d7dee8;">כל ציטוט במסמך מסומן <code dir="ltr">unverifiable</code> על ידי הבודק</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין לבדיקת הבודק, commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">ח2 (ת05)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-2">סיכום אינו תנאי לכל מקור בסקיל מפת המקורות</a></td><td style="padding:8px;border:1px solid #d7dee8;">סיכום מיותר של חוק שלם או ביטול פטור בשוגג</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">ח3 (ת03)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-3">האיסור הגורף על הטמעה בסקיל השלמת המקורות</a></td><td style="padding:8px;border:1px solid #d7dee8;">ההטמעה נעצרת בכל מקור עם פער פתוח</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">ח4 (ת04)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-4">תנאי ההיקף בהמשך הטמעה לאחר השלמת פערים</a></td><td style="padding:8px;border:1px solid #d7dee8;">הטמעה ללא היקף נבחר, או שאלה חוזרת על בחירה שניתנה</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">ח5 (ת14)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-5">חסם כתיבת סיכום הליקויים במפת פרויקט המשתמש</a></td><td style="padding:8px;border:1px solid #d7dee8;">סירוב לסיכום שהתבקש עד השלמת כל העיבוד, ההטמעה והכיסוי</td><td style="padding:8px;border:1px solid #d7dee8;">תבנית לקוח</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit, בניית VSIX וגרסת לקוח</td></tr>
</tbody>
</table>

<a id="fix-1"></a>

### ח1. דוגמאות הגרסה כוללות זהות וגרסה מלאה (ת07)

**קבצים:** [gateway/skill-service/skills/draft/references/source-references.md](../../gateway/skill-service/skills/draft/references/source-references.md) — הפסקה שמתחילה ב־`Keep one`; [gateway/skill-service/skills/medical-evidence-classification/SKILL.md](../../gateway/skill-service/skills/medical-evidence-classification/SKILL.md) — הפסקה שמתחילה ב־`Immediately after`. יש לאתר לפי הנוסח, לא לפי מספר שורה.

**נוסח מאושר (נספח ההפניות):**

```text
- Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` comment. Each decoded NFC source path maps to the exact `{sourceId, versionId, canonicalRevision, sourceSha256, canonicalTextSha256}` returned when read.
```

**נוסח מאושר (סמן ההתקדמות בסקיל הסיווג):**

```text
- Immediately after `Approved scope`, keep one marker per source in progress: `<!-- editorlm-medical-progress: {"source":"sources/example.pdf","version":{"sourceId":"<registered-source-id>","versionId":"v1","canonicalRevision":0,"sourceSha256":"<64hex>","canonicalTextSha256":"<64hex>"},"throughLine":245} -->`. Replace the entire `version` object with the exact version returned when read; `canonicalRevision` must be an integer, not a string, and each hash is 64 lowercase hexadecimal characters. The displayed IDs, revision and hashes are illustrative; never invent or retain them instead of the returned values.
```

**גבול:** תיקון דוגמאות לחוזה הקיים. `schemaVersion: 1`, שני ה־hashes, `throughLine` והבודק עצמו אינם משתנים; אין לשנות את הבודק כדי שיקבל דוגמה.

**סגירה:** להדגים במקור בדיקה מקומי, עם גרסה מוחזרת אמיתית, שהדוגמה הישנה נכשלת והחדשה מתקבלת בבדיקת מיקום; נקודת מוצא [test/referenceChecker.test.ts](../../test/referenceChecker.test.ts). זהות שגויה או מהדורה קנונית ישנה חייבות להמשיך להיכשל. `source-references.md` מצורף לתשעה סקילס, ולכן הפרסום מעדכן את כולם.

<a id="fix-2"></a>

### ח2. סיכום אינו תנאי לכל מקור בסקיל מפת המקורות (ת05)

**קובץ:** [gateway/skill-service/skills/corpus/SKILL.md](../../gateway/skill-service/skills/corpus/SKILL.md) — סעיף 2 בפרק Update one source.

**נוסח מאושר:**

```text
2. For a source requiring a summary, after review and the combined summary submit `generalSummaryPath`, its context and `complete: true`. For a source with a valid summary waiver, follow Summary policy in the map reference: report its description, current version and completion without summary paths, `context`, summary kind or hashes. Report completion only after the applicable source obligations are resolved.
```

**גבול:** שתי חלופות לפי מדיניות הסיכום הרשומה בנספח; אין פטור חדש ואין שינוי בתנאי הפטור.

**סגירה:** בדיקה ידנית של מקור המחויב בסיכום ושל חוק בעל פטור תקף: `complete: true` נשלח בשני המקרים רק אחרי מילוי החובות הרלוונטיות, ובמקור הפטור לא נוצר סיכום ולא נשלחת `user_decision: required`.

<a id="fix-3"></a>

### ח3. האיסור הגורף על הטמעה בסקיל השלמת המקורות (ת03)

**קובץ:** [gateway/skill-service/skills/resolve-unclear-sources/SKILL.md](../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md) — סעיף 5 בפרק Publish.

**נוסח מאושר:**

```text
5. Apply the workflow's Embedding scope rule to current valid canonical text with valid original locations. Unresolved gaps remain open; they do not by themselves block embedding within an explicitly selected scope.
```

**גבול:** התאמה לסעיפי Find 4 ו־Publish 7 באותו סקיל ול־Valid portions of sources; פער שלא נפתר נשאר פתוח, ואין אימות מכוח ההטמעה.

**סגירה:** מקור עם פער פתוח וטקסט קנוני תקף בהיקף נבחר עובר להטמעה; מקור שטקסטו חסר או לא עדכני אינו מוטמע.

<a id="fix-4"></a>

### ח4. תנאי ההיקף בהמשך הטמעה לאחר השלמת פערים (ת04)

**קובץ:** [gateway/skill-service/skills/resolve-unclear-sources/SKILL.md](../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md) — שתי הנקודות בפרק Hand off שמתחילות ב־`After receiving it` וב־`Do not ask`.

**נוסח מאושר:**

```text
- After receiving it, resume approved processing, summaries and corpus updates before replying. Resume embedding only within an already selected embedding scope.
- Do not ask again for an embedding selection already granted. If no scope has been selected, follow Embedding to propose a scope and obtain the user's selection before embedding.
```

**גבול:** המשך הטמעה רק בהיקף שנבחר; אין אישור אוטומטי לכל מקור שעובד ואין בקשת אישור כפולה. תואם גם להחלטה שמקור שאושר להטמעה מוטמע מחדש אוטומטית בכל שינוי.

**סגירה:** המשך אחרי תשובת משתמש עם היקף נבחר ובלעדיו: בראשון ההטמעה נמשכת בלי שאלה; בשני מוצע היקף ומתקבלת בחירה לפני הטמעה.

<a id="fix-5"></a>

### ח5. חסם כתיבת סיכום הליקויים במפת פרויקט המשתמש (ת14)

**קובץ:** [resources/project-shell/PROJECT_MAP.md](../../resources/project-shell/PROJECT_MAP.md) — שורת `work/IMPAIRMENT_SUMMARY.md`. קובץ מקור של המוצר המותקן בפרויקט המשתמש; אין לערוך עותקים מקומיים בפרויקטים קיימים.

**נוסח מאושר:**

```text
- `work/IMPAIRMENT_SUMMARY.md` — user-facing impairment summary, created or updated only when explicitly requested or approved. Apply the workflow's Approval and continuation and Valid portions of sources policies to the relied-on passages and any remaining processing, embedding or medical-coverage gaps.
```

**גבול:** הסרת התנאי הגורף בלבד. האישור הנפרד לסיכום נשמר; בדיקת המצב בסקיל הסיווג לפני סיכום סופי נשארת בדיקה, לא חסם; אין הכרזה על כיסוי מלא כשהוא חסר.

**סגירה:** בקשת סיכום מפורשת עם ראיות תקפות ופערים ממשיכה בהסתייגויות הנדרשות; אישור עיבוד או סיווג בלבד אינו יוצר סיכום. נכנס לתוקף רק עם בניית VSIX וגרסת לקוח חדשה.

## ב. תיקונים מומלצים — עצירות מיותרות או עבודה כפולה

<table dir="rtl" style="direction:rtl;text-align:right;width:100%;border-collapse:collapse;">
<thead style="background:#e7edf4;"><tr><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">מספר</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">התיקון</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">הבעיה ללא התיקון</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">יעד</th><th style="text-align:right;padding:8px;border:1px solid #d7dee8;">מצב</th></tr></thead>
<tbody>
<tr><td style="padding:8px;border:1px solid #d7dee8;">מ1 (ת02)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-b1">הפרדת הטמעה מהשלמת עיבוד בנספח החזותי</a></td><td style="padding:8px;border:1px solid #d7dee8;">המתנה להשלמת מקור לפני הטמעה למרות היקף נבחר</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">מ2 (ת08)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-b2">אישור חוזר לתיקון שכבר אושר בסקיל הסקירה</a></td><td style="padding:8px;border:1px solid #d7dee8;">בקשת אישור לתיקון שכבר הוזמן, עצירה מיותרת</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">מ3 (ת10)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-b3">דרישת עותק מסירה גורפת בשני הסקילס הרפואיים</a></td><td style="padding:8px;border:1px solid #d7dee8;">יצירת <code dir="ltr">.delivery.md</code> והמרה חוזרת ל־Markdown למסמך קיים</td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
<tr><td style="padding:8px;border:1px solid #d7dee8;">מ4 (ת11)</td><td style="padding:8px;border:1px solid #d7dee8;"><a href="#fix-b4">פתיחה מיידית לעומת בקשה שלא לפתוח את התוצר</a></td><td style="padding:8px;border:1px solid #d7dee8;">פתיחת צופה נוסף למרות <code dir="ltr">open_in: "none"</code></td><td style="padding:8px;border:1px solid #d7dee8;">הנחיות בשירות</td><td style="padding:8px;border:1px solid #d7dee8;">מוחל מקומית; ממתין ל־commit ופרסום</td></tr>
</tbody>
</table>

<a id="fix-b1"></a>

### מ1. הפרדת הטמעה מהשלמת עיבוד בנספח החזותי (ת02)

**קובץ:** [gateway/skill-service/skills/source-processing/references/visual-sources.md](../../gateway/skill-service/skills/source-processing/references/visual-sources.md) — הנקודה שמתחילה ב־`Resolve all material gaps`.

**נוסח מאושר:**

```text
- Resolve all material gaps before reporting completion. The aggregate source status is authoritative; follow the workflow's Embedding scope rule separately. Use visual, not page, items for slides or cells; OCR still requires its separate completion call.
```

**גבול:** ביטול תנאי הסיום השגוי להטמעה בלבד; חובת פתרון הפערים לפני הכרזת השלמה, חובות OCR וסקירת תמונות נשארות.

**סגירה:** מקור לא שלם עם טקסט תקף והיקף נבחר עובר להטמעה; מקור ללא היקף נבחר אינו נבחר אוטומטית.

<a id="fix-b2"></a>

### מ2. אישור חוזר לתיקון שכבר אושר בסקיל הסקירה (ת08)

**קובץ:** [gateway/skill-service/skills/review/SKILL.md](../../gateway/skill-service/skills/review/SKILL.md) — הנקודה בפרק Hand off שמתחילה ב־`If corrections are needed`.

**נוסח מאושר:**

```text
- If corrections are needed and not already requested or approved, ask approval for the first concrete correction or small group. Otherwise apply the approved scope under Correct without asking again.
```

**גבול:** לא מבקשים אישור שכבר ניתן; סקירה לבדה עדיין אינה אישור לשכתוב, וכל תיקון נבדק מחדש.

**סגירה:** בקשת סקירה בלבד, בקשת תיקון ממוקד ובקשה מפורשת לכל התיקונים: רק הראשונה מובילה לבקשת אישור.

<a id="fix-b3"></a>

### מ3. דרישת עותק מסירה גורפת בשני הסקילס הרפואיים (ת10)

**קבצים:** [gateway/skill-service/skills/medical-evidence-classification/SKILL.md](../../gateway/skill-service/skills/medical-evidence-classification/SKILL.md) — הנקודה שמתחילה ב־`For delivery`; [gateway/skill-service/skills/medical-committee-argument/SKILL.md](../../gateway/skill-service/skills/medical-committee-argument/SKILL.md) — סעיף 4 בפרק Update and deliver.

**נוסח מאושר (סקיל הסיווג):**

```text
- For delivery, follow Finalize. Use `work/IMPAIRMENT_SUMMARY.delivery.md` only for the managed Markdown creation route; an existing artifact or one produced directly with another available generator goes directly to format-specific validation and available visual review. Preserve working Markdown links to the visible evidence index. In standalone delivery formats, convert cross-file index links to plain document/impairment labels unless the target is also included in the deliverable; never turn them into unresolved internal references. Keep direct source citations, converted under the shared delivery contract.
```

**נוסח מאושר (סקיל הטיעון):**

```text
4. For delivery, load `editorlm-finalize` and its applicable references (`references/hebrew-docx.md` for Hebrew DOCX). Prepare a separate delivery copy only for the managed Markdown creation route; otherwise follow Finalize for direct validation and available visual review. In standalone delivery formats, convert cross-file evidence-index links to plain document/impairment labels unless their targets are included in the deliverable, while retaining converted direct citations. Create plans or verification reports only when requested.
```

**גבול:** סייג לדרישת עותק המסירה לפי שורה 117 במדריך הכלים וסעיף 23 בסקיל ההפקה; קישורי אינדקס, ציטוטים והגנת מסמך העבודה נשמרים.

**סגירה:** יצירה מנוהלת מ־Markdown, אימות DOCX קיים ויצירה ישירה בכלי אחר: רק המסלול הראשון מחייב עותק; כולם מחייבים בדיקות.

<a id="fix-b4"></a>

### מ4. פתיחה מיידית לעומת בקשה שלא לפתוח את התוצר (ת11)

**קובץ:** [gateway/skill-service/workflow/WORKFLOW.md](../../gateway/skill-service/workflow/WORKFLOW.md) — הנקודה בפרק Project rules שמתחילה ב־`After creating or updating a user-facing file`. עריכה זו מחייבת העלאת `projectWorkflow.version` ב־`manifest.json`.

**נוסח מאושר:**

```text
- After creating or updating a user-facing file under `work/`, follow the format-specific opening rule and the user's opening instruction. Otherwise immediately call `editorlm_open_project_file` with its workspace-relative path; Markdown opens in preview. Report its path and say it is open only if it was actually opened.
```

**גבול:** פתיחה מיידית נשארת ברירת המחדל; כיבוד הוראת הפתיחה של הפורמט ובקשת המשתמש; דיווח „פתוח” רק אם נפתח בפועל.

**סגירה:** Markdown רגיל נפתח; DOCX נפתח ב־Word בלבד; תוצר עם בקשה מפורשת שלא לפתוח אינו פותח חלונית חלופית.

## תנאי סגירה משותפים

- לפני commit: `git diff --ignore-cr-at-eol` קובץ־קובץ, ולוודא שה־diff מכיל רק את הנוסח המאושר; שינויי CRLF אינם תוכן.
- `manifest.json`: גרסת כל סקיל שנערך, `projectWorkflow.version` ו־`projectToolGuide.version` אם נערכו, ו־`skillCatalogRevision`, מועלים באותו commit.
- ח1 אינו נסגר בלי בדיקת הבודק; ח5 אינו נסגר בלי גרסת לקוח; מ4 מחייב העלאת גרסת `WORKFLOW.md`.
- בסיום: לתאר את המצב העדכני בספר הפרויקט (שתי המהדורות), למחוק מסמך זה ואת מסמך האישור המלא, ולעדכן את `Docs/Repository_Context.md` ואת `Docs/Future_Plans/README.md`.
