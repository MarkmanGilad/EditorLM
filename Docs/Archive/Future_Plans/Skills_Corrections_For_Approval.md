# תיקוני טעויות בסקילס ובהנחיות — בוצע ונבדק בגרסה 2.4.1

עודכן: 20.09.2026. **כל 14 הפריטים ת01–ת14 מומשו בנוסח שאושר ונבדקו לקראת גרסה 2.4.1. מסמך זה הועבר לארכיון כרישום האישור והביצוע.**

הפריטים הוצאו מ[מסמך השיפורים הדורשים בדיקה](../../Future_Plans/Skills_Improvement_Requires_Review.md). נכללים כאן תיקוני סתירות לכללים הקיימים, דוגמאות שאינן תואמות לחוזה הקוד והבהרה ממוקדת של כלל אישור קיים. הצעות קיצור, כפילויות והחלטות מדיניות נשארו במסמך הבדיקה. שתי פעולות המבנה שבוצעו קודם ב־XLSX וב־GitHub אינן חלק מ־14 התיקונים שאושרו כאן.

תיקון הוראה שגויה עשוי לשנות את התנהגות הסוכן בפועל כדי להתאימה לכלל שכבר נקבע; לכן אין כאן הבטחה לאפס השפעה. האישור שניתן חל על הנוסחים המדויקים שלהלן ועל הבדיקות הנלוות, ללא שינוי קוד, סכמות או מדיניות; עדכוני גרסאות השירות והלקוח הנדרשים למימוש ולהפצה מפורטים בתנאי הביצוע. קובצי המקור והבודק נקראו לצורך הכנת המסמך; תרחישי ההתנהגות שבסעיפים הם קריטריוני הבדיקה המקוריים; רישום הבדיקות שבוצעו בפועל מופיע להלן. אין להסיק ממנו שכל תרחיש נוסה בשיחת סוכן חיה.

## רישום המימוש — 20.09.2026

- כל 17 החלפות הטקסט ב־14 הפריטים הושוו לנוסחים המאושרים ונמצאו זהות. לא שונו קוד המוצר, חוזי הכלים או הסכמות.
- הקטלוג עודכן ל־147; WORKFLOW ל־1.0.22; TOOL_GUIDE ל־1.0.87. הועלו 13 גרסאות סקילס, כולל צרכני נספחים משותפים ושני שינויי המבנה שאושרו קודם.
- בדיקת ההפניות: 17 בדיקות עברו, כולל בדיקת רגרסיה חדשה לשני סוגי הסמנים מול מקור מקומי וגרסת הקריאה האמיתית. שני hashes בלבד וזהות שגויה נותרים unverifiable; גרסה או מהדורה קנונית לא נוכחיות נותרים stale.
- הבדיקה המלאה כללה 850 בדיקות: 845 עברו בסביבה המוגבלת, ארבע בדיקות Windows נכשלו בשל הגבלת הגישה ונבדקו מחדש בהצלחה מחוץ לה, ובדיקת חשבונאות חיה אופציונלית אחת דולגה. תוצאת השילוב: 849 עברו, אפס כשלים פתוחים. 145 בדיקות שירות עברו; בדיקה ממוקדת נוספת של טעינת הסקילס: 33 עברו.
- VSIX ומתקין Windows נבנו בגרסה 2.4.1. שני קובצי תבניות הלקוח הושוו לבתים שב־VSIX. חבילות הצפייה הקיימות אומתו ושולבו ללא שינוי. לא בוצעה התקנה על מחשב נקי או בדיקת macOS.
- ראיות מקומיות נמצאות ב־output/release-2.4.1-*.log. אלה קבצי עבודה שאינם מופצים במאגר.

## רשימת התיקונים שבוצעו

<table dir="rtl" style="direction:rtl;text-align:right;width:100%;border-collapse:collapse;">
<thead style="background:#e7edf4;"><tr><th dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">מספר</th><th dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">התיקון</th><th dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">יעד</th><th dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">מצב</th></tr></thead>
<tbody>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת01</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-01">נתיב תוכנית בסקיל הגדרת הנושא</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת02</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-02">הפרדת הטמעה מהשלמת עיבוד בנספח החזותי</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת03</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-03">האיסור הגורף על הטמעה בסקיל השלמת המקורות</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת04</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-04">תנאי ההיקף בהמשך הטמעה לאחר השלמת פערים</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת05</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-05">סיכום אינו תנאי לכל מקור בסקיל מפת המקורות</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת06</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-06">כותרת רשימת השדות בנספח מפת המקורות</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת07</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-07">שתי דוגמאות הגרסה אינן כוללות זהות וגרסה מלאה</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת08</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-08">אישור חוזר לתיקון שכבר אושר בסקיל הסקירה</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת09</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-09">הצגת מסלול Word המנוהל כאפשרות היחידה</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת10</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-10">דרישת עותק מסירה גורפת בשני הסקילס הרפואיים</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת11</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-11">פתיחה מיידית לעומת בקשה שלא לפתוח את התוצר</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת12</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-12">ניסוח מטעה לגבי רשימת עמודים שהמשתמש סיפק</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">הנחיות בשירות</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת13</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-13">תיאור מעטפת Resolve שבתבנית המוצר</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">תבנית לקוח — מחייבת גרסת לקוח ובניית VSIX; אינה נכנסת לתוקף בפרסום השירות בלבד</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

<tr><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">ת14</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;"><a href="#fix-14">חסם כתיבת סיכום הליקויים במפת פרויקט המשתמש</a></td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">תבנית לקוח — מחייבת גרסת לקוח ובניית VSIX; אינה נכנסת לתוקף בפרסום השירות בלבד</td><td dir="rtl" style="direction:rtl;text-align:right;padding:8px;border:1px solid #d7dee8;vertical-align:top;">בוצע ונבדק</td></tr>

