> Archived 2026-10-08. Historical plan/evidence; original status statements below describe their own checkpoint. Current implementation: Project Book; remaining acceptance: chapter 9; dated deployment evidence: chapter 11.

# 13 — הסרת מנגנון סיכומי המקורות הפנימי

סטטוס: המימוש המקומי והבדיקות האוטומטיות הושלמו לאחר commit בסיס `75dea24`. התוכנית כולה אושרה ללא אישור diff נוסף. אימות Codex חי בשבעה תרחישים סינתטיים הושלם; הפצה מתואמת טרם בוצעה והתוכנית נשארת פתוחה. [דוח האימות](13_Implementation_Verification_HE.md) כולל תוצאות, ליקוי דיוק בהפניה, גבולות האימות, הבדלי הנחיות וספירות מילים. נוצרה: 28.09.2026; עודכנה: 29.09.2026.

## 1. מטרת השינוי

לבטל את סיכומי המקורות כמנגנון תשתיתי של EditorLM. סיכום שהמשתמש מבקש יהיה מסמך גלוי ב־`work/`, במסלול הכתיבה הקיים, בלי רישום סיכום מיוחד ובלי השפעה על השלמת עיבוד המקור.

זהו שינוי מוצר המחליף את מנגנון הסיכומים האופציונליים הקיים, ולא תיקון ניסוח בלבד. ההצעות הקודמות להבהרת אישורי `summary` מתייתרות עם הסרתו.

## 2. התוצאה הרצויה והגבולות

- עיבוד מקור משאיר טקסט קנוני, מיקומים, תוצאות בדיקות ותיאור קצר לניווט. הוא אינו יוצר סיכום או מפת מקור נפרדת. `CORPUS_MAP.md` נשאר; התיאור הוא התיאור המילולי של המקור במפה, לצד השם, הסטטוס וקישורי המקור. מקור ללא תיאור לא ייחשב שהושלם.
- בקשה לסיכום יוצרת מסמך רגיל ב־`work/`, בהתאם לבקשת המשתמש ולכללי הכתיבה וההפניות הרגילים. ההנחיות אינן מזכירות סיכומים כסוג מסמך, כמסלול, כדוגמה מיוחדת או כחריג: לא ב־Workflow, בסקילס, בהפניות המשותפות, ב־`AGENTS.md` וב־`CLAUDE.md`, במעטפות או בתיאורי הכלים. אין סקיל חלופי, מתכונת כללית או רישום ייעודי. ההחרגות היחידות הן התוצרים הרפואיים המוגדרים להלן ומונחים טכניים שאינם סיכום מקור.
- חוזה ההפניות והגרסאות של מסמכי העבודה חל כרגיל. המסמך אינו מקור ראייתי, אינו מצטרף לאינדקס ואינו מחליף בדיקת מקור כאשר היא נדרשת. אין להוסיף להנחיות משפט ייעודי המבהיר שסיכום הוא מסמך רגיל.
- מיון רפואי ממשיך לכלול את סיכומי המסמכים בתוך מסמך המיון. סיכום רפואי משולב נשאר תוצר נפרד לפי בקשה; `medical.topic-summary` נשאר. לא נוצרים קובצי סיכום פנימיים לצדם.
- שינוי בנושא הפרויקט אינו יוצר קובצי `contexts/`. שינוי במקור אינו משכתב מסמכי עבודה אוטומטית; בדיקת עדכניות ההפניות נשארת במסלול הקיים.
- נשמרים אישורי העיבוד וההטמעה, הגנת המקורות, בדיקות OCR וכיסוי, אי־ודאות, זהות וגרסאות המקור, וכללי הגישה החיצונית. הסרת סיכומים אינה אישור להכריז על עיבוד או כיסוי שהושלמו.
- אין מנגנון חלופי לסיכומים, סקיל סיכום חדש, ממשק חדש או אינדקס למסמכי עבודה. אין הבטחה לחיסכון בעלות או לשוויון איכות בלי מדידה.
- אין מחיקה, העברה או המרה של קבצים ורשומות בפרויקטים קיימים. אין מיגרציות, תאימות, קריאה סלחנית או תיקון של רשומות ישנות. פרויקטים שנוצרו לפני השינוי, כולל פרויקט הניסוי, לא ייפתחו בלקוח החדש, וזה מקובל. הכוונה לאי־כשירותם לעבודה ב־EditorLM עקב דחיית הרשומות, לא לחסימת פתיחת התיקייה ב־VS Code; לא מוסיפים חסימת פתיחה. הרשומות והקבצים נשמרים ללא שינוי, והבדיקות משתמשות בפרויקטים חדשים.
- שינוי החריגים להשמטת מסמכים במיון הוא ההצעה הנפרדת שכבר הוצגה; אינו נכלל בהסרת מנגנון הסיכומים.

## 3. בסיס טכני שנבדק

