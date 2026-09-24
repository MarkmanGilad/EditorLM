> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

<div dir="rtl" align="right" lang="he">

# תוכנית 07 — סיכומי מקור רזים

[גרסה באנגלית](07_Lean_Source_Summaries.md)

סטטוס: מומש ופורסם ל־Windows ב־22.09.2026 עבור לקוח 2.5.3 וקטלוג 162. בעקבות בדיקות ההתנהגות שהתבקשו, תיאורי הכלים ומסלול קריאת הסיכומים הותאמו למדיניות; התנהגות הכלים, חוקי הקלט, בודק ההפניות והרישום לא השתנו. בדיקות ופרסום מתועדים ב[רשומת האימות](07_Implementation_Verification.md).

## הסיבה לשינוי: מדידת נפח הקישורים

ב־22.09.2026 מדדנו את שני סיכומי המקור מניסוי אוסמו הנקי של אסטרה. היו בהם 312 מופעים של קישורים למסמכי ה־PDF המקוריים. החלפנו רק את כתובות היעד בסימונים קצרים, בלי לשנות את יתר הטקסט והמבנה. התוצאות בספירת טוקנים באמצעות `o200k_base`:

| סיכום המקור | טוקנים במקור | טוקנים לאחר החלפת הכתובות | הפחתה |
| ---: | ---: | ---: | ---: |
| מקור התביעה | 9,570 | 3,130 | 6,440 |
| מקור התיק הרפואי | 15,593 | 4,561 | 11,032 |
| **סך הכול** | **25,163** | **7,691** | **17,472 (69.4%)** |

זו הסיבה לשינוי: סיכומי עבודה פנימיים של הסוכן אינם זקוקים לחזרה על כתובות ארוכות של קישורים לחיצים לבני אדם. נשמור הפניות קצרות לשורות הקנוניות וכותרת גרסה אחת; קישורים למקור יתקבלו מכלי המטא־דאטה הקיים כשיידרשו בתוצר למשתמש. הבדיקה שמרה על תוכן הסיכומים; היא מדדה את נפח הכתובות, ולא את גודלו המדויק של הפורמט הסופי המוצע.

**החיסכון שנמדד, 69.4%, הוא בנפח הסיכומים בטוקנים, ולא בכלל הטוקנים או בעלות הכספית של הריצה.** חלק מהקישורים נוצרו בקוד ולא נכתבו בפלט המודל. החיסכון בפועל תלוי בחלקי הסיכום שנכנסים להקשר המודל, בשימוש במטמון ובשליפות המטא־דאטה בהמשך. עדיין אין מדידת חיסכון של ריצה מלאה שאפשר לייחס לשינוי זה. ראו [דוח המדידה ובדיקת השימוש](06_Summary_Utility_Assessment.md); נתוני המדידה נמצאים ב־`.test-runtime/06-osmo-quality/summary-utility-audit.json`.

## שלושה כללים