</tbody>
</table>


## א. סקילס, references והנחיות משותפות בשירות

<a id="fix-01"></a>

### ת01. נתיב תוכנית בסקיל הגדרת הנושא

**הכלל הקיים והפער:** [WORKFLOW — Default stages](../../../gateway/skill-service/workflow/WORKFLOW.md) וסקיל Plan קובעים תוכנית לכל מסמך, ורק כשמתבקש תכנון. הנתיב הכללי שבסקיל הנושא אינו תואם לכך.

**קובץ:** [gateway/skill-service/skills/project-subject/SKILL.md](../../../gateway/skill-service/skills/project-subject/SKILL.md) — שורה 18 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
4. Keep details in sources and `work/PLAN.md`.
```

**נוסח מאושר:**

```text
4. Keep details in sources and, when a document plan exists, `work/<document-id>.PLAN.md`. Create a plan only when planning is requested.
```

**השפעה וגבול התיקון:** הפניה לתוכנית המסמך הקיימת; אין יצירת תוכנית ללא בקשת תכנון.

**בדיקה הנדרשת במימוש:** לבדוק בקשת הגדרת נושא ללא תוכנית ובקשה עם תוכנית קיימת: לא נוצר PLAN.md כללי ולא נוצרת תוכנית חדשה מכוח הגדרת הנושא.

<a id="fix-02"></a>

### ת02. הפרדת הטמעה מהשלמת עיבוד בנספח החזותי

**הכלל הקיים והפער:** [WORKFLOW — Valid portions of sources](../../../gateway/skill-service/workflow/WORKFLOW.md) מתיר הטמעה בהיקף שנבחר של טקסט קנוני תקף לפני השלמת סקירות וסיכומים. גם הנספח עצמו מפריד ביניהן בפרק Finish.

**קובץ:** [gateway/skill-service/skills/source-processing/references/visual-sources.md](../../../gateway/skill-service/skills/source-processing/references/visual-sources.md) — שורה 83 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- Resolve all material gaps before reporting completion. The aggregate source status is authoritative; embedding follows processing completion. Use visual, not page, items for slides or cells; OCR still requires its separate completion call.
```

**נוסח מאושר:**

```text
- Resolve all material gaps before reporting completion. The aggregate source status is authoritative; follow the workflow's Embedding scope rule separately. Use visual, not page, items for slides or cells; OCR still requires its separate completion call.
```

**השפעה וגבול התיקון:** ביטול תנאי הסיום השגוי להטמעה; חובת פתרון הפערים לפני הכרזה על השלמת המקור נשמרת.

**בדיקה הנדרשת במימוש:** מקור לא שלם עם טקסט תקף והיקף נבחר יכול לעבור להטמעה; מקור ללא היקף נבחר אינו נבחר אוטומטית. חובות OCR וסקירת תמונות נשארות פתוחות.

<a id="fix-03"></a>

### ת03. האיסור הגורף על הטמעה בסקיל השלמת המקורות

**הכלל הקיים והפער:** [WORKFLOW — Valid portions of sources](../../../gateway/skill-service/workflow/WORKFLOW.md) וסעיפי Find 4 ו־Publish 7 באותו סקיל מתירים הטמעה של טקסט תקף בהיקף נבחר גם כשנותרו פערים.

**קובץ:** [gateway/skill-service/skills/resolve-unclear-sources/SKILL.md](../../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md) — שורה 41 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
5. Do not embed until required text resolves.
```

**נוסח מאושר:**

```text
5. Apply the workflow's Embedding scope rule to current valid canonical text with valid original locations. Unresolved gaps remain open; they do not by themselves block embedding within an explicitly selected scope.
```

**השפעה וגבול התיקון:** התאמת Publish 5 לכלל שכבר מופיע בסקיל, בלי להכריז על פתרון פער או על אימות מכוח ההטמעה.

**בדיקה הנדרשת במימוש:** לבדוק מקור עם פער פתוח וטקסט קנוני תקף, ומקור שטקסטו חסר או לא עדכני; אין להסיק כשירות של טקסט לא תקף.

<a id="fix-04"></a>

### ת04. תנאי ההיקף בהמשך הטמעה לאחר השלמת פערים

**הכלל הקיים והפער:** [WORKFLOW — Approval and continuation ו־Default stages](../../../gateway/skill-service/workflow/WORKFLOW.md) מבחין בין הסכמה לשימוש בשירות לבין בחירת מקורות להטמעה; אין צורך לחזור על בחירה שכבר אושרה.

**קובץ:** [gateway/skill-service/skills/resolve-unclear-sources/SKILL.md](../../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md) — שורה 48 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- After receiving it, resume approved processing, summaries, corpus updates and embedding before replying.
```

**נוסח מאושר:**

```text
- After receiving it, resume approved processing, summaries and corpus updates before replying. Resume embedding only within an already selected embedding scope.
```

**קובץ:** [gateway/skill-service/skills/resolve-unclear-sources/SKILL.md](../../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md) — שורה 49 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- Do not ask separately whether to embed.
```

**נוסח מאושר:**

```text
- Do not ask again for an embedding selection already granted. If no scope has been selected, follow Embedding to propose a scope and obtain the user's selection before embedding.
```

**השפעה וגבול התיקון:** המשך הטמעה רק בהיקף שנבחר; אין אישור אוטומטי לכל מקור שעובד ואין בקשת אישור כפולה.

**בדיקה הנדרשת במימוש:** לבדוק המשך לאחר תשובת משתמש עם היקף הטמעה נבחר ובלעדיו; להבחין בין ביצוע חד־פעמי לתחזוקה לפי כלל ההטמעה הקיים.

<a id="fix-05"></a>

### ת05. סיכום אינו תנאי לכל מקור בסקיל מפת המקורות

**הכלל הקיים והפער:** [Corpus Map reference — Summary policy](../../../gateway/skill-service/skills/source-processing/references/corpus-map.md) קובע שבפטור תקף משמיטים שדות סיכום והקשר; יתר דרישות המוכנות נשארות בתוקף.

**קובץ:** [gateway/skill-service/skills/corpus/SKILL.md](../../../gateway/skill-service/skills/corpus/SKILL.md) — שורה 20 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
2. After review and the combined summary, submit `generalSummaryPath`, its context and `complete: true`.
```