- `src/embedding/projectCorpus.ts` בונה את חומר ההטמעה מהטקסט הקנוני וממפת המיקומים; אינו צריך קובץ סיכום.
- `src/sources/sourceRegistry.ts` ו־`resources/project-shell/tools/registry_state.py` כוללים כיום סיכום שנבחר בתנאי ההשלמה. צריך להסיר את התלות בשני המימושים.
- `validSourceLifecycle` ב־`src/shared/sourceState.ts:64,73` דורש מספר תחומים מדויק ומפתחות `approvalRefs` מתוך התחומים המוגדרים. הסרת `summary` תפסול רשומות המכילות אותו; `parseSourceRegistry` דוחה אותן. זו תוצאה צפויה ומקובלת, ואין להתאים או לתקן אותן.
- דרישת התיאור כבר נאכפת ב־`registeredComplete`, בפרסום `complete: true` ובמחולל המפה ב־Python. יש לשמר אותה בהסרה ולבדוק תיאור חסר או ריק, לא לבנות מנגנון חדש.
- `gateway/skill-service/workflow/WORKFLOW.md` כבר כולל את המסלול “Create a document”. הוא מספיק לכל מסמך שהמשתמש מבקש; גם המשפט “User-facing evidence summaries belong here.” יימחק.
- מיון אינו תחום אישור בכלי: הסכמה ב־`src/mcp/server.ts:370` והתחומים ב־`src/shared/sourceState.ts` מאפשרים רק `extraction`, `completion`, `summary`, `embedding`. היקף המיון והתקדמותו נרשמים במסמך המיון לפי `Approved scope` וסימוני ההתקדמות; `referenceChecker.ts:89–107` קורא אותם ואינו רושם אישור. לכן משפט בחירת התחומים ב־Source Processing יישאר “A source-completion request selects completion.” אין להוסיף תחום או רישום `classification`.
- `src/sources/summaryPolicy.ts`, למרות שמו, מספק תיאור למקור תקנות בעל זהות חתומה. הפונקציה נשארת; הקובץ ייקרא `regulationsDescription.ts` והייבואים יעודכנו.

## 4. מפת השינויים

| רכיב וקבצים עיקריים | השינוי המתוכנן |
| --- | --- |
| `src/shared/sourceState.ts`; `resources/project-shell/tools/source_state.py` | להסיר את תחום `summary`, בחירתו, מצביו ומשימות התחזוקה שלו. להסיר שדות ופרמטרים המשמשים רק אותו, ובהם הקשרי סיכום; להשאיר אישורים ותחזוקה לתחומים האחרים. |
| `src/sources/sourceRegistry.ts`; `src/sources/sourceStatePublication.ts`; `resources/project-shell/tools/registry_state.py` | להסיר רישום, פרסום, חישוב עדכניות והשלמה של סיכומים; נתיבי `GENERAL_SUMMARY.md` ו־`contexts/<id>.md`; קישורי ומצבי הסיכום במפת הקורפוס. לשמר את תיאור המקור ואת תנאי המוכנות שאינם סיכום. |
| `src/sources/sourceIdentity.ts`; `src/sources/sourceRegistry.ts` | להסיר את שדה הרשומה `summaryDirectory`, את `sourceSummaryDirectory` ואת שימור תיקיית הסיכום בזיהוי/שינוי שם, לרבות השמות בשורות 164 ו־191 של `sourceIdentity.ts`. לשמר את זהות המקור, שיוך המקור ששמו השתנה, הטקסט, המיקומים וראיות הסקירה; אין שינוי כללי במנגנון הזהות. |
| `src/sources/summaryPolicy.ts` → `src/sources/regulationsDescription.ts` | שינוי שם בלבד, תוך שמירת `applyManagedSourceDescription` והזהות החתומה. לעדכן ייבואים ב־`basicProcessing.ts`, ב־`managedSourceIdentities.ts` ובבדיקות `regulationsProcessing`, `sourceCoverage`, `summaryWaiver`; לבדוק שאין ייבואים נוספים לשם הישן. |
| `src/tools/managedToolService.ts`; `src/mcp/server.ts` | להסיר מהחוזה הפעיל `summaryPaths`, `summarySelection`, `generalSummaryPath`, `summaryComplete`, `contextSummary` ושדות הקשר הייעודיים; להסיר את `summary` מתחומי האישור ואת הוראות ההמשך לסיכום. הכלי לעדכון רשומת מקור נשאר לתיאורים, אישורים, זהות ושדות נחוצים אחרים. |
| `src/sources/referenceChecker.ts`; `src/shared/markdownReferences.ts` | להסיר את המסלול המיוחד שמסיק מקור וגרסה מרישום סיכום פנימי ואת התחביר הייעודי שאין לו צרכן אחר. לשמר הפניות מלאות למקורות, גרסאות, קישורי מקור, עוגנים ובדיקות מסמכי העבודה. |
| `src/sources/canonicalTextReadiness.ts:17`; `src/sources/automaticSourceExtraction.ts:9` | למחוק מהערות הקוד את הסיכום כתחום מוכנות/בעלות; להשאיר את עצמאות מוכנות הטקסט מסקירה ומהשלמה ואת בעלות הסקירה וההטמעה. אין שינוי התנהגות בקבצים אלה מכוח תיקון ההערה. |
| `gateway/skill-service/skills/source-summary/`; `resources/project-shell/skills/stubs/source-summary/` | להסיר את סקיל סיכומי המקורות ואת מעטפת ההפעלה שלו מן המוצר. אין העתקה של תוכנם ל־Draft. |
| `gateway/skill-service/manifest.json`; `src/gateway/managedContentCompatibility.ts`; `src/project/projectAssets.ts` וצרכני הקטלוג | להסיר את פריט הסקיל ותלויותיו; לבדוק גילוי והתקנת נכסים אצל Codex, Claude Code ו־Copilot. לעדכן גרסאות תוכן ורצפות תאימות לפי החוזה החדש. |
| Workflow, Corpus, Source Processing, Draft, Embedding, Source Acquisition, Medical Evidence Classification וההפניות המשותפות | להסיר הפניות למנגנון הפנימי ולרענונו. שימוש בסיכום גלוי יישאר שימוש במסמך עבודה. להסיר קשרים הדדיים נסתרים בין המיון לסיכומי המקורות, בלי להסיר את תוכן המיון. |
| `AGENTS.md`; `CLAUDE.md`; `resources/project-shell/AGENTS.md`; `resources/project-shell/PROJECT_MAP.md` והמטא־נתונים המשווקים את היכולות | להסיר את המנגנון ואת כל האזכורים לסיכומים כלליים, לרבות דוגמאות וחריגי כתיבה. ב־`CLAUDE.md` להסיר גם דרישת סיכום מאומת ופטור לתקנות, בלי יישור כללי מול `AGENTS.md`. לשמר את כללי המקור, הכתיבה והפרטיות הכלליים ואת התוצרים הרפואיים המוגדרים. |