1. **בסיכום מופיעים מספרי שורות, לא קישורים.** כל פסקת סיכום כללי או סיכום הקשר מסתיימת ב־`[L12]` או `[L12-L25]`; בהפניות שבפסקאות אין נתיב מקור ואין קישור לעמוד מקורי. פרטי הגרסה היחידים הם כותרת אחת `<!-- editorlm-source-versions: … -->` שממפה את נתיב המקור לגרסה המלאה שהוחזרה בקריאתו. קישורי תוכן העניינים וקישור הניווט לאינדקס הראיות הרפואיות נשמרים.
2. **קישור למקור נשלף בכלי המטא־דאטה.** מי שצריך קישור מקורי (טיוטה, תשובה עם הפניות, חוברת ראיות) קורא ל־`editorlm_get_source_line_metadata` עם נתיב המקור, מספרי השורות או הטווחים, הגרסה השמורה (מכותרת הסיכום, או מהקריאה שממנה נוצרה ההפניה) ו־`detail: "links"`, עד 20 טווחים בקריאה. מעדיפים מספרי שורה נפרדים של תחילת הקטע וסופו, למשל `line_ranges: [123, 145]`, על פני טווח מלא; נשאר שיקול דעת כשנדרשים מיקומים נוספים להפניות. כשהגרסה לא השתנתה מתקבלים קישורים בלי טקסט שורות; לעולם לא קוראים טקסט מקור רק כדי לקבל קישור. קישורים מקוריים מופיעים בתוצרים למשתמש בלבד. כל סקיל שמצהיר על `shared.source-references` טוען אותו ישירות לשליפה; קורפוס הוא מסלול כניסה רק כשאין סקיל צרכן פעיל.
3. **רענון סיכומים בעקבות שינוי גרסה נעשה בסקיל סיכום המקור.** כשמקור או הטקסט הקנוני שלו משתנים, הרישום כבר מסמן `stale` את הסיכום המשולב ואת כל סיכומי ההקשר שלו (ב־`sourceRegistry.ts` ובסטטוס במפת הקורפוס); שינוי בנושא הפרויקט בלבד אינו שינוי גרסה. סקיל סיכום המקור מתחיל מהסיכום הקיים, שומר תוכן ומבנה שנותרו נכונים, מרענן את השאר מול הטקסט הקנוני הנוכחי — כולל כל הפניות ה־`[L…]` וכותרת הגרסה — ואז רושם, בודק ומדווח בסדר שבפרק `Record the result`. סקילים אחרים עדיין מזהים מקור שהשתנה, שומרים גרסה בהפניותיהם ומוודאים שנבדקת הראיה הנכונה, אך אינם מתקנים סיכומים: תשובה `versionStatus: "changed"` מכלי המטא־דאטה פירושה שהגרסה שעליה הסתמכו אינה נוכחית — אם באה מסיכום, הצרכן דואג לרענון הסיכום; אם באה מקריאה ישירה, הוא קורא מחדש את הטקסט הנוכחי — ויוצר את ההפניה מחדש. השדה `currentLineTexts` נשאר בתשובת הכלי, אך אף הנחיה אינה נשענת עליו.

שימוש חוזר בסיכום נובע מכלל 3: סיכום עדכני עם די פרטים משמש כמות שהוא; חוזרים למקור רק כשחסר פרט, לציטוט מדויק שלא נבדק, לתוכן מסופק או סותר, או לבקשת אימות.

## מחוץ לתחום

רענון סיכומי מקור אינו מעדכן מסמכים שכבר נכתבו על סמך אותו מקור. מעקב תלות אוטומטי והפצת שינויי מקור לתוכן או לקישורים של מסמכים אלה מחוץ לתחום. המשתמש אחראי לבקש עדכון של מסמך קיים; הסוכן מבצע אותו כשמתבקש במפורש.

אין מיגרציה ואין טיפול בפרויקטים קיימים; אין מספרי גרסה בפסקאות, רשימות שינויים או נוהל לעדכון שנקטע; אין שדה רישום חדש, שינוי בחוזה כלי או הרחבה של הבודק; הניסוי האקדמי הפעיל ושיטת הסיכום שלו לא משתנים. נשארים ואין להסירם: בדיקות זהות וגרסה ב־OCR ובכתב יד, שמירת מקור וגרסה ברכישת חומר, בדיקת מקור במשימת אימות מפורשת, גרסאות בהפניות למסמכים והסרת מטא־דאטה פנימי בעת מסירה.

## העריכות

מובא רק הנוסח הסופי, באנגלית כפי שייכנס לקבצי ההנחיה. כל עריכה מחליפה בקובץ הייצור את הסעיף שמתחיל באותן מילים; עותקי ההצעה כבר מכילים אותה.

### סיכום המקור (`skills/source-summary/SKILL.md`)

- הסעיף `- **Source references:**` ←

<div dir="ltr" align="left">

```md
- **Source references:** End every general or context-summary paragraph with `[L12]` or `[L12-L25]`; paragraph references carry no source path or original-page link. Keep one `<!-- editorlm-source-versions: {"schemaVersion":1,"sources":{...}} -->` header mapping the source path to its full returned version. Preserve table-of-contents links within the summary and navigation links to the medical evidence index.
```

</div>

- שני הסעיפים על `editorlm_get_source_line_metadata` תחת `## Read, link, and refresh` ← סעיף אחד:

<div dir="ltr" align="left">

```md
- Summary line references need no metadata lookup; write them directly from the canonical lines read.
```

</div>

- הסעיף `- After canonical text changes,` ←

<div dir="ltr" align="left">