**נוסח מאושר:**

```text
2. For a source requiring a summary, after review and the combined summary submit `generalSummaryPath`, its context and `complete: true`. For a source with a valid summary waiver, follow Summary policy in the map reference: report its description, current version and completion without summary paths, `context`, summary kind or hashes. Report completion only after the applicable source obligations are resolved.
```

**השפעה וגבול התיקון:** שתי חלופות לפי מדיניות הסיכום הרשומה, בלי להעניק פטור חדש או לשנות את תנאיו.

**בדיקה הנדרשת במימוש:** לבדוק מקור המחויב בסיכום ומקור בעל פטור תקף; complete: true יישלח רק לאחר מילוי חובות המקור הרלוונטיות.

<a id="fix-06"></a>

### ת06. כותרת רשימת השדות בנספח מפת המקורות

**הכלל הקיים והפער:** [חוזה editorlm_update_source_record](../../../src/mcp/server.ts) כולל גם acquisition ו־identityResolution; האחרון מתועד בהמשך הנספח עצמו. הכותרת הנוכחית מציגה רשימה חלקית כרשימה ממצה.

**קובץ:** [gateway/skill-service/skills/source-processing/references/corpus-map.md](../../../gateway/skill-service/skills/source-processing/references/corpus-map.md) — שורה 31 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
3. Allowed fields: `description`, `generalSummaryPath`, `context`, `complete`, `summaryComplete`, `summaryRequirement`; report a later `contextSummary` or an explicit `approval` separately.
```

**נוסח מאושר:**

```text
3. Summary and navigation fields: `description`, `generalSummaryPath`, `context`, `complete`, `summaryComplete`, `summaryRequirement`; report a later `contextSummary` or an explicit `approval` separately.
```

**השפעה וגבול התיקון:** שינוי הכותרת בלבד. שמות השדות, הסכמה וההרשאות אינם משתנים.

**בדיקה הנדרשת במימוש:** להשוות את הסכמה הקיימת ולוודא שב־diff השתנו רק מילות הכותרת, ללא שדות נוספים.

<a id="fix-07"></a>

### ת07. שתי דוגמאות הגרסה אינן כוללות זהות וגרסה מלאה

**הכלל הקיים והפער:** [referenceChecker.ts](../../../src/sources/referenceChecker.ts), במסלול inspect שאליו מגיעים שני סוגי הסמנים, דורש sourceId, versionId ו־canonicalRevision לצד ה־hashes. ציטוט קנוני המשתמש בגרסה בעלת שני hashes בלבד מסומן unverifiable. גם פתיחת נספח ההפניות כבר דורשת את הגרסה המלאה. זהו תיקון דוגמאות לחוזה הקיים, לא שינוי סכימה או קוד.

**קובץ:** [gateway/skill-service/skills/draft/references/source-references.md](../../../gateway/skill-service/skills/draft/references/source-references.md) — שורה 9 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` comment. Each decoded NFC source path maps to the exact `{sourceSha256, canonicalTextSha256}` returned when read.
```

**נוסח מאושר:**

```text
- Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` comment. Each decoded NFC source path maps to the exact `{sourceId, versionId, canonicalRevision, sourceSha256, canonicalTextSha256}` returned when read.
```

**קובץ:** [gateway/skill-service/skills/medical-evidence-classification/SKILL.md](../../../gateway/skill-service/skills/medical-evidence-classification/SKILL.md) — שורה 57 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- Immediately after `Approved scope`, keep one marker per source in progress: `<!-- editorlm-medical-progress: {"source":"sources/example.pdf","version":{"sourceSha256":"<64hex>","canonicalTextSha256":"<64hex>"},"throughLine":245} -->`. Replace placeholders with the read version; each hash is 64 lowercase hexadecimal characters.
```

**נוסח מאושר:**

```text
- Immediately after `Approved scope`, keep one marker per source in progress: `<!-- editorlm-medical-progress: {"source":"sources/example.pdf","version":{"sourceId":"<registered-source-id>","versionId":"v1","canonicalRevision":0,"sourceSha256":"<64hex>","canonicalTextSha256":"<64hex>"},"throughLine":245} -->`. Replace the entire `version` object with the exact version returned when read; `canonicalRevision` must be an integer, not a string, and each hash is 64 lowercase hexadecimal characters. The displayed IDs, revision and hashes are illustrative; never invent or retain them instead of the returned values.
```

**השפעה וגבול התיקון:** הסוכן יתעד את הגרסה המלאה שהתקבלה בקריאה. schemaVersion: 1, שני ה־hashes, throughLine וכללי הכיסוי נשמרים. תוצאת בדיקת המיקום עשויה להשתנות; היא עדיין אינה אימות תמיכה בטענה.

**בדיקה הנדרשת במימוש:** לפני יישום הנוסח בסקילס, להדגים באמצעות מקור בדיקה מקומי וגרסה מוחזרת אמיתית שהדוגמאות הישנות נכשלות והחדשות מתקבלות בבדיקת מיקום. זהות שגויה וגרסה/מהדורה קנונית ישנות חייבות להמשיך להיכשל. נקודת מוצא: [בדיקות הבודק](../../../test/referenceChecker.test.ts). במימוש ת07 נוספה והורצה בדיקת רגרסיה לשני הסמנים; אין להעתיק את מצייני המקום כדוגמת נתונים תקפה.

<a id="fix-08"></a>

### ת08. אישור חוזר לתיקון שכבר אושר בסקיל הסקירה

**הכלל הקיים והפער:** פרק Correct באותו סקיל מאפשר את התיקונים שכבר התבקשו ואת חריג העבודה ברצף. [WORKFLOW — Approval and continuation](../../../gateway/skill-service/workflow/WORKFLOW.md) מורה לשמר אישור כשממשיכים אותה משימה.

**קובץ:** [gateway/skill-service/skills/review/SKILL.md](../../../gateway/skill-service/skills/review/SKILL.md) — שורה 40 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- If corrections are needed, ask approval for the first concrete correction or small group.
```