החריגים היחידים בהנחיות: התקצירים בתוך מסמך המיון הרפואי ו־`Medical summary` עם `medical.topic-summary`, לרבות אזכוריהם הרפואיים בסקילס אחרים; ומונחים טכניים שאינם סיכום מקור, כגון `detail: "summary"` ושדות חבילת הראיות. בקוד נשארים גם `htmlInventory.summaries`, `BasicProcessingSummary`, סיכומי שימוש/חיוב וממשק ו־`context_id` של סקירה חזותית. אזכור כללי לסיכום גלוי אינו עוד חריג מותר: גם ב־`CLAUDE.md:57,130` ובמקבילות ב־`AGENTS.md` תימחק המילה, תוך שמירת כללי הפרטיות והראיות הכלליים.

## 5. נוסחי ההנחיות — מחיקה או החלפה קצרה בלבד

כל שינוי בהנחיות הוא מחיקה או החלפה שאינה ארוכה מהמקור, למעט מספור טכני. אין להוסיף משפטים, להסביר שהמנגנון הוסר או להעביר את הוראותיו לסקיל אחר. השינויים המפורטים מאושרים; diff וספירת מילים יתועדו בבדיקת המימוש, ללא בקשת אישור נוספת.

### 5.1 החלפות מדויקות בשירות

הנתיבים יחסיים ל־`gateway/skill-service/`. המספרים מתייחסים לבסיס שנבדק ב־29.09.2026. כל טקסט שאינו מסומן נשאר, כולל תחילת וסוף הפסקה ב־Corpus:23, מסמכי `work/` ב־Draft:26, והבדיקות לציטוט מדויק ב־Draft:29.