```md
- **Stale summary:** when the source or its canonical text changes, the registry marks the combined summary and every context summary `stale`. Start from the existing summary and keep content and structure that remain accurate; refresh the rest against the current canonical text, including every `[L…]` reference and the version header, then register, check and record it as under `Record the result`. A summary refresh alone does not authorize updating an existing work document, including `MEDICAL_EVIDENCE.md`. Never repair only a summary when the canonical text itself needs correction.
```

</div>

- תחת `## Record the result` סעיף הרישום נשאר ראשון, ואחריו מוסיפים:

<div dir="ltr" align="left">

```md
- Run `editorlm_check_references` only after registering the read version; resolve failures and report stale or unchecked items, then report completion. This checks references, not claim support.
```

</div>

### הרפרנס המשותף `shared.source-references` (`shared-references/source-references.md`)

- פתיחת `## Working citations` ←

<div dir="ltr" align="left">

```md
Source summaries carry line references and one version header only (Source Summary owns them). Original links belong in user-facing findings and documents.
```

</div>

- הסעיף `- Read the supporting passage` ←

<div dir="ltr" align="left">

```md
- **Original links:** reuse a current link or call `editorlm_get_source_line_metadata` with the source path, the cited line numbers or ranges, the saved full version (from the summary header, or from the read that produced the reference) and `detail: "links"`, up to 20 ranges per call. Never read source text only to obtain a link. Never infer physical pages from line numbers or printed page labels; report missing mappings as unresolved.
```

</div>

- סעיף חדש אחריו:

<div dir="ltr" align="left">

```md
- `versionStatus: "changed"` means the version relied on is no longer current: do not cite through it. If it came from a summary, have the summary refreshed under Source Summary; if it came from a direct read, reread the current text; then derive the citation again. Never relabel old findings with a fresh hash.
```

</div>

- הסעיף `- When the metadata tool reports` תחת `## Source versions` ← נמחק (מכוסה בסעיף שלמעלה).
- הסעיף `- Run editorlm_check_references` תחת `## Reference checks` ← סופו:

<div dir="ltr" align="left">

```md
… It validates references and targets, not claim support, approved scope or coverage. Separately check original-page links for PDF citations in user-facing material; internal source summaries are exempt.
```

</div>

### קורפוס (`skills/corpus/SKILL.md`)

- המשפט על `shared.source-references` ←

<div dir="ltr" align="left">

```md
Load the declared `shared.source-references` before original-link lookup or cited findings; ordinary corpus navigation or state inspection does not require it. Workflow owns the question-answering procedure.
```

</div>

- אותו תנאי טעינה ("before original-link lookup or cited findings, not ordinary navigation or state inspection") נכנס במימוש גם ל־`REFERENCE_CATALOG.md` וגם להצהרת הרפרנס של קורפוס בשירות; אין סקיל חדש.

### תהליך העבודה (`workflow/WORKFLOW.md`)

- הסעיף `- For corpus navigation` ←

<div dir="ltr" align="left">

```md
- For corpus navigation or corpus state — or an original-link request when no skill that declares `shared.source-references` is active — load `editorlm-corpus`.
```

</div>

- הסעיף `- Summaries and semantic retrieval are navigation aids` ← שני סעיפים:

<div dir="ltr" align="left">

```md
- Reuse completed summary content when the summary is current (not `stale`) and holds the detail needed; return to the source only for missing detail, an unchecked exact quotation, doubtful or conflicting content, or requested verification. Preserve recorded qualifications and scope.
- Original sources remain the evidence; keep their references when reusing summaries. Semantic retrieval only locates passages. When source reading is needed, use the managed canonical-text and page-rendering tools, not host file reads of `sources/`; `editorlm_read_source_text` returns numbered lines.
```

</div>

### טיוטה (`skills/draft/SKILL.md`)

כלל השימוש החוזר מוזכר פעם אחת, במסלול איתור החומר; בדיקת המוכנות, הסייגים, דרישת הציטוט המדויק והאיסור להסתמך על תוצאות חיפוש בלבד נשארים כללים נפרדים.

- סעיף המוכנות (`- At each new writing or revision request`) ← סופו:

<div dir="ltr" align="left">

```md
… then continue from current summaries or valid canonical text, including unreviewed OCR where usable, and qualify conclusions affected by uncertainty.
```

