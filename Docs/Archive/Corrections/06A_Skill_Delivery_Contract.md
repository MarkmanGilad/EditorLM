> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

<div dir="rtl" align="right" lang="he">

# 06A — חוזה מסירת סקילים ורפרנסים

סטטוס: מומש ושוחרר יחד עם 06B בלקוח 2.5.1; בדיקות הלקוח המותקן והשירות המאומת הושלמו ב־22.09.2026. [ראיות הביצוע, הבדיקות ומגבלות הקבלה](06_Implementation_Verification.md). הסעיפים להלן משמרים את החוזה שאושר ואת סדר המימוש: אין פריסה, בדיקות קבלה או העלאת גרסאות בין 06B ל־06A; מצב ביניים בריפו מותר עד סיום שניהם.

תת־המשימה של [קיצור תיאורי MCP](#mcp-description-compaction) אושרה ויושמה מקומית ב־21.09.2026, עם בדיקות ממוקדות. היא נכללת ב־06 ואינה השלמה של מסירת הסקילים או של בדיקות הקבלה המשותפות.

## החלטות

- `get_skill` מחזיר את גוף הליבה השלם של הסקיל שהתבקש, ללא צירוף אוטומטי של רפרנסים.
- `get_skill_reference` מקבל `name` ו־`reference_ids` מפורשים בלבד. הוא יכול להחזיר כמה רפרנסים שהתבקשו, וכל רפרנס נשאר גוף מלא ומזוהה. אין מסלול פיצול רפרנס או continuation.
- כל ליבה וכל רפרנס מאושר עומדים לבדם, במרווח, בתקציב 9,500 הטוקנים. בעת בקשה מרובת־רפרנסים השרת אורז לפי סדר הבקשה, עוצר ברפרנס השלם הראשון שאינו נכנס, ואינו מדלג עליו לטובת רפרנס קטן יותר. `remaining_reference_ids` שומר את אותו סדר, והסוכן מבקש אותם במפורש בקריאה הבאה.
- binding לגרסת הליבה נשמר ב־MCP server, לא אצל הסוכן: אחרי `get_skill(name)` מוצלחת השרת זוכר את גרסת אותה ליבה עבור התהליך. `skill_not_loaded` מורה לטעון את הליבה; `skill_binding_stale` מורה לטעון אותה מחדש.
- נבחרה אפשרות ב׳: לרפרנס אין גרסה עצמאית. זהותו היא `sha256` של תוכנו, והוא קשור לגרסת הליבה שנטענה. כשמשתנה רפרנס משותף, `release_skill.py` מקפיץ את גרסת כל ליבה שמצהירה עליו ואת ה־catalog revision; רפרנס של צרכן יחיד מקפיץ את גרסת אותה ליבה.

## מניפסט והרשאות

- המניפסט יגדיר `references` עליון: `id → {file, capability}`. לכל סקיל תהיה רשומת `references: {id: condition}` או `references: []` מפורשת. מוחקים `includedReferences`.
- שדה `file` מצביע על גוף Markdown מלא. רפרנסים המשמשים יותר מליבה אחת נשמרים תחת `shared-references/`, בלי בעלות מלאכותית של סקיל צרכן; רפרנס של צרכן יחיד יכול להישאר תחת `skills/<owner>/references/`.
- `get_skill_reference` מאשר את הליבה המבקשת ואת ה־capability המוצהר לרפרנס במניפסט. מזהה לא מוכר, רפרנס לא מוצהר, capability חסר, ליבה שלא נטענה או binding stale נדחים בלי לחשוף תוכן, אך עם פעולת התאוששות מדויקת.

## מימוש

1. לשנות את `SkillStore.load` לטעינת `SKILL.md` בלבד, ולהוסיף טעינת רשימת רפרנסים מוצהרים מהקטלוג. לא לסרוק אוטומטית `references/`.
2. להוסיף מסלול שירות מאומת, טיפוס gateway, bridge, סכמת MCP ו־dispatch עבור `get_skill_reference`; `server.ts` מחזיק את ה־binding, והסוכן אינו שולח גרסה או נתיב.
3. תיאור הכלי מורה להשתמש רק במזהי רפרנסים המוצהרים לליבה הטעונה, לטעון כל רפרנס במלואו לפני הפעולה התלויה בו, ולטעון מחדש את הליבה בשגיאת binding. רפרנס רשאי להפנות לטעינת רפרנס משותף דרך `get_skill_reference`, תחת אותה ליבה ובהתאם לתנאי הקטלוג; אין צירוף אוטומטי. כל ליבה מצהירה במפורש גם על המזהים שרפרנסיה עשויים לדרוש. החלטת המשתמש מ־21.09.2026 מחליפה את האיסור הקודם על הפניה מרפרנס לרפרנס.
4. התקציב נמדד על גוף אחד לפי החלטת 03; הכפילות הטכנית של Claude Code מחוץ למדידה. להשתמש באותו encoding של `tiktoken` ב־Python וב־`responseBudget.ts`. בדיקת הגודל והגיבוב נעשית בשחרור, ב־`release_skill.py`, `healthz` ובבדיקות — לא בכל בקשה.
5. `healthz` טוען כל רפרנס מוצהר. הבדיקות מוודאות שכל `*.md` תחת `shared-references/` או `skills/*/references/` מוצהר, שכל מזהה קיים ויש לו צרכן, ושכל מזהה שליבה מצהירה עליו קיים בקטלוג.
6. לבדוק מעטפות `.agents/.claude/skills/<name>/SKILL.md`; אם הן מניחות צירוף אוטומטי, לעדכן אותן ולהקפיץ `envelopeFormatVersion`. אין מיגרציה.
7. להשלים את שינויי השמות ואת רצפות התאימות לפי טבלת סגירת החוזים ב־[06B](06B_Skill_Content_Replacement_and_Release.md). לבדוק במפורש שלשמות החדשים קיימת רצפה ושתוכן מיושן נדחה; לולאה רק על המפתחות הקיימים אינה מגלה מפתח שנשמט.
8. בתיאור `editorlm_embed_sources` ב־`src/mcp/server.ts` להוסיף: `Reuses vectors for identical text and model, refreshes source locations and version metadata, and recomputes changed chunks.` ההתנהגות אומתה בקריאת הקוד הקיים; זהו תיקון תיאור בלבד, ללא שינוי בהתנהגות הכלי וללא כפילות בסקיל `embedding`.
9. להשלים בתיאור `semantic_search_sources` ב־`src/mcp/server.ts` את ההסברים הקצרים הבאים לשדות הקיימים, בלי לשכפלם בסקיל או לשנות את תוצאות הכלי:

   - `reviewState` reports pending or unresolved source reviews; indexing does not verify the content.
   - `reviewSuggestions` lists suggested reviews at result locations; `deferred` marks a postponed suggestion.
   - `sourceRevision` identifies the source identity and version of the indexed result; `sourcePath` is its current registered path.
   - `partialSources` reason `approved_locations_only` means only selected locations were indexed; `missing_current_chunks` means some current chunks are missing from the searchable index.
   - `no_eligible_candidates` means no eligible indexed evidence remains in the requested scope, not that the corpus contains no relevant evidence.

   לשמר את ההסברים הקיימים על `results`, `searchedSourcePaths`, `excludedSources` ומגבלות הכיסוי. משמעות השדות נבדקה בקוד הקיים ב־`embeddingService.ts` וב־`models.ts`; ההשלמה היא בתיאור בלבד.

10. להשלים את שתי פעולות ניווט התקנות המאושרות ב־`search_impairment_schedule` לפי [06B — קובצי הניווט והכללתם בשרת](06B_Skill_Content_Replacement_and_Release.md#קובצי-הניווט-הקישור-ביניהם-והכללתם-בשרת): סקירת הפרקים והליקויים מתוך `chapter_description.json`, ורשימת הסעיפים ללא אחוזים מתוך `statute_no_disability.json`. לעדכן את חוזה MCP, לקוח השער והשירות יחד; לקשר לסעיפים המלאים ולמקור. שני הקבצים חייבים להיכלל בחבילת השרת ולעבור בדיקת ניווט בשירות הפרוס לפני קבלה.

10א. להוסיף לתשובת `search_impairment_schedule` במצבי `source`/`both` את השדות `source_link` (נתיב יחסי לשורש הפרויקט + `#startAnchor`) ו־`parent_section`, ולעדכן את תיאור הכלי לפי [06B — הסרת Impairment Schedule](06B_Skill_Content_Replacement_and_Release.md#הסרת-impairment-schedule-וחלוקת-הוראותיו--התכנון-הושלם-טרם-מומש). אושר 21.09.2026; בלי השדות אין לסוכן מקור מוסמך לקישור לתקנה.

11. להשלים ולבדוק את [מסלול RAG בתקנות שב־06B](06B_Skill_Content_Replacement_and_Release.md#חיפוש-סמנטי-בתקנות--rag), באמצעות `semantic_search_sources` ואינדקס הפרויקט הקיים: חיפוש בנוסח המלא, קישור למקור ואימות הסעיף מול הכלי המובנה. לבדוק זמינות אינדקס, כיסוי וגרסאות בפרויקט בדיקה ייעודי; המסלול זמין לפי בקשה וגם כהשלמה לניווט ולחיפוש המובנה.

<a id="mcp-description-compaction"></a>

## קיצור תיאורי MCP — אושר ויושם מקומית

התיאורים נשארים ב־`src/mcp/server.ts`; אין קובץ Markdown נפרד לטעינתם. קובץ הניסוי נמחק. זהו שינוי ניסוח בלבד, ללא שינוי בפרמטרים, במבנה הסכמות או בהתנהגות הכלים. אין להעביר לתיאורים את מלוא הוראות הסקילים או ה־Tool Guide שפורשו; מוסיפים רק מידע הנחוץ לבחירה ולהפעלה נכונה של הכלי.

קוצרו תיאורי `editorlm_update_source_record`, `editorlm_get_source_review_queue`, `editorlm_get_rendered_source_page` ו־`editorlm_submit_source_page_review`, וכן תיאורי הפרמטרים המשותפים או הקשורים להם. בעת המשך 06A יש לשמר את חלוקת המידע המאושרת:

| פרט | המקום שבו נשמר החוזה |
| --- | --- |
| אישור מראה PDF | תיאור כלי ההגשה מחייב `item_type: visual`, `element_id` ומיפוי `original_pdf`; סכמת `mapping` שומרת את דרישת העמוד הפיזי השלם ואת ההבחנה מאישור OCR או תקריב. |
| מיפוי DOCX/XLSX וראיות Office שמורות | חלופות `mapping` ותיאור הפרמטר `review_element_id`, ללא שכפול הפירוט בתיאור התור. |
| מגבלות גודל | עד שישה תקריבים ועד חמישים פריטי סקירה נשארים ב־`maxItems`; עד עשרה עמודים בגיליון ניווט נשאר בתיאור, משום שסכמת טווח העמודים אינה מבטאת מגבלה זו. |
| גרסה ותור | הוראת העתקת גרסת התור, כולל `reviewRevision` וההתאוששות מ־stale, מרוכזת ב־`version`; ההבחנה בין `work` ל־`history` ב־`view`. שדה `reviewRevision` נשאר ללא התיאור הכפול. |
| השלמת מקור ופטור מסיכום | שם הקלט `summaryRequirement` נשאר מפורש. הוסר `Managed origin is internal`; ערכי `reason` המותרים נשארו ללא שינוי. |
| פרסום תיקוני OCR | נשמר הניסוח המפורש: `complete_source_review` מפרסם תיקונים שנבדקו; טקסט OCR נוכחי עשוי להיות זמין בזמן שהסקירה עדיין ממתינה. |
| סביבת עבודה וטקסט עודף | `workspace_root` מתאר את ברירת המחדל בפרויקט הרשום ואת דחיית פרויקט אחר. אזכור LibreOffice והמשפט `Invalid identities fail explicitly` הוסרו מהתיאורים; מימוש הרינדור ובדיקות הזהות לא שונו. |

### אימות מקומי שבוצע

- השוואת הגדרות הכלים לפני ואחרי, לאחר השמטת שדות `description`, מצאה מבנים זהים. שונו שמונה שורות בשרת; לא שונו נתיבי ביצוע.
- `npm.cmd run compile` עבר. `node --test out/test/mcpStage8.test.js out/test/mcpGuidance.test.js` עבר: 22 בדיקות, ללא כשל. שתי ציפיות נוסח קיימות ב־`test/mcpStage8.test.ts` עודכנו לגרסה המקוצרת.
- מדידת `o200k_base` על `JSON.stringify` של מערך כל 30 הגדרות הכלים: **10,503 → 10,159 טוקנים; חיסכון 344 טוקנים, כ־3.3%**. זהו סך הגדרות הקלט, כולל הכלי הרפואי האופציונלי, ולא מדידת תשובת כלי או ההצגה בפועל במארח. תקציב 9,500 הטוקנים למסירת תוכן הוא מדד נפרד. המספרים אינם כוללים את יתר השלמות החוזים המתוכננות ב־06.

### בדיקות לשילוב בקבלה המשותפת

1. להרחיב את בדיקת `tools/list` הקיימת ב־`test/mcpStage8.test.ts` לבדיקת החובות שבטבלה: ניתוב מראה PDF, תנאי `mapping`, גרסה, `view`, שם `summaryRequirement`, פרסום OCR והגבלת גיליון הניווט. לבדוק את הפרטים המחייבים במקום שבו הם נמסרים, בלי לקבע את מלוא הפסקאות כמחרוזות זהות.
2. לוודא שמגבלות `maxItems` נשמרו ושלא נוספו שינויי סכמה או התנהגות כחלק מקיצור הניסוח. שינוי חוזה אחר שאושר ב־06 נבדק בנפרד ואינו מוצג כקיצור בלבד.
3. להריץ מחדש את הבנייה ובדיקות ה־MCP הממוקדות לאחר השלמת שינויי 06, עם בדיקות הקבלה המשותפות. ה־22 שעברו הן אימות נקודתי של העדכון הנוכחי, לא אישור קבלה של 06 או של כלל הריפו.
4. למדוד שוב את הגדרות הכלים הסופיות באותה שיטה, ולפרט את השינוי עקב הוספת/הסרת כלים והשלמות חוזה לעומת שינוי ניסוח. 10,159 הוא קו בסיס מתועד, לא תקרה קשיחה; אין להשמיט תנאי חיוני כדי לעמוד בו.

חוזה חבילת הראיות אינו חלק מהקיצור הזה: יש להשלים את הסכמה הנתמכת ואת התיאור במקום ההפניה לרפרנס שמתוכנן להסרה, לפי 06B. אין להחזיר את ההמלצה הקודמת להסתפק בקישור לרפרנס זה.

## בדיקות קבלה משותפות וסיום

לבדוק גם הפניה מרפרנס לרפרנס משותף: הטעינה מצליחה תחת הליבה הטעונה כשהמזהה מוצהר וההרשאות תקפות, ונדחית אם אינו מוצהר לאותה ליבה. הוראת הפניה אינה מרחיבה הרשאה ואינה גורמת לצירוף אוטומטי.

מריצים רק לאחר 06B ו־06A יחד: מיפוי החובות מאושר; כל 14 הליבות ו־7 רפרנסי Markdown נמסרים בגוף שלם ותקין; `get_skill` ו־`get_skill_reference` מחזירים בתים זהים לאותו קובץ; בדיקות ה־catalog וההרשאות הכפולות עוברות; וכל יחידה נמדדת בשני המארחים לפי אותו encoding. PDF בלבד אינו טוען XLSX/PPTX. לאחר מכן בלבד מעלים גרסאות client/skill/catalog, מריצים build ובדיקות רלוונטיות, מעדכנים תיעוד, אורזים VSIX ומשאירים רק את זוג המתקינים המאומת האחרון.

</div>