| קובץ ושורה | לפני — הקטע לשינוי | אחרי |
| --- | --- | --- |
| `workflow/WORKFLOW.md:7` | ``continue completion, selected summaries and embedding`` | ``continue completion and embedding`` |
| `workflow/WORKFLOW.md:15` | ``agent review, summarization or completion`` | ``agent review or completion`` |
| `workflow/WORKFLOW.md:21` | ``User-facing evidence summaries belong here.`` | מחיקת המשפט |
| `workflow/WORKFLOW.md:22` | ``2. **Create internal (hidden) evidence summaries** — propose source selection, then use Source Summary and its returned `.editorlm/knowledge/` paths.`` | מחיקת השורה |
| `workflow/WORKFLOW.md:23` | ``3. **Organize a medical file**`` | ``2. **Organize a medical file**`` |
| `workflow/WORKFLOW.md:35` | ``Use normal file tools for Corpus Map and summaries.`` | ``Use normal file tools for Corpus Map.`` |
| `workflow/WORKFLOW.md:47` | ``Use current relevant summaries and links when sufficient.`` | מחיקת הקטע בלבד |
| `workflow/WORKFLOW.md:48` | ``Originals remain evidence; retain their references in reused summaries.`` | ``Originals remain evidence.`` |
| `skills/source-processing/SKILL.md:8` | ``Summaries belong to Source Summary;`` | מחיקת הקטע בלבד |
| `skills/source-processing/SKILL.md:14` | ``A source-completion request selects completion; record summary or classification work when the request also selects those outputs.`` | ``A source-completion request selects completion.`` |
| `skills/source-processing/SKILL.md:39` | ``Use Source Summary for an approved summary scope and Embedding for its selected scope`` | ``Use Embedding for its selected scope`` |
| `skills/corpus/SKILL.md:14` | ``canonical text, locations, and summaries.`` | ``canonical text and locations.`` |
| `skills/corpus/SKILL.md:23` | ``Its generated **Legend** defines source and selected-output states, stale artifacts, duplicates, waivers and page-scan meanings; read it with the entries. Use the map to select sources and navigate available canonical text, locations and current summaries.`` | ``Its generated **Legend** defines source states, stale artifacts, duplicates and page-scan meanings; read it with the entries. Use the map to select sources and navigate available canonical text and locations.`` |
| `skills/corpus/SKILL.md:28` | ``read the map and selected summary sections with normal file tools.`` | ``read the map with normal file tools.`` |
| `skills/corpus/SKILL.md:31` | ``such as a description, summary, approval, identity decision, or context summary`` | ``such as a description, approval or identity decision`` |
| `skills/corpus/SKILL.md:34` | ``summary policy,`` | מחיקת הקטע בלבד |
| `skills/draft/SKILL.md:22` | ``continue from current summaries or valid canonical text`` | ``continue from valid canonical text`` |
| `skills/draft/SKILL.md:24` | ``If a current, relevant summary exists, use its headings, content and links under Workflow's evidence-use rule.`` | מחיקת הקטע בלבד |
| `skills/draft/SKILL.md:25` | ``not every source or summary`` | ``not every source`` |
| `skills/draft/SKILL.md:29` | ``If a current, relevant summary exists, its supported facts and figures may be reused under Workflow's evidence-use rule.`` | מחיקת הקטע בלבד |
| `skills/embedding/SKILL.md:24` | ``Support claims from current source passages; if a current, relevant summary exists, use it under Workflow's evidence-use rule.`` | ``Support claims from current source passages.`` |
| `skills/source-acquisition/SKILL.md:22` | ``processing, summary and embedding`` | ``processing and embedding`` |
| `skills/medical-evidence-classification/SKILL.md:16` | ``If current source summaries exist, use their relevant content and links under Workflow's evidence-use rule.`` | מחיקת הקטע בלבד |
| `skills/medical-evidence-classification/SKILL.md:17` | ``- When source summarization is also selected, keep the detailed medical context in the classification document and link the source maps to it. Preserve existing source and context summaries.`` | מחיקת השורה |
| `skills/medical-evidence-classification/SKILL.md:27` | ``5. **Source summaries (hidden)** — for each available source summary, keep one hidden comment, `<!-- editorlm-source-summary: sources/<path> → ../.editorlm/knowledge/documents/<source-directory>/GENERAL_SUMMARY.md -->`, for agent navigation. The user sees original links in the document entries. Add the reciprocal link when updating a source summary within its approved scope.`` | מחיקת השורה |
| `skills/medical-evidence-classification/SKILL.md:66` | ``If source summarization is also selected, coordinate the two outputs within their recorded scopes.`` | מחיקת הקטע בלבד |
| `skills/medical-evidence-classification/SKILL.md:68` | ``using current source summaries when available,`` | מחיקת הקטע בלבד |
| `skills/medical-evidence-classification/references/topic-summary.md:35` | ``Check claims against originals where Workflow's summary-reuse rule requires it.`` | ``Check claims against originals.`` |
| `skills/medical-evidence-classification/references/topic-summary.md:36` | ``approved-source scope, source-summary comments or classification progress/completion markers`` | ``approved-source scope or classification progress/completion markers`` |
| `shared-references/source-references.md:5` | ``Source summaries carry line references and one version header only (Source Summary owns them).`` | מחיקת הקטע בלבד |
| `shared-references/source-references.md:7` | ``(from the summary header or source read)`` | ``(from the source read)`` |
| `shared-references/source-references.md:7` | `` A summary span such as `[L123-L145]` `` | `` A span such as `L123-L145` `` |
| `shared-references/source-references.md:8` | ``If it came from a summary, have the summary refreshed under Source Summary; if it came from a direct read, reread the current text; then derive the citation again.`` | ``Reread the current text, then derive the citation again.`` |
| `shared-references/source-references.md:21` | ``; internal source summaries are exempt.`` | ``.`` |
| `shared-references/resolve-unclear-sources.md:19` | ``or Source Summary`` | מחיקת הקטע בלבד |
| `skills/medical-committee-argument/SKILL.md:20` | ``When using medical classification or a summary`` | ``When using the medical classification or summary`` |

מחיקת Workflow:22 משאירה שתי אפשרויות; רק האפשרות הרפואית ממוספרת מחדש ל־2. מחיקת חלק 5 במבנה מסמך המיון משאירה חלקים 1–4, בלי לשנות את מספור פרקי הסקיל. תיקוני רווחים ופיסוק נלווים למחיקה בלבד. הסרת פטור בדיקת הקישורים ב־`source-references.md:21` נכללת במפורש; אין כאן הוראה כללית של “הפניות ללא מקור”.

Source Processing:14 אינו מאבד רישום מיון תקף: אין תחום `classification` בכלי, כמפורט בסעיף 3. אין להשתמש בנוסח החלופי “record classification”.