</div>

- הסעיף `- Load editorlm-corpus. Usual route:` ←

<div dir="ltr" align="left">

```md
- Load `editorlm-corpus`. Use source descriptions in `.editorlm/knowledge/corpus/CORPUS_MAP.md`, then the relevant headings and general or context-summary sections of `GENERAL_SUMMARY.md`. Follow Workflow's summary-reuse rule; read the relevant canonical passage only when it requires that.
```

</div>

- הסעיף `- Facts, figures and quotations come only from passages actually read` ←

<div dir="ltr" align="left">

```md
- Facts and figures may come from current summaries. Exact quotations require checked wording and source locations; search results alone do not support claims.
```

</div>

### הנחיות נוספות שמיושרות לכלל השימוש החוזר

- `source.resolve-unclear` (`resolve-unclear-sources.md`), צעד 6 `- Reread published lines and resolve current locations` ←

<div dir="ltr" align="left">

```md
6. Reread published lines before citations or Source Summary; obtain original locations only when a citation needs a link.
```

</div>

- `medical.topic-summary`, הסעיף `- Load shared.source-references before writing. Check relied-on claims against originals` ←

<div dir="ltr" align="left">

```md
- Load `shared.source-references` before writing. Check claims against originals where Workflow's summary-reuse rule requires it. Existing medical documents are not updated automatically.
```

</div>

- Medical Committee Argument, המשפט `Check originals only for implausible content` ← (אותה תוספת נכנסת גם לתנאי הטעינה שלו ב־`REFERENCE_CATALOG.md`)

<div dir="ltr" align="left">

```md
Check originals only for implausible content or at the user's request; load `shared.source-references` then, or to look up a missing original link without rechecking the source.
```

</div>

- Embedding, צעד `2. Treat results as navigation only; verify against originals` ←

<div dir="ltr" align="left">

```md
2. Treat results as navigation only, never as evidence; support a claim from a current summary or the passage itself under Workflow's summary-reuse rule, and retain every returned coverage limitation.
```

</div>

## בדיקות לפני פרסום

- גרסה נוכחית: הקישורים מתקבלים במצב `links` בלי טקסט שורות ובלי קריאת מקור נוספת, מסקיל שמצהיר על הרפרנס ובלי לטעון קורפוס.
- גרסה שהשתנתה: הסיכום המשולב וסיכומי ההקשר מדווחים `stale`, מרועננים בסקיל סיכום המקור, נרשמים לפני `editorlm_check_references` ועוברים אותו; צרכן שנתקל ב־`versionStatus: "changed"` אינו מצטט דרך הגרסה הישנה.
- סיכום עדכני עונה בלי קריאת מקור; בקשת אימות או ספק עדיין מפעילים בדיקה ממוקדת במקור.
- ההנחיות שנמסרות תואמות לעותקי ההצעה, כולל הקטלוג והצהרת השירות של קורפוס; הבדיקות הרלוונטיות עוברות; גודל ההנחיות ותקציבי התשובות נמדדים מחדש.

## ראיות

הריצות המקומיות הקודמות (32 בדיקות טקסט מקור ובודק הפניות, שמונה תרחישי בדיקת מטא־דאטה, ניסוי סינתטי של סיכום ותשובה, ובדיקת שימוש חוזר שהשתמשה ב־`full` ולא ב־`links`) הן היסטוריות ואינן מעריכות את הנוסח הזה; החיסכון הכולל בריצה לא נמדד. התיעוד נשאר תחת `.test-runtime/`‏ (`07-metadata-probe.json`, `07-summary-experiment/`, `07-summary-snapshots/`, `07-summary-tool-log.jsonl`, `07-summary-audit.json`, `07-final-reference-check.json`, `07-reuse-consistency.json`, `07-reuse-behavior.json`).

הבהרת המשתמש לפני הפרסום: בהוראת שליפת הקישורים ברפרנס המשותף מבהירים שסימון כגון `[L123-L145]` מתאר את הקטע, ולא בקשה לשליפת כל קישוריו. ברירת המחדל המומלצת היא `line_ranges: [123, 145]` או קצה אחד כשדי בו. נשמר שיקול דעת להוסיף שורה פנימית או טווח כשנדרשים להפניה שנבחרה.

</div>