**נוסח מאושר:**

```text
- If corrections are needed and not already requested or approved, ask approval for the first concrete correction or small group. Otherwise apply the approved scope under Correct without asking again.
```

**השפעה וגבול התיקון:** לא מבקשים אישור שכבר ניתן; סקירה לבדה עדיין אינה אישור לשכתוב.

**בדיקה הנדרשת במימוש:** לבדוק בקשת סקירה בלבד, בקשת תיקון ממוקד ובקשה מפורשת לכל התיקונים. לשמור בדיקה מחדש של כל תיקון.

<a id="fix-09"></a>

### ת09. הצגת מסלול Word המנוהל כאפשרות היחידה

**הכלל הקיים והפער:** [TOOL_GUIDE — Deliverables](../../../gateway/skill-service/tool-guide/TOOL_GUIDE.md) ו־[Finalize — Build](../../../gateway/skill-service/skills/finalize/SKILL.md) כבר מתירים מחולל מקומי מתאים וזמין, בכפוף לכללי המסירה והבדיקות. המשפט הקצר בפרק Delivery אינו משקף זאת.

**קובץ:** [gateway/skill-service/tool-guide/TOOL_GUIDE.md](../../../gateway/skill-service/tool-guide/TOOL_GUIDE.md) — שורה 72 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- Use its managed Word route for DOCX.
```

**נוסח מאושר:**

```text
- For DOCX, follow Finalize and the Deliverables rules below: use the managed Word route or another suitable available local generator, then perform the required format-specific validation and available visual review.
```

**השפעה וגבול התיקון:** תיקון ההפניה למסלול DOCX בלבד; אין הכרעה בסתירה הנפרדת בעניין כלי המרת מקורות מקומיים.

**בדיקה הנדרשת במימוש:** לוודא שמסמך שנוצר בכלי אחר מגיע לאימות לפי הפורמט, ושדרישות תבנית, RTL, ציטוטים, הגנת מקור ואישור פעולות חיצוניות נשמרות.

<a id="fix-10"></a>

### ת10. דרישת עותק מסירה גורפת בשני הסקילס הרפואיים

**הכלל הקיים והפער:** [Working references and delivery — Finalize](../../../gateway/skill-service/skills/draft/references/source-references.md), [Finalize](../../../gateway/skill-service/skills/finalize/SKILL.md) ו־[TOOL_GUIDE — Deliverables](../../../gateway/skill-service/tool-guide/TOOL_GUIDE.md) דורשים .delivery.md רק במסלול היצירה המנוהל מ־Markdown.

**קובץ:** [gateway/skill-service/skills/medical-evidence-classification/SKILL.md](../../../gateway/skill-service/skills/medical-evidence-classification/SKILL.md) — שורה 85 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- For delivery, use `work/IMPAIRMENT_SUMMARY.delivery.md` and Finalize. Preserve working Markdown links to the visible evidence index. In standalone delivery formats, convert cross-file index links to plain document/impairment labels unless the target is also included in the deliverable; never turn them into unresolved internal references. Keep direct source citations, converted under the shared delivery contract.
```

**נוסח מאושר:**

```text
- For delivery, follow Finalize. Use `work/IMPAIRMENT_SUMMARY.delivery.md` only for the managed Markdown creation route; an existing artifact or one produced directly with another available generator goes directly to format-specific validation and available visual review. Preserve working Markdown links to the visible evidence index. In standalone delivery formats, convert cross-file index links to plain document/impairment labels unless the target is also included in the deliverable; never turn them into unresolved internal references. Keep direct source citations, converted under the shared delivery contract.
```

**קובץ:** [gateway/skill-service/skills/medical-committee-argument/SKILL.md](../../../gateway/skill-service/skills/medical-committee-argument/SKILL.md) — שורה 45 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
4. For delivery, load `editorlm-finalize` and its applicable references (`references/hebrew-docx.md` for Hebrew DOCX). Prepare the separate delivery copy; convert cross-file evidence-index links to plain document/impairment labels unless their targets are included in the deliverable, while retaining converted direct citations. Create plans or verification reports only when requested.
```

**נוסח מאושר:**

```text
4. For delivery, load `editorlm-finalize` and its applicable references (`references/hebrew-docx.md` for Hebrew DOCX). Prepare a separate delivery copy only for the managed Markdown creation route; otherwise follow Finalize for direct validation and available visual review. In standalone delivery formats, convert cross-file evidence-index links to plain document/impairment labels unless their targets are included in the deliverable, while retaining converted direct citations. Create plans or verification reports only when requested.
```

**השפעה וגבול התיקון:** סייג מדויק לדרישת עותק המסירה; קישורי אינדקס, ציטוטים והגנת מסמך העבודה נשמרים.

**בדיקה הנדרשת במימוש:** לבדוק יצירה מנוהלת מ־Markdown, אימות DOCX קיים ויצירה ישירה בכלי אחר. רק המסלול הראשון מחייב את העותק; כל המסלולים מחייבים בדיקות ותצוגת הפניות מתאימה.

<a id="fix-11"></a>

### ת11. פתיחה מיידית לעומת בקשה שלא לפתוח את התוצר

**הכלל הקיים והפער:** [Finalize — Build ו־Hand off](../../../gateway/skill-service/skills/finalize/SKILL.md) מחייב לכבד open_in, כולל none כשהמשתמש מבקש לא לפתוח, ואוסר לפתוח צופה נוסף אוטומטית ל־DOCX. כלל Project rules הגורף אינו מסויג לכך.

**קובץ:** [gateway/skill-service/workflow/WORKFLOW.md](../../../gateway/skill-service/workflow/WORKFLOW.md) — שורה 107 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- After creating or updating a user-facing file under `work/`, immediately call `editorlm_open_project_file` with its workspace-relative path. Markdown opens in preview. Tell the user the file is open and report its path.
```