### 5.2 הנחיות מקומיות, תיאורי כלים ומחוללים

| מקום | שינוי ממוקד |
| --- | --- |
| `resources/project-shell/PROJECT_MAP.md:5` | “context for source processing and summaries” → “context for source processing”. שורה 25, על הסיכום הרפואי הגלוי, נשארת. |
| `src/mcp/server.ts:330` | להחליף את דוגמת הנתיב `.editorlm/knowledge/documents/source/GENERAL_SUMMARY.md` ב־`work/EVIDENCE_REVIEW.md`; להשאיר את דוגמת `work/PROJECT_BRIEF.md`. |
| `src/mcp/server.ts:295,296,313` | בתיאורי הסטטוס, הצעת ההטמעה והחיפוש למחוק “or summaries” / “and summaries” מצירופיהם עם סקירות ממתינות. מגבלות הסקירה נשארות. |
| `src/mcp/server.ts:332` | “Use when a current summary lacks needed detail or source verification is needed.” → “Use when detail or source verification is needed.” למחוק “Summary line references need no metadata lookup.” |
| `src/mcp/server.ts:340,342` | “refresh the summary or reading” → “refresh the reading”; “from the summary header or source read” → “from the source read”; “refreshing the relied-on summary or source reading” → “refreshing the source reading”. |
| `src/mcp/server.ts:343` | “a passage such as [L123-L145]” → “a passage such as L123-L145”. הדוגמה מציינת טווח שורות, לא הפניה ללא מקור. מספר המילים אינו משתנה. |
| `src/mcp/server.ts:349,444` | “Preserves the original and invalidates summaries.” → “Preserves the original.” בשורת הטקסט החזותי למחוק “and invalidates affected summaries”, ולשמור את יתר חובות הפרסום. |
| `src/mcp/server.ts:430` | “could change a summary or conclusion” → “could change the output”. אין מסלול או חריג סקירה ייעודי לסיכום. |
| `src/mcp/server.ts` — תיאור `editorlm_check_references` | למחוק “registered summary ranges,”, את ההפרדה מ־`## Source summaries`, את “available summaries,” ואת המשפט המתחיל “Store available source-summary paths”. לשמר את `Approved scope`, גרסאות המקור, סימוני ההתקדמות וכל יתר חובות המיון וההפניות. |
| תיאורי כלי הסטטוס והרישום | למחוק את הוראות רישום הסיכומים, פרסומם וחסימת ההשלמה, בהתאם לשדות שמוסרים בסעיף 4. לא להוסיף תיאור של מנגנון חלופי. |
| המקרא במחוללי `CORPUS_MAP.md` | למחוק ללא תחליף את נקודת “Summary selection” ב־`sourceRegistry.ts:264` וב־`registry_state.py:186`, ואת שדות בחירת הסיכום, קישוריו ומצבי סיכומי ההקשר בכל רשומת מפה. לשמר מצבי מקור, תיאור, כפילויות ומגבלות סקירה. `selected-output` מופיע בסקיל Corpus, לא במקרא המחולל. אין לערוך מפה של פרויקט ידנית. |
| `src/sources/canonicalTextReadiness.ts:17` | למחוק “summary,” מהערת העצמאות של מוכנות הטקסט; סקירה והשלמה נשארות. |
| `src/sources/automaticSourceExtraction.ts:9` | למחוק “summaries” מרשימת הבעלויות בהערה ולתקן פיסוק; סקירה והטמעה נשארות. |
| `CLAUDE.md:25,38,61,98` | להסיר סיכומים מתשתית המוצר, את הסיכום המשולב/הקשרי ואת מדיניות הפטור. לשמר “current canonical text, locations and a description” כדרישת השלמה. בשורה 61: “Context changes do not rebuild unchanged source text or vectors.” בשורה 98 למחוק את דרישת הסיכומים המאומתים והפטור, וכן “alongside source summarization”; להשאיר את יתר הטקסט. |
| `AGENTS.md:44,56,138,140,148`; `CLAUDE.md:45,57,128,130,138` | למחוק “summaries,” מרשימות פרטיות ומחריגי עריכה; “summaries and semantic results are navigation aids” → “semantic results are navigation aids”; למחוק “**summarization**,” מרשימת הפעולות. ההוראות הכלליות נשארות, בלי לייחד סיכומים. |
| `AGENTS.md:37,104` | “During summarization or later work” → “During later work”; “before reviews or summaries finish” → “before reviews finish”. לשמר באותן פסקאות הוראות אחרות, לרבות ההוראות הרפואיות המותרות. |
| מעטפות ומדריכי פרויקט נוספים | להשלים את אותן מחיקות במקום שנוסח מקביל נוצר או נמסר לסוכן; לכל קובץ להציג diff וספירה. אין סנכרון כללי של `CLAUDE.md` מול `AGENTS.md`, ואין לכתוב משפט חלופי המסביר שסיכום הוא מסמך רגיל. |

### 5.3 ספירת מילים ובדיקת ה־diff

הספירה חושבה על הקבצים המלאים ועל יישום ההחלפות בזיכרון בלבד — לא נערכו קובצי סקילס. “מילה” היא רצף שאינו רווח, כלומר `\S+`, כולל Markdown ומטא־נתונים. הטבלה מתייחסת לעשרת קובצי השירות שבסעיף 5.1, לא להסרת סקיל Source Summary כולו ולא לשינויי הקוד.

| קובץ | לפני | אחרי ההחלפות המוצעות | הפרש |
| --- | ---: | ---: | ---: |
| `workflow/WORKFLOW.md` | 1135 | 1092 | -43 |
| `skills/source-processing/SKILL.md` | 722 | 697 | -25 |
| `skills/corpus/SKILL.md` | 521 | 506 | -15 |
| `skills/draft/SKILL.md` | 802 | 763 | -39 |
| `skills/embedding/SKILL.md` | 477 | 465 | -12 |
| `skills/source-acquisition/SKILL.md` | 432 | 431 | -1 |
| `skills/medical-evidence-classification/SKILL.md` | 1112 | 1003 | -109 |
| `skills/medical-evidence-classification/references/topic-summary.md` | 579 | 571 | -8 |
| `shared-references/source-references.md` | 523 | 480 | -43 |
| `shared-references/resolve-unclear-sources.md` | 490 | 487 | -3 |
| **סך הכול** | **6793** | **6495** | **-298** |

לפני המימוש יש לוודא שטקסט הבסיס לא השתנה ולהפיק את ה־diff והספירה מחדש. יש לצרף ספירה גם לכל קובץ הנחיות נוסף שמשתנה בסעיף 5.2; כל קובץ מתקצר או נשאר באותו אורך. אין להשתמש בירידה הכוללת כדי להצדיק הארכה בקובץ אחר. שינויי הלוגיקה, הסכמות והגרסאות מוצגים בנפרד, לא מעורבבים ב־diff של נוסחי הסקילס.

סיכום ארוך נשאר מסמך העבודה המבוקש בלבד, ללא קובצי ביניים או מרשם התקדמות חדש. אפשר לכתוב בהדרגה ולהשתמש ברישום העבודה הקיים; אין להציג סיכום חלקי כמלא.

## 6. סדר המימוש לאחר אישור

1. לבצע commit של התוכנית המאושרת והתיעוד הנלווה לפני שינויי המוצר; להשלים את מיפוי הצרכנים ולממש יחד את חוזה הקוד, הכלים וההנחיות שאושרו, ללא אישור diff נוסף.
2. להסיר את מצב הסיכום ואת תלות ההשלמה ב־TypeScript וב־Python, ואז להתאים את הכלים, הסטטוסים, מפת הקורפוס ובודק ההפניות.
3. להסיר את סקיל Source Summary ולצמצם את ההנחיות, המעטפות והקטלוג באותה חבילת שינוי. לא להפיץ שירות חדש שמורה ללקוח לבצע חוזה ישן או להפך.
4. לעדכן בדיקות ו־fixtures ולהריץ קבלה בפרויקט בדיקה ייעודי חדש. לא להריץ את ההסרה על פרויקט הניסוי הקיים.
5. לאחר אימות, לעדכן את ספר הפרויקט בשתי השפות, בעיקר פרקים 1–6, 8, 10–12; לעדכן את אינדקס התיעוד ולארכב את התוכנית. בעת הארכוב לעדכן גם את `Docs/Corrections/00_Repair_Overview.md` ואת הקישורים לתוכנית. להתאים גם את התוכנית הפתוחה 11, המבטיחה כיום שימור `summaryPaths`, בלי לממש את שינויי הפלט שלה כחלק מעבודה זו. תוכניות היסטוריות בארכיון נשארות היסטוריה.
6. להכין הפצה מתואמת לפי סעיף 8. אין פריסה, התקנה או פרסום מכוח עצם יצירת התוכנית.

## 7. בדיקות קבלה