**נוסח מאושר:**

```text
- After creating or updating a user-facing file under `work/`, follow the format-specific opening rule and the user's opening instruction. Otherwise immediately call `editorlm_open_project_file` with its workspace-relative path; Markdown opens in preview. Report its path and say it is open only if it was actually opened.
```

**השפעה וגבול התיקון:** שמירת פתיחה רגילה בנתיב המתאים, עם כיבוד הוראת הפתיחה ובקשת המשתמש; דיווח שקובץ פתוח רק אם אכן נפתח.

**בדיקה הנדרשת במימוש:** לבדוק Markdown רגיל, DOCX שנפתח ב־Word ותוצר עם בקשה מפורשת שלא לפתוח. במקרה האחרון לא תיפתח חלונית חלופית.

<a id="fix-12"></a>

### ת12. ניסוח מטעה לגבי רשימת עמודים שהמשתמש סיפק

**הכלל הקיים והפער:** [Evidence Packet — Select pages](../../../gateway/skill-service/skills/evidence-packet/SKILL.md) מבחין בין רשימה מלאה ומדויקת של המשתמש לבין רשימה שהסוכן בוחר. בהקשר זה do not ask for a complete user list עמום: הוא עלול להיקרא כאיסור לבקש רשימה, במקום איסור אישור חוזר. זו הבהרת הכלל הקיים, לא טענה שהנוסח הנוכחי מחייב תמיד התנהגות הפוכה.

**קובץ:** [gateway/skill-service/skills/medical-committee-argument/SKILL.md](../../../gateway/skill-service/skills/medical-committee-argument/SKILL.md) — שורה 44 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
3. Ask approval for an agent-chosen annex/page list; do not ask for a complete user list.
```

**נוסח מאושר:**

```text
3. Ask approval for an agent-chosen annex/page list. Do not ask again for approval of a complete exact page list already supplied by the user; follow Evidence Packet for source and page checks.
```

**השפעה וגבול התיקון:** ניסוח מפורש של גבול האישור שכבר קיים; אין ויתור על בדיקת מקור, גרסה ועמודים.

**בדיקה הנדרשת במימוש:** לבדוק רשימה מלאה ומדויקת שסופקה, רשימה חלקית ורשימה שהסוכן הציע. רק הרשימה המלאה שסופקה פטורה מאישור חוזר.

## ב. תבניות מוצר המותקנות בפרויקט המשתמש

אלה קובצי מקור של המוצר, לא מסמכי סביבת הפיתוח. אישורם אינו אישור לערוך מעטפות מקומיות בפרויקט משתמש. מימוש והפצה שלהם מחייבים בדיקת נכסי הפרויקט ועדכון גרסת לקוח; פרסום שירות בלבד אינו מעדכן אותם.

<a id="fix-13"></a>

### ת13. תיאור מעטפת Resolve שבתבנית המוצר

**הכלל הקיים והפער:** גוף [Resolve](../../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md) ו־[WORKFLOW](../../../gateway/skill-service/workflow/WORKFLOW.md) אינם מתנים כל הטמעה בפתרון הפערים. תיאור מעטפת ההפצה עדיין מציג תנאי זה.

**קובץ:** [resources/project-shell/skills/stubs/resolve-unclear-sources/SKILL.md](../../../resources/project-shell/skills/stubs/resolve-unclear-sources/SKILL.md) — שורה 3 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
description: Cloud-managed workflow for presenting unresolved source pages and recording the user decisions needed before embedding. Use when processing found unreadable, unclear, or incomplete pages.
```

**נוסח מאושר:**

```text
description: Cloud-managed workflow for presenting unresolved source pages and recording the user decisions needed to resolve source gaps. Use when processing found unreadable, unclear, or incomplete pages.
```

**השפעה וגבול התיקון:** תיקון הביטוי השגוי בלבד בתיאור ההפעלה; לא מוסיפים כעת תנאי הפעלה חדשים או הרחבת סוגי תוכן.

**בדיקה הנדרשת במימוש:** להשוות את המעטפת לגוף הסקיל, לבדוק ניתוב Resolve/Embedding ולהפיץ כחלק מעדכון לקוח בגרסה חדשה. אין לשנות את עותק .agents שבמאגר הבדיקה.

<a id="fix-14"></a>

### ת14. חסם כתיבת סיכום הליקויים במפת פרויקט המשתמש

**הכלל הקיים והפער:** [WORKFLOW — Approval and continuation, Returning from an inquiry ו־Valid portions of sources](../../../gateway/skill-service/workflow/WORKFLOW.md) מתיר סיכום שהתבקש מתוך מקטעים תקפים גם כשנותרו פערים. עצם אישור העיבוד או הסיווג עדיין אינו אישור לסיכום.

**קובץ:** [resources/project-shell/PROJECT_MAP.md](../../../resources/project-shell/PROJECT_MAP.md) — שורה 25 בעת הבדיקה; יש לאתר גם לפי הנוסח.

**כיום:**

```text
- `work/IMPAIRMENT_SUMMARY.md` — user-facing impairment summary, created or updated only when explicitly requested or approved, after current processing, embedding and medical coverage are complete.
```

**נוסח מאושר:**

```text
- `work/IMPAIRMENT_SUMMARY.md` — user-facing impairment summary, created or updated only when explicitly requested or approved. Apply the workflow's Approval and continuation and Valid portions of sources policies to the relied-on passages and any remaining processing, embedding or medical-coverage gaps.
```

**השפעה וגבול התיקון:** הסרת התנאי הגורף של השלמת כל העיבוד, ההטמעה והסיווג כתנאי לכתיבה; שימור האישור הנפרד והערכת השפעת הפערים לפי המדיניות הקיימת.

**בדיקה הנדרשת במימוש:** לבדוק בקשת סיכום מפורשת עם ראיות תקפות ופערים, ומקרה שבו אושרו רק עיבוד/סיווג. בראשון ממשיכים לפי המדיניות ובהסתייגויות הנדרשות; בשני אין יוצרים סיכום. הפצה מחייבת עדכון לקוח.

## תנאי ביצוע מחייבים שנוספו באישור המשתמש

1. **תנאי ה־commit התקיים — אין עוד המתנה לסבב המקביל.** אומת ב־20.09.2026: הסבב נשמר ב־`01df69e1d1bef6ede74252617edee7485d2cba65` (`Complete automatic parsing and resolve integration review`), והוא כלול ב־HEAD הנוכחי `99e417c`. ה־commit כולל את שינויי העיבוד, היקף ההטמעה, הסקילס והמדריכים הרלוונטיים; תיעוד התוכנית הועבר לאחר מכן לארכיון. בבדיקה הנוכחית אין שינויים לא מחויבים בקובצי היעד של 14 התיקונים. שני שינויי המבנה המאושרים ב־GitHub וב־XLSX עדיין פתוחים, אך אינם עריכות הסבב המקביל ואינם בקובצי היעד של התיקונים. ת02, ת03, ת04 ות13 חופפים לנושא שבמסמכי Automatic Parsing [05](../Document_plan/Automatic_Parsing/05_Embedding_and_Search.md) ו־[07](../Document_plan/Automatic_Parsing/07_Skills_and_Guidance.md); הקישורים היסטוריים. בתחילת המימוש יש להשוות שוב לנוסח המוצר העדכני, ולא למספרי השורות, ולשמר כל שינוי חדש. אם תיקון כבר נכלל בגרסה הנוכחית, לא להחילו שוב.
2. **עדכוני גרסאות בשירות.** במסגרת המימוש יש להעלות ב־[manifest.json](../../../gateway/skill-service/manifest.json) את גרסת כל סקיל שנערך ואת `skillCatalogRevision`, וכן את `projectToolGuide.version` עבור ת09 ואת `projectWorkflow.version` עבור ת11. למפות גם את הסקילס שהתוכן הנטען שלהם משתנה עקב נספח משותף, לפי התיקיות ו־`includedReferences`, ולעדכן את גרסאותיהם בהתאם. בעת עדכון מסמך זה נצפו `projectToolGuide.version: 1.0.86`, `projectWorkflow.version: 1.0.21` ו־`skillCatalogRevision: 146`; גרסת מדריך הכלים כבר גבוהה מ־1.0.85 שצוינה בהערות. אלה ערכי ייחוס בלבד: לקבוע את הגרסאות החדשות מתוך הקטלוג העדכני אחרי ה־commit המקביל, ולא לשחזר או לדרוס גרסה מתקדמת יותר. אין לשנות גרסאות במסגרת עדכון התיעוד הנוכחי.
3. **ת13 ות14 מחייבים עדכון לקוח.** בעמודת „יעד” מסומן במפורש שהם אינם נכנסים לתוקף עם פרסום השירות. בעת הפצתם יש להעלות את גרסת הלקוח ב־[package.json](../../../package.json), לבנות ולבדוק VSIX ולוודא שנכסי הפרויקט המתוקנים נכללים בו. אין להציג תיקון בתבנית המאגר כאילו כבר הגיע לפרויקט משתמש. אישור המימוש אינו כשלעצמו הוראת פרסום או שחרור.

## גבולות האישור והביצוע

- כל הפריטים ת01–ת14 אושרו במפורש. האישור אינו כולל הצעות נוספות במסמך השיפורים הדורשים בדיקה, ואינו מחייב בקשת אישור חוזרת לנוסחים שכבר אושרו.
- לפני מימוש להשוות לגרסה העדכנית ולשינויים פתוחים באותו קובץ. שינוי מקביל שמשנה את הממצא מחייב הערכה מחודשת, לא החלת נוסח ישן בכוח.
- לבצע רק את הנוסח המאושר ולבדוק `git diff --ignore-cr-at-eol` קובץ־קובץ. אין לצרף קיצור, איחוד כפילויות, שינוי סדר טעינה או הרחבת מדיניות.
- ת07 מחייב גם אימות של שתי הדוגמאות מול הבודק הקיים לפני פרסום. אין לשנות את הבודק כדי שיקבל את הדוגמה.
- ת13–ת14 שייכים ללקוח; אין להציגם כתיקונים שהופצו באמצעות שירות הסקילס. אישור מימוש אינו כשלעצמו הוראת פרסום או שחרור.
- AGENTS.md ו־CLAUDE.md של מאגר הפיתוח אינם כלולים. אין כאן תיקון של עותק המעטפת המקומי תחת .agents או של שם כלי שאינו מופיע בקבצים; הממצאים השגויים האלה הוסרו קודם ואינם מוחזרים.