| תרחיש | תוצאה נדרשת |
| --- | --- |
| עיבוד מקור בלבד | טקסט, מיקומים ובדיקות כנדרש; קיים תיאור קצר ולא ריק. בלי תיאור אין השלמה, גם אם הטקסט והסקירות מוכנים, בשני המימושים. אין סיכום, רישום סיכום או משימת סיכום. |
| מיון רפואי בלבד | מסמך מיון עם רשומות נפרדות לפי הכללים הקיימים; אין `GENERAL_SUMMARY.md`, סיכומי הקשר או סיכום רפואי נוסף. |
| טיעון/תביעה ישירים | רק המסמך המבוקש; אין סיכום או תוכנית מקדימים שנוצרו מעצמם. |
| סיכום של מקור אחד או כמה מקורות | רק תוצרי `work/` שהמשתמש ביקש, עם הפניות וגרסאות רגילות. אין קריאת כלי לרישום הסיכום ואין צורך בסקיל שהוסר. |
| מיון וסיכום משולב שנבחרו יחד | שני התוצרים הגלויים בלבד; אין עותקי סיכום פנימיים. |
| סיכום ארוך והמשך לאחר הפסקה | ממשיכים במסמך המבוקש, שומרים רציפות והפניות, ואין טענת כיסוי מלא לפני שנבדק. |
| שינוי טקסט קנוני | מצבי העיבוד/ההטמעה והפניות ישנות משקפים את השינוי; אין יצירת סיכום או שכתוב אוטומטי של מסמך עבודה. |
| OCR/סקירה שטרם הושלמו | חובות הסקירה אינן נעלמות. כשירות הטקסט להטמעה נשארת נפרדת מהשלמת העיבוד, לפי החוזה הקיים. |
| חיפוש וציטוטים | ההטמעה נשענת על אותו טקסט ואותם מיקומים; `work/` מחוץ לאינדקס. קישורי מקור, סייגים והבחנה בין ניווט לראיה נשמרים. |
| מסירת הנחיות | הסקיל שהוסר אינו בקטלוג/מעטפות חדשות. אין אזכור לסיכומים בהנחיות, מלבד החריגים הרפואיים ומונחים טכניים שאינם סיכום מקור. חיפוש `summar` מכוסה ברשימת כל התוצאות שנותרו והנימוק לכל אחת. לבדוק גם את ההנחיות שנמסרות בפועל לשלושת המארחים; הטקסט נמסר בשלמותו ואינו ארוך מהבסיס. |

בדיקות ממוקדות תחת `test/`: `sourceState`, `sourceRegistry`, `sourceRegistryState`, `sourceCoverage`, `referenceChecker`, `embeddingService`, `mcpStage8`, `projectWorkflow`, `modularProject`, `managedContentCompatibility`, `notebookWorkflow`, `pdfSourceInventory`, `xlsxSourceInventory`, `visualSourceContract`, `regulationsProcessing`, `copilotSharedAssets`, `agentHostBaseline`, `projectIdentity`. בשינוי שם של מקור בחוזה החדש לבדוק ששמירת זהותו, המיקומים וראיות הסקירה אינה תלויה בתיקיית סיכום. לבדוק גם שימושים עקיפים בעזרי בדיקה, לא רק הופעות מילוליות של שדות הסיכום.

נתוני בדיקה: לעדכן את `test/fixtures/agentHostBaseline.json`, את `test/fixtures/hebrewWorkFilenamesGuidance.json` ואת `test/projectFixture.ts`. להסיר את `test/summaryFixture.ts` לאחר הסרת צרכניו. בשירות לעדכן את `gateway/skill-service/test_skill_store.py`, את רשימות הסקילס ואת ציפיות התוכן בהתאם לשינוי המאושר; לא לערוך את עותקי ההנחיות ההיסטוריים בארכיון כדי לגרום לבדיקה לעבור.

את `summaryWaiver.test.ts` אין למחוק בשלמותו: בדיקות הזהות החתומה, תיאור התקנות ושמירת נתונים עדיין נחוצות. להסיר רק בדיקות של ההתנהגות שבוטלה, ולהוסיף בדיקות של החוזה החדש; אין בדיקות מיגרציה.

### סקריפטים ידניים — החלטה לכל קובץ

הנתיבים בטבלה יחסיים ל־`test/`. אלו החלטות למימוש; אף סקריפט לא הורץ או נמחק במסגרת עדכון התוכנית. דוחות ותוצרי ניסויים קודמים נשמרים.

| קובץ | החלטה |
| --- | --- |
| `run07LeanSummaryAcceptance.cjs` | להסיר: בוחן יצירה ורישום של סיכומים פנימיים ושימוש בהם בלי קריאת מקור. |
| `run07SummaryNotationTrial.cjs` | להסיר: ניסוי בסימון הפניות של סיכומים פנימיים הרשומים במנגנון שמוסר. |
| `run07LinkAnchorTrial.cjs` | להסיר: הניסוי נשען על פרסום סיכומים פנימיים; בדיקות קישורי המקור והעוגנים הכלליות נשארות בבודק ההפניות. |
| `docx_pipeline_probe.cjs` | לעדכן: להסיר יצירה ורישום של סיכום כתנאי להשלמה; לשמר בדיקות מבנה, תמונות וכיסוי. |
| `pdf_pipeline_probe.cjs` | לעדכן: להשלים באמצעות טקסט, תיאור ובדיקות, בלי סיכום; לשמר OCR, מיקומים וכיסוי חזותי. |
| `xlsx_pipeline_probe.cjs` | לעדכן: להסיר סיכום פנימי; לשמר ערכים, תרשימים, סקירות והפניות. |
| `linked_image_pipeline_probe.cjs` | לשמר: אין שימוש ישיר במנגנון הסיכום; לבדוק שפועל עם `projectFixture` המעודכן. |
| `prepare06BehaviorAcceptance.cjs` | לעדכן: הכנת המקורות ללא סיכום פנימי, ושמירת תרחישי ההתנהגות שעדיין רלוונטיים. |
| `prepare06FreshMedicalAcceptance.cjs` | לשמר ולעדכן ציפיות/נוסח אם נדרש: מעתיק מקורות ונושא לפרויקט חדש, לא רשומות ישנות. |
| `prepare06PrivateMedicalAcceptance.cjs` | לעדכן: צילום העיבוד המועתק חייב להיווצר בחוזה החדש; אין הסבת צילום ישן. להתאים את בקשת המיון כך שלא תאשר בטעות תוצר סיכום נוסף. |
| `prepareAutomaticParsingConversationAcceptance.cjs` | לעדכן: להסיר תחזוקת סיכומים וציפיותיה; לשמר תרחישי אישורים, סקירה ומסמכי עבודה שלא משתנים אוטומטית. |
| `prepareAutomaticParsingPolicyAcceptance.cjs` | לעדכן: להסיר תרחישי ויתור על סיכום; לשמר בדיקת הפניות למקורות שהוחלפו/נמחקו ולהתאים את סקריפט ההכנה התלוי. |
| `prepareAutomaticParsingQueueAcceptance.cjs` | לשמר: בדיקת תור ההמרה אינה צרכן של מנגנון הסיכומים. |