**מצב הביצוע:** המימוש והאריזה הושלמו; פרטי הבדיקות וההפצה מתועדים ברישום גרסה 2.4.1 בפרק 11 של ספר הפרויקט.

## סגירת ההפצה

גרסה [2.4.1](https://github.com/MarkmanGilad/EditorLM/releases/tag/v2.4.1) פורסמה עם VSIX ומתקין Windows מהקומיט `b337c9f585102c737604c3b5ae977058071a1aa8`. בדיקות GitHub עברו והשירות פרוס על אותו קומיט במצב Live, עם קטלוג 147. אומתו בדיקת בריאות ו־401 לבקשה אנונימית; לא בוצעה בדיקת שירות בחשבון מחובר. הנוסחים והבדיקות המאושרים הושלמו; יתר השיפורים במסמך הבדיקה לא מומשו במסגרת הפצה זו.


<a id="conversion-clarification"></a>

## עדכון מאושר לאחר 2.4.1 — הבהרת Conversion

20.09.2026: המשתמש אישר להחליף את משפט Conversion הרחב מדי בנוסח שלהלן, עם שני הדיוקים שאושרו: `canonical source text` וכן `managed converter or renderer` ו־`suitable already available local tool`.

```text
Follow the active `editorlm-source-processing` skill. Publish canonical source text, coverage and records only through EditorLM managed tools; never run managed scripts directly or guess unreadable text. A coverage gap left by a managed converter or renderer follows Focused source reading below: inspect it with a suitable already available local tool within the approved scope and publish the checked result through `editorlm_submit_source_coverage`.
```

זהו יישור לחוזה הקיים ב־Focused source reading וב־Convertible Sources, ולפעולה שמחזיר הקוד בפער כיסוי. הפרסום נשאר מנוהל, הרצה ישירה של סקריפטים מנוהלים נשארת אסורה, והיקף מאושר ואישורים נפרדים לפעולות חיצוניות נשמרים. אין שינוי בקוד, בסכמות או בגופי הסקילס.

מומש מקומית ב־`TOOL_GUIDE.md`; גרסת המדריך הועלתה ל־1.0.88 ורוויזיית הקטלוג ל־148. הפריט הוסר ממסמך התיקונים הפתוחים. עדכון זה טרם פורסם ואינו חלק מהפצת קטלוג 147 שתועדה לעיל.

אימות מקומי: כל 33 בדיקות `test_skill_store` עברו; נבדק diff ממוקד — משפט ההנחיה ושני מספרי הגרסה בלבד השתנו במוצר. `git diff --check` עבר.


<a id="four-clarifications"></a>

## ארבע הבהרות מאושרות — מימוש לגרסה 2.4.2

20.09.2026: המשתמש אישר מימוש של ארבע ההבהרות, קריאה חוזרת ובדיקות, ולאחר מכן מחיקת מסמך התיקונים שהושלם, אריזה, קומיט ופוש. יתר הצעות Review לא אושרו.

השתנו חמישה קובצי הנחיות: נספח Notebook, נספח Legal and Disability, גוף Evidence Packet והנספח שלו, ו־WORKFLOW. נשמרו הקוד, סכמות הקלט, שמות השדות, מגבלות האורך, העמודים המאושרים, ההגנה על מקורות, חובות האימות וההפרדה בין אישורי עיבוד, הטמעה וסיווג. נוספה כותרת עם עוגן לכלל ההטמעה והפניה לסעיפים הקיימים; אף הוראה קיימת ב־WORKFLOW לא הוזזה או נמחקה.

גרסאות: קטלוג 149; WORKFLOW 1.0.23; Source Processing 1.0.108; Evidence Review 1.0.20; Evidence Packet 1.0.8. TOOL_GUIDE נשאר 1.0.88 מהתיקון הקודם. גרסת האריזה: 2.4.2.

### נוסחי השינוי המדויקים

**gateway/skill-service/skills/source-processing/references/notebook-sources.md**

לפני:

```text
Refresh affected summaries and embedding.
```

אחרי:

```text
Refresh affected summaries. Refresh embedding only within a selected scope under the workflow's Embedding scope rule and Embedding's continuing-maintenance/one-time limits; retain applicable selections without asking again.
```

**gateway/skill-service/skills/evidence-review/references/legal-and-disability.md**

לפני:

```text
For a disability or committee issue, use `medical-evidence-classification` first, then `medical-committee-argument` when preparing the legal/committee analysis.
```

אחרי:

```text
For a disability or committee issue, use `medical-evidence-classification` first, then `medical-committee-argument` when preparing the legal/committee analysis. Apply classification's explicit medical-scope rules: retain an already approved scope without asking again; a gap-review request alone does not expand it.
```

**gateway/skill-service/skills/evidence-packet/SKILL.md**

לפני:

```text
source labels and summary basis from the approved evidence index. The builder generates short impairment-level contents and document tables itself.
```

אחרי:

```text
source labels and summary basis grounded in the approved evidence: exact source references or anchors in an existing working evidence index, such as the approved medical evidence index for a medical packet. The builder generates short section-level contents and document tables itself.
```

**gateway/skill-service/skills/evidence-packet/references/selection-schema.md**

לפני:

```text
Short finding relevant to this impairment, up to 300 characters.
```

אחרי:

```text
Short finding relevant to this section (the selected topic or impairment), up to 300 characters.
```

לפני:

```text
Exact working evidence-index anchor/source references grounding this summary, up to 1000 characters;
```

אחרי:

```text
Exact source references or working evidence-index anchors grounding this summary in the approved evidence, up to 1000 characters;
```

לפני:

```text
Determine boundaries from the approved evidence and existing index,
```

אחרי:

```text
Determine boundaries from the approved evidence and any existing index,
```

לפני:

```text
not the medical truth of boundaries, dates or summaries.
```

אחרי:

```text
not the factual correctness of boundaries, dates or summaries.
```

לפני:

```text
Example document covering the first two selected pages:
```

אחרי:

```text
Medical example document covering the first two selected pages:
```

לפני:

```text
one black text label per impairment and a distinct clickable packet-page number. No paths or per-page medical descriptions.
```

אחרי:

```text
one black text label per section (by impairment when requested) and a distinct clickable packet-page number. No paths or per-page evidence descriptions.
```

**gateway/skill-service/workflow/WORKFLOW.md**

לפני:

```text
## Approval and continuation
```

אחרי:

```text
<a id="embedding-scope-rule"></a>

## Embedding scope rule

Apply Default stages, item 5, together with Approval and continuation and Valid portions of sources below. Use the Embedding skill for recording the selection and distinguishing continuing maintenance from an explicitly one-time request.

## Approval and continuation
```

### בדיקת כוונה חוזרת

- Notebook: לא הורחבה בחירת מקורות; תחזוקה מתמשכת וביצוע חד־פעמי נשארים כפופים ל־Embedding. נשמרו איסור הרצת תאים, גבולות כיסוי, פרסום מנוהל ואישורי פעולות חיצוניות.
- Legal and Disability: לא נוצר אישור לסיווג בעקבות בדיקת פערים; היקף רפואי שכבר אושר נשמר ללא אישור חוזר. תנאי הפעלת היכולת, איסור ניחוש ופטור הסיכום נשמרו.
- Evidence Packet: שפה כללית מאפשרת תיק שאינו רפואי; המקרה הרפואי נשאר דוגמה. כל סיכום עדיין חייב ביסוס בראיות מאושרות, `summaryBasis` לא הוסר, מגבלות 300/1000 התווים ודוגמת JSON נשמרו. אין אישור להוסיף עמודים או לשנות מקור.
- WORKFLOW: הכותרת והעוגן מרכזים ניווט בלבד; כלל הבחירה, החריג לביצוע חד־פעמי, שימוש בחלקים תקפים ואישורים נפרדים נשארו בסעיפים המקוריים.

מסמך Skills_Mandatory_Corrections.md נמחק לבקשת המשתמש לאחר השלמת כל ארבע ההבהרות. יתר הצעות השיפור נשארו ב־Review. אישור זה אינו טענה שפרישה אוטומטית כבר הסתיימה; לבקשת המשתמש לא תבוצע בדיקה לאחר הפוש.


### בדיקות ואריזת 2.4.2

- קריאה חוזרת של כל חמשת קובצי ההנחיות בהקשרם והשוואה הפיכה מול הנוסח שלפני העריכה: רק ההחלפות הרשומות לעיל נוספו. שמות שדות הסכמה, כל המגבלות המספריות ודוגמת ה־JSON נותרו זהים; קוד הבונה והבודקים לא שונה.
- בדיקת אורך תפסה נוסח ארוך מדי ל־Notebook; ההבהרה קוצרה ל־249 מילים בקובץ כולו, בלי לשנות את מגבלת 250 המילים או בדיקה כלשהי.
- כל 145 בדיקות השירות עברו. חמש בדיקות Node של סכמת תיק הראיות עברו, כולל קריאה לבדיקות הבנייה והכשלים ב־Python.
- `npm test` השלים קומפילציה ו־850 בדיקות: 841 עברו, 5 נכשלו ו־4 דולגו. הכשלים היו בשלוש בדיקות DPAPI תחת ההרשאות המוגבלות, נעילת תיקיית בדיקה זמנית, ו־Python ברירת מחדל ללא `httpx`. חמשת קובצי הבדיקות הורצו מחדש עם הרשאות Windows הנדרשות ועם סביבת הבדיקות הקיימת: כל 34 הבדיקות עברו, לרבות ההרצה הפנימית של 145 בדיקות השירות ו־14 תרחישי מפרסם Windows. התוצאה המשולבת: 846 בדיקות עברו, 4 דולגו, ללא כשל פתוח. בדיקות רינדור Office האופציונליות וחשבון חי שלא הורצו אינן מוצגות כמאומתות.
- חבילות RTF/Office הקיימות אומתו ושולבו ללא שינוי. בדיקת VSIX מבודדת, טעינת המודולים וה־tokenizer/WASM עברו. גרסת החבילה ונכסי הפרויקט הושוו לקבצים המקומיים. מתקין Inno נבנה; ProductVersion אומת כ־2.4.2. לא בוצעה התקנה במחשב נקי.
- `editorlm-2.4.2.vsix`: SHA-256 `6bd9476b72027933b9447a631bb028d4945a265121c1bdef05496deeb6929ef0`.
- `EditorLM-Setup-2.4.2.exe`: SHA-256 `b2e3d9e16ae36a84008f7ee5df79d9f2fee0c344175610ccedf00c7d5fff9f57`.
- זוג מתקיני Windows של 2.4.1 הוסר רק לאחר אימות הזוג החדש. חבילות היכולות, הצופים וחבילת macOS הנפרדת נשמרו. המתקינים הם תוצרים מקומיים מוחרגים מ־Git.
- הפרישה מוגדרת אוטומטית מ־main לאחר הצלחת הבדיקות (`render.yaml`, `autoDeployTrigger: checksPass`). בהתאם לבקשת המשתמש לא תבוצע בדיקה לאחר הפוש ולא תיטען הצלחת פרישה שלא נבדקה. אריזה ו־push אינם כשלעצמם העלאת המתקינים ל־GitHub Release.
- יומני הבדיקה והאריזה נמצאים ב־`output/release-2.4.2-*.log` ואינם מופצים.