### שער מכני לאיתור שרידים

לאחר המימוש, החיפוש הבא לא יחזיר תוצאות, למעט חריגים מנומקים ומפורטים בדוח האימות עם קובץ, מיקום וסיבה. בדיקות של דחיית שם/שדה שהוסר עשויות להצדיק חריג; נתיב פעיל למנגנון הישן אינו חריג קביל.

```powershell
rg -n 'GENERAL_SUMMARY|summaryPaths|summarySelection|summaryDirectory|contextSummary|summaryComplete|generalSummaryPath|selectedSummaryApprovals|source-summary' src gateway resources test
```

להשלים גם חיפוש `contextSummaries`, `sourceSummaryDirectory`, `summary_approvals`, `selected_summary_approvals`, `summaryPublication` ו־`summaryPolicy`, ובדיקת שמות קבצים: שינוי שם `summaryPolicy.ts` והייבואים נבדק בנפרד, משום שהביטויים בחיפוש הראשי אינם תופסים אותו. אין להסתיר שרידים באמצעות שינוי איות או פיצול מחרוזות. הופעות היסטוריות ב־`Docs/Archive/` אינן חלק מהשער.

### שער ניסוח — כל הופעה שנותרה מוסברת

לאחר העריכה להריץ חיפוש רחב בהנחיות, במעטפות, בקטלוג ובמקורות ההנחיות שנוצרות, נוסף לשער המזהים הטכניים:

```powershell
rg -n -i 'summar' AGENTS.md CLAUDE.md gateway/skill-service/workflow gateway/skill-service/skills gateway/skill-service/shared-references gateway/skill-service/manifest.json resources/project-shell/AGENTS.md resources/project-shell/PROJECT_MAP.md resources/project-shell/skills src/mcp/server.ts src/project/projectAssets.ts src/core/projectSettings.ts src/core/workDocumentPaths.ts
```

דוח האימות יכלול כל תוצאה שנותרה: קובץ, שורה, הנוסח והנימוק — תוצר רפואי מוגדר או משמעות טכנית שאינה סיכום מקור. אין החרגה גורפת לקובץ רפואי, ואין חריג לסיכום כללי גלוי, לרשימת דוגמאות או לכלל פרטיות שמונה סיכומים בנפרד. לחזור על הבדיקה גם בהנחיות המותקנות והנמסרות למארחים, ולבדוק שאין ניסוח מקביל בעברית שמחזיר את ההבחנה. התוכנית ודוחות האימות עצמם אינם הנחיות לסוכן בפרויקט ואינם חלק מהשער.

להריץ `npm test` ואת בדיקות שירות הסקילס בסביבה הקיימת. בדיקה חיה תתעד קריאות כלים, קבצים שנוצרו, כיסוי, הפניות, זמן ושימוש; אין להסיק איכות מספירת קבצים או הצלחת בדיקות מבניות בלבד. הרצות בתשלום או פעולות חיצוניות דורשות את האישור המתאים.

## 8. תנאי סיום והפצה

המימוש ייחשב מוכן רק כשאין נתיב פעיל ליצירה, רישום או תחזוקה של סיכומי מקור פנימיים, כל בדיקות הקבלה הרלוונטיות עברו, ומנגנוני המקור והחיפוש שנשארו לא נפגעו. דוח האימות יבדיל בין בדיקות אוטומטיות, בדיקות התנהגות סוכן ובדיקות פלטפורמה שלא בוצעו.

לאחר אישור ההפצה: לעדכן את גרסת הלקוח וגרסאות ההנחיות המתאימות, לבנות Windows ו־macOS יחד באמצעות `npm run package:release` מאותו VSIX, ולהשלים אימות חי לפני קידום/פרסום באמצעות מסלול `publish:installers` הקיים. לשמור את הסט המפורסם עד קידום המועמד, לא לטעון לאימות Mac ללא בדיקה מקורית, ולבצע commit של שינויי המקור והתיעוד לאחר ההפצה. אי־תאימות של רשומות ישנות היא החלטה מאושרת לפי סעיף 2, אינה חסם הפצה ואינה מטופלת באמצעות המרה, איפוס או תיקון.
