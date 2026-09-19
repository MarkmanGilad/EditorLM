# הצעות לשיפור הסקילס של EditorLM

תאריך הבדיקה והעדכון: 20.09.2026. **הצעות בלבד — עודכן מסמך זה בלבד; לא שונו סקילס, קוד או מעטפות.**

## היקף הבדיקה וספירת המילים

נבדקו כל **16 גופי הסקילס** הרשומים בקטלוג המקומי, גרסה `146`, וכל **14 קובצי ה־references** שלהם — **30 קובצי הנחיות**, שכל אחד מהם מוצג בשורה עם ספירת מילים, הצעות וקישור בטבלה מאוחדת לפי סקיל. קובצי ה־references הם חלק מהסקילס מבחינת היקף הסקירה. מעטפות ההפצה תחת `resources/project-shell/skills/stubs`, וכן `WORKFLOW.md` ו־`TOOL_GUIDE.md`, נבדקו לצורך התאמה בין הוראות המוצר. ההנחיות המשמשות בפרויקט המשתמש מרוכזות בסעיפים א1–א2; מסמכי הפיתוח וקטלוג השירות הופרדו לסעיף ו. העותקים המקומיים תחת `.agents`, סקילס הפיתוח עצמם וטיוטות `Claude outputs` אינם נכללים בממצאים למימוש.

הבדיקה מתייחסת לקבצים המקומיים כפי שהם בזמן הבדיקה, בנקודת הבדיקה `01df69e`; היא אינה קובעת שאלה הגרסאות המותקנות או המפורסמות בשירות. בבדיקה החוזרת Source Processing הוא בגרסה `1.0.106`, והיקפו עם נספחים הוא 9,621 מילים. הספירה והשיוך לנספחים נבדקו מחדש מול הקבצים הנוכחיים; הערך הקודם הוסר כדי שלא יתפרש כספירה עדכנית. זו סקירת תוכן והנחיות, עם קריאה ממוקדת של קוד בודק ההפניות; לא הורצו בדיקות התנהגות או אימות משפטי.

**איתור ממצא לפני מימוש:** מספרי השורות מתייחסים לבדיקה זו בלבד. יש לאתר את כותרת הסעיף ואת הביטוי המצוטט, לקרוא את ההקשר הנוכחי ולוודא שהממצא עדיין קיים. אם הטקסט השתנה, אין להחיל את ההצעה לפי מספר שורה בלבד. אם קיימים שינויים פתוחים באותם קבצים בעת המימוש, מומלץ לתאם עמם קיצור ואיחוד רחבים ולבדוק מחדש לאחר שילובם; זו המלצת סדר עבודה, לא אישור לשנות סקילס או לבצע commit.

**שיטת הספירה:** יחידה המופרדת ברווח או בירידת שורה נספרת אם יש בה לפחות אות או ספרה. הספירה כוללת כותרות, תיאור הסקיל, שמות כלים ודוגמאות; סימני Markdown העומדים לבדם אינם נספרים. זו ספירת מילים טכנית אחידה, לא ספירת טוקנים. עמודת „כולל נספחים” כוללת את הקבצים המצורפים בפועל לפי מבנה התיקיות ו־`includedReferences` בקטלוג, פעם אחת לכל קובץ בתוך אותו סקיל. היא אינה כוללת את מעטפת ההגנה של השירות, כותרות שהשרת מוסיף, ההנחיות הכלליות או סקילס אחרים שייטענו בקריאה נפרדת.

ההצעות מסומנות כך: **תיקון** — סתירה או הפניה שגויה שנמצאה; **הבהרה** — ניסוח שעלול להוביל לפעולה לא נכונה; **קיצור** — הסרת כפילות או ארגון מחדש תוך שמירת הכללים. נושאים התלויים בסכמה, במדיניות או בהנחיה חדשה הופרדו לסעיף ד, **דורש החלטה או אימות טכני**, ואינם חלק מרשימת תיקוני הניסוח. אין לבחור מדיניות חדשה במסגרת עריכה לשונית.

הקישורים לקבצים הם נתיבים יחסיים למיקום מסמך זה בתוך המאגר, הן בטבלאות והן בגוף המסמך. הם אינם תלויים בשם המשתמש או במיקום המאגר במחשב; פתיחה בפועל עדיין תלויה בתמיכת המציג בקישורים מקומיים.

## א1. סקילס ו־references — טבלה מאוחדת לפי סקיל

עמודת הסקיל היא הימנית ביותר. כל סקיל מופיע בשם עברי מודגש, ושמו הטכני באנגלית בשורה נפרדת. מיד מתחתיו ה־references המצורפים אליו, בהזחה ובסימון מפורש „נספח” עם מספור משני (למשל 2.1 שייך לסקיל 2). נספח משותף מופיע תחת כל סקיל שטוען אותו ומסומן כמשותף; זהו אותו קובץ, לא עותק נוסף. גם Handwriting Transcription מוצג כנספח במקומות שבהם הוא מצורף כ־reference, לצד שורת הסקיל העצמאית שלו.

עמודת „מילים בקובץ” מציגה את גודל הגוף או הנספח בשורה הנוכחית. „כולל נספחים” מופיעה רק בשורת הסקיל, והיא סכום הגוף וכל שורות המשנה שלו. אין לסכום נספח משותף שוב כדי לחשב את מספר הקבצים הייחודיים: נבדקו 16 גופי סקילס ו־14 קובצי references ייחודיים.

<style>
.editorlm-review-table, .editorlm-review-table table { direction: rtl; }
.editorlm-review-table th, .editorlm-review-table td { text-align: right !important; }
.editorlm-review-table code { direction: ltr; unicode-bidi: isolate; display: inline-block; max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
</style>

<div class="editorlm-review-table editorlm-skill-table" dir="rtl">
<table dir="rtl" style="direction:rtl;text-align:right;width:100%;border-collapse:collapse;table-layout:fixed;color:#172033;background:#fff;">
<colgroup><col style="width:30%"><col style="width:10%"><col style="width:10%"><col style="width:40%"><col style="width:10%"></colgroup>
<thead><tr><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">הסקיל והנספחים שלו</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">מילים בקובץ</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">כולל נספחים</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">הצעות לשיפור ומיקום</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">פתיחה מהירה</th></tr></thead>
<tbody>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏1. הגדרת נושא הפרויקט</strong><br><code>editorlm-project-subject</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>190</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>190</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לתקן את נתיב התוכנית; לברר את מעמד מסלול ההגדרה מתוך מסמך שתואר בתיעוד הארכיוני.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/project-subject/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏2. עיבוד מקורות</strong><br><code>editorlm-source-processing</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,710</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>9,621</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להתאים ב־Visual Sources את המשפט הקושר הטמעה להשלמת עיבוד לכלל ההיקף הקיים; לרכז כללי סקירה חוזרים.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.1: מקורות הניתנים להמרה<br><code>convertible-sources.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">998</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>ארגון:</strong> פרק Create the combined summary מכיל בעיקר טיפול בפערי כיסוי; לפצל אותו לבדיקת כיסוי ולסיכום. <strong>קיצור:</strong> לרכז כללי פרסום וגרסה ולהפנות לנספחי הפורמט. שם כלי המצב בפתיחת הקובץ נבדק מחדש ונמצא תקין; אין ממצא לתיקון שמו.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/convertible-sources.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.2: מפת המקורות ועדכון רשומות<br><code>corpus-map.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">1,817</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>תיקון ניסוח:</strong> ב־Update one source לשנות את הכותרת <code>Allowed fields</code> כך שלא תציג את שדות הסיכום כרשימה מלאה של כל שדות הכלי. <strong>הבהרה:</strong> ב־Tool fields להתנות המשך ממצב <code>registered</code> בזמינות טקסט קנוני. <strong>קיצור:</strong> להעביר את פסקת חידוש ההקשרים שבסוף אל Additional approved context, ולרכז כללי גרסה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/corpus-map.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.3: מקורות Word<br><code>docx-sources.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">862</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> בפרקי Publish, Writer&#39;s selected view ו־Finish, לרכז את כללי שמירת הראיות, אי־שינוי המקור ורענון טקסט וסיכום. לשמור כאן את ההבדלים של Word: מיקום לוגי מול עמוד נגזר, התאמת מופע, שדות שמורים ו־Fallback. אין להפוך שינוי סביבת רינדור לביטול אוטומטי של סקירה קיימת.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/docx-sources.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.4: מחברות קוד<br><code>notebook-sources.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">223</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>ארגון:</strong> לחלק לכותרות חילוץ ללא הרצה, תמונות ופלטים קטועים, ורכישת Colab. <strong>הבהרה:</strong> להצמיד את רענון ההטמעה בסוף טיפול בפלט קטוע להיקף שכבר נבחר, כפי שמורה המדיניות המשותפת. לשמור את ההבחנה בין תוכן שנשמר במחברת לתוכן שלא קיים ואסור לשחזר בהשערה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/notebook-sources.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.5: מקורות מצגות<br><code>pptx-sources.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">187</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור קל:</strong> לאחד את אזהרות נאמנות הרינדור שבסעיפים על Impress ועל צפייה בשקופית. לשמור הנחיות מובחנות לשקופיות מוסתרות, רכיבים חזותיים ומגבלות מדיה. הקובץ כבר ממוקד; אין צורך להרחיבו למסלול הפקת מצגת חדשה. נושא הפקת PPTX ב־Finalize מופיע בנפרד בסעיף ד2.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/pptx-sources.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.6: מקורות חזותיים<br><code>visual-sources.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">2,107</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>תיקון:</strong> ב־Slide and cell assets, הביטוי <code>embedding follows processing completion</code> סותר הטמעה מוקדמת בהיקף נבחר; להפנות לכלל ההטמעה הקיים. <strong>ארגון וקיצור:</strong> להפריד בין תמלול חובה, תמונה עצמאית והצעה אופציונלית; לאחד את פירוט PDF שחוזר במדריך הכלים וב־Resolve. לשמר את המסלולים הנפרדים לפרסום OCR, תמונות ו־coverage.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/visual-sources.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.7: מקורות גיליונות<br><code>xlsx-sources.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">398</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>ארגון:</strong> לפצל את הפסקה הראשונה לכותרות מלאי, צפייה, מיפוי מופע ופרסום; להפריד את מגבלות Calc מכללי הראיות השמורות. <strong>קיצור:</strong> לרכז עם DOCX את כללי ראיה חסרה ושימוש חוזר, במקום להחזיק פסקאות זהות. לשמר בדיקות נוסחאות, גיליונות מוסתרים והבחנה בין ערך שמור לחישוב עדכני.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/xlsx-sources.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.8: תמלול כתב יד<br><code>editorlm-handwriting-transcription</code><br>סקיל משותף המצורף כנספח</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">349</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד הוראות בדיקה חוזרות ולהבחין בין קריאה ממוקדת לפרסום עמוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/handwriting-transcription/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 2.9: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏3. מפת המקורות</strong><br><code>editorlm-corpus</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>294</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>2,111</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להתנות דרישת סיכום במדיניות המקור ולדייק רשימת שדות.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/corpus/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 3.1: מפת המקורות ועדכון רשומות<br><code>corpus-map.md</code><br>נספח משותף מ־<code>source-processing</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">1,817</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>תיקון ניסוח:</strong> ב־Update one source לשנות את הכותרת <code>Allowed fields</code> כך שלא תציג את שדות הסיכום כרשימה מלאה של כל שדות הכלי. <strong>הבהרה:</strong> ב־Tool fields להתנות המשך ממצב <code>registered</code> בזמינות טקסט קנוני. <strong>קיצור:</strong> להעביר את פסקת חידוש ההקשרים שבסוף אל Additional approved context, ולרכז כללי גרסה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/source-processing/references/corpus-map.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏4. השלמת מקורות לא ברורים</strong><br><code>editorlm-resolve-unclear-sources</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>971</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,320</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להסיר חסימת הטמעה גורפת שסותרת שימוש בטקסט תקף.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 4.1: תמלול כתב יד<br><code>editorlm-handwriting-transcription</code><br>סקיל משותף המצורף כנספח</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">349</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד הוראות בדיקה חוזרות ולהבחין בין קריאה ממוקדת לפרסום עמוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/handwriting-transcription/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏5. תמלול כתב יד</strong><br><code>editorlm-handwriting-transcription</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>349</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>349</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד הוראות בדיקה חוזרות ולהבחין בין קריאה ממוקדת לפרסום עמוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/handwriting-transcription/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏6. הטמעה וחיפוש סמנטי</strong><br><code>editorlm-embedding</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>745</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>745</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לחדד בחירת היקף מול אישור שימוש, ולהפריד תחזוקה מביצוע חד־פעמי.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/embedding/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏7. בדיקת פערי ראיות</strong><br><code>editorlm-evidence-review</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>294</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,547</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להבחין בין תשובה בצ׳אט למסמך ולהבהיר את גבול הסיווג הרפואי.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/evidence-review/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 7.1: שאלות משפטיות ונכות<br><code>legal-and-disability.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">283</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>הבהרה:</strong> להצמיד ל־<code>use medical-evidence-classification first</code> את תנאי ההיקף הרפואי המאושר; בקשת בירור אינה מרחיבה אותו. להחליף ניסוח של קישור למזהה טכני בהפניה לכלל הקיים: תווית סעיף קריאה, עם מזהה שמור במטא־נתונים.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/evidence-review/references/legal-and-disability.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 7.2: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏8. תכנון</strong><br><code>editorlm-plan</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>229</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,199</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד את חריג המתווה המצומצם עם הוראת יצירת התוכנית.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/plan/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 8.1: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏9. כתיבה ועריכה</strong><br><code>editorlm-draft</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>363</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,567</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להפריד כתיבה חדשה, תיקון ממוקד ועריכה רחבה; לאחד כללי הפניות.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 9.1: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 9.2: HTML והדפסה בעברית<br><code>hebrew-html.md</code><br>נספח משותף מ־<code>finalize</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">234</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>ארגון:</strong> להפריד בכותרות בין תצוגת Markdown והדפסה, הפקת HTML/PDF ואימות תוצר קיים. <strong>קיצור:</strong> להפנות לכלל המסירה המשותף. לשמר את בלוק ה־CSS והבדיקות הנדרשות; קוד העיצוב אינו כפילות לשונית שיש למחוק.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/finalize/references/hebrew-html.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏10. סקירה ואימות</strong><br><code>editorlm-review</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>437</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,756</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">למנוע בקשת אישור חוזרת כאשר התיקון כבר הוזמן ואושר.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/review/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 10.1: תמלול כתב יד<br><code>editorlm-handwriting-transcription</code><br>סקיל משותף המצורף כנספח</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">349</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד הוראות בדיקה חוזרות ולהבחין בין קריאה ממוקדת לפרסום עמוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/handwriting-transcription/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 10.2: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏11. הפקת תוצר</strong><br><code>editorlm-finalize</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>496</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>2,541</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד הוראות יצירה ואימות ולהבהיר בחירת תבנית ופתיחת תוצר.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/finalize/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 11.1: תבניות Word<br><code>docx-templates.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">672</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>הבהרה:</strong> בפרק Choose להציג סדר ברור בין תבנית מפורשת, ברירת מחדל עברית ותבנית מתאימה יחידה, בלי לשנות את סדר העדיפות המאושר. <strong>קיצור:</strong> להפנות לכלל המסירה המשותף, ולהשאיר כאן בחירת תבנית, שימור עיצוב, <code>open_in</code> ואימות מול התבנית.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/finalize/references/docx-templates.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 11.2: Word בעברית<br><code>hebrew-docx.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">169</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> להסיר את החזרה על תנאי יצירת <code>.delivery.md</code> באמצעות הפניה לנספח ההפניות; לאחד את האיסור על הפעלת מודולים פנימיים עם DOCX Templates. לשמור כאן את הדרישות הייחודיות: כיווניות, שפה ורשימות טבעיות לפי התבנית. הקובץ כבר קצר; אין הצדקה לקיצור בכוח.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/finalize/references/hebrew-docx.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 11.3: HTML והדפסה בעברית<br><code>hebrew-html.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">234</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>ארגון:</strong> להפריד בכותרות בין תצוגת Markdown והדפסה, הפקת HTML/PDF ואימות תוצר קיים. <strong>קיצור:</strong> להפנות לכלל המסירה המשותף. לשמר את בלוק ה־CSS והבדיקות הנדרשות; קוד העיצוב אינו כפילות לשונית שיש למחוק.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/finalize/references/hebrew-html.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 11.4: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏12. מחקר במקורות</strong><br><code>editorlm-research</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>305</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,275</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לאחד הוראות אישור; שאלות מעמד חומר חיצוני ומיקומו הופרדו להחלטה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/research/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 12.1: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏13. תיק ראיות ב־PDF</strong><br><code>editorlm-evidence-packet</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>316</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,024</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להסיר ניסוח רפואי מחייב מסקיל כללי ולהפריד רשימת עמודים מבדיקתה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/evidence-packet/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 13.1: סכמה לבחירת עמודי ראיות<br><code>selection-schema.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">708</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> בפרקים Approved page selection ו־Document records לאחד חזרות על עמוד משותף, טווחים חופפים ואיסור הוספת מופעים; לשמור את דוגמת החפיפה. <strong>הבהרה:</strong> בניסוח בלבד, להבחין בין קבוצה כללית לקבוצה רפואית לפי ליקוי. אין לשנות שדות כגון <code>summaryBasis</code>, גבולות מסמכים או דרישות הבונה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/evidence-packet/references/selection-schema.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏14. סיווג ראיות רפואיות</strong><br><code>editorlm-medical-evidence-classification</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,470</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>3,180</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">להבחין בין בדיקת כיסוי לבין חסימת כתיבה ולרכז כללי תיעוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/medical-evidence-classification/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 14.1: ספר הליקויים<br><code>impairment-schedule.md</code><br>נספח של הסקיל</div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">740</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז את הוראות מינימום מונחי החיפוש, איסור פרטי מטופל ואימות <code>provision_id</code>, החוזרות ב־Semantic fallback ובהמשך הקובץ. להשאיר כאן את חוזה הקישור והמטא־נתונים ולהפנות אליו מהסקיל הראשי. לשמור את ההבחנה בין ניווט מובנה, נוסח מקור ותחולה משפטית.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/medical-evidence-classification/references/impairment-schedule.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 14.2: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏15. טיעון לוועדה רפואית</strong><br><code>editorlm-medical-committee-argument</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>585</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>1,555</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לחדד תנאי מוכנות ואישור נספחים; שאלת התחולה המשפטית הופרדה להחלטה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/medical-committee-argument/SKILL.md">פתיחת הסקיל</a></td>
</tr>
<tr class="skill-reference">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;background:#f7f9fc;"><div dir="rtl" style="direction:rtl;text-align:right;margin-right:24px;padding-right:12px;border-right:3px solid #90a9c2;">נספח 15.1: הפניות במקורות ומסירה<br><code>source-references.md</code><br>נספח משותף מ־<code>draft</code></div></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">970</td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;">—</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לרכז ב־Finalize שבקובץ זה את כלל <code>.delivery.md</code> ואת ההבחנה בין יצירה לאימות מסמך קיים; הנספחים האחרים יפנו אליו. <strong>הבהרה:</strong> לשמר במפורש את ההבדל בין בדיקה טכנית, תמיכה בטענה ופתיחה בצופה. סוגיית <code>editorlm-source-versions</code> הופרדה לסעיף ד1, לאחר בדיקת הקוד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/draft/references/source-references.md">פתיחת הקובץ</a></td>
</tr>
<tr class="skill-group" style="background:#e9f0f8;border-top:3px solid #90a9c2;">
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>‏16. מקורות מ־GitHub</strong><br><code>editorlm-github-projects</code></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>267</strong></td>
<td dir="ltr" style="direction:ltr;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;white-space:nowrap;"><strong>267</strong></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">לארגן לפי שלבי עבודה וליישר את תיאור ההפעלה עם גוף הסקיל.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/skills/github-projects/SKILL.md">פתיחת הסקיל</a></td>
</tr>
</tbody>
</table>
</div>

## א2. הנחיות ומסמכים המשמשים בפרויקט המשתמש

החלוקה היא לפי יעד השימוש, ולא לפי המקום שבו נשמר קוד המקור במאגר. טבלת הסקילס וה־references בסעיף א1 והטבלה כאן מתייחסות להנחיות עבור העבודה בפרויקט המשתמש.

**קבצים מקומיים בפרויקט המשתמש:** `AGENTS.md` ו/או `CLAUDE.md`, בהתאם לסוכן שנבחר, וכן `.editorlm/PROJECT_MAP.md`. הקישורים בטבלה מובילים לתבניות המוצר במאגר. `CLAUDE.md` של המשתמש מופק מתבנית AGENTS המשותפת; אין תבנית CLAUDE נפרדת.

**הנחיות שנטענות מהשירות:** גופי הסקילס, ה־references, `WORKFLOW.md` ו־`TOOL_GUIDE.md`. הם משמשים את הסוכן בפרויקט המשתמש, אך אינם מוצגים כאן כאילו קובצי השרת עצמם מותקנים בו. טבלת Skill routing שב־WORKFLOW היא רשימת ניתוב פעולות; הקטלוג הטכני ותיעוד הפיתוח נמצאים בנפרד בסעיף ו.

הספירות מתייחסות לקובץ המלא. ספירת CLAUDE המופק מחושבת מהתבנית וההחלפות בקוד, ולא מקובץ מותקן שנבדק בפרויקט משתמש.

<div class="editorlm-review-table" dir="rtl">
<table dir="rtl" style="direction:rtl;text-align:right;width:100%;border-collapse:collapse;table-layout:fixed;color:#172033;background:#fff;">
<colgroup><col style="width:24%"><col style="width:18%"><col style="width:10%"><col style="width:38%"><col style="width:10%"></colgroup>
<thead><tr><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">קובץ או רשימה</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">תפקיד והיקף</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">מילים</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">הצעות לשיפור</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">פתיחה מהירה</th></tr></thead>
<tbody>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>resources/project-shell/AGENTS.md</code></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">תבנית הנחיות פתיחה לפרויקט משתמש</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">211</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> Required startup חוזר על חובת „הצעד הבא” בשלושה משפטים סמוכים; לאחד בלי להחליש את חובת טעינת שני המדריכים. <strong>הבהרה:</strong> להשאיר את כללי העבודה במדריכים הטעונים; אין להעתיק לכאן את קטלוג הסקילס. התבנית כבר קצרה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../resources/project-shell/AGENTS.md">פתיחת התבנית</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>CLAUDE.md</code> המופק לפרויקט משתמש</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">נגזר מאותה תבנית כאשר Claude נבחר</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">211</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">אותן הצעות כמו בתבנית AGENTS. לשמור מקור משותף אחד, ולוודא שההבדלים נשארים שמות הקובץ ותיקיית המעטפות המתאימים למארח. אין ממצא המצדיק גוף הנחיות נפרד.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../resources/project-shell/AGENTS.md">מקור התוכן</a> · <a href="../../src/project/projectAssets.ts">קוד ההפקה</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>PROJECT_MAP.md</code> שבתבנית</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">מפת מסמכים ונתיבי הנחיות בפרויקט משתמש</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">249</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>תיקון ניסוח:</strong> תחת Work, תיאור <code>IMPAIRMENT_SUMMARY.md</code> מתנה כתיבה בהשלמת עיבוד, הטמעה וסיווג, בעוד מדיניות Valid portions of sources מאפשרת כתיבה מאושרת ממקטעים תקפים. להפנות למדיניות במקום ליצור חסם נוסף. בתיאור Corpus map, להחליף הבטחה ל־<code>exact processing status</code> בהבחנה בין ניווט רשום למצב הנבדק בכלי הסטטוס. Skills כאן הוא מיפוי תיקיות, לא קטלוג חסר שצריך למלא.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../resources/project-shell/PROJECT_MAP.md">פתיחת מפת הפרויקט</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>WORKFLOW.md</code> — כולל Skill routing</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">הנחיות משותפות וטבלת ניתוב של 14 פעולות/סקילס</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">2,074</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>תיקון:</strong> להוסיף כותרת ועוגן לכלל היקף ההטמעה שאליו כבר מפנים הסקילס. <strong>קיצור:</strong> לצמצם חזרה על היקף מאושר, המשך עבודה ושימוש בחלקים תקפים. <strong>הבהרה ברשימה:</strong> לסמן שטבלת הניתוב אינה הקטלוג המלא; handwriting משולב בהנחיות אחרות ו־GitHub מופנה מ־Research. הוספת שורה אינה צריכה להפעיל יכולת שאינה זמינה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/workflow/WORKFLOW.md">פתיחת ההנחיות והרשימה</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>TOOL_GUIDE.md</code></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">מדריך כלים משותף לכל הסקילס</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">4,436</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>תיקון:</strong> ליישר משפטים גורפים על כלים מנוהלים בלבד עם החריגים שכבר כתובים בו ובסקילס. <strong>קיצור וארגון:</strong> לרכז כללי PDF, ראיות Office וגרסאות בסעיפים ייעודיים במקום תוספות חוזרות. להשאיר כאן פרמטרים וחוזים טכניים; להסיר רק חזרות שההוראה המלאה שלהן זמינה בהפניה ברורה.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/tool-guide/TOOL_GUIDE.md">פתיחת מדריך הכלים</a></td>
</tr>
</tbody>
</table>
</div>

## ב. הצעות מפורטות לכל סקיל

### 1. הגדרת נושא הפרויקט — `editorlm-project-subject`

- **תיקון — נתיב תוכנית:** בשורה 18 מופיע `work/PLAN.md`, בעוד סקיל Plan וההנחיה המשותפת מגדירים `work/<document-id>.PLAN.md`. להחליף לנתיב הקיים של המסמך, כשיש תוכנית, ולהבהיר שאין ליצור תוכנית רק כדי לשמור פרטים שנשמטו מהגדרת הנושא.
- **מסלול שתואר בתיעוד ארכיוני:** הסקיל מציע שיחה להגדרת הנושא, אך אינו מסביר מה לעשות כאשר המשתמש מבקש להסיק אותו ממסמך מסוים. [מסמך המוצר שבארכיון][product] מתאר קריאה או המרה מקומית מצומצמת לצורך הזה. אין להציג מסמך ארכיוני לבדו כמקור סמכות עדכני; בירור מעמד המסלול הועבר לסעיף ד7 לפני הוספת הנחיה לסקיל.
- **קיצור:** סעיפי Respond מספר 3 ו־5 חוזרים על המעבר מאישור הנושא להצעת היקף עיבוד. לאחד אותם להוראה אחת: לאחר אישור הנושא, להציע את היקף העיבוד המדויק ולבקש רק את האישור שעדיין חסר. את חריג החוק הפטור מסיכום להעביר ליד ההוראה העוסקת בשינוי נושא, במקום לפתוח בו את פרק התגובה.

### 2. עיבוד מקורות — `editorlm-source-processing`

- **תיקון — תנאי הטמעה:** בסוף [Visual Sources][visual], שורה 83, נאמר שהטמעה באה לאחר השלמת העיבוד. לעומת זאת, גוף הסקיל, סקיל Embedding וההנחיות המשותפות מאפשרים הטמעת טקסט קנוני תקף בהיקף שנבחר עוד לפני השלמת סקירות וסיכומים. להחליף את המשפט הישן בהפניה לכלל ההטמעה הנוכחי; השלמת עיבוד והטמעה יישארו מצבים נפרדים.
- **הבהרה — בדיקה נוספת בעת סיכום:** גוף הסקיל, בפרק Combined summary, כבר מגביל בדיקת מקור בעת גילוי טעות או חוסר להיקף המאושר ומחייב לפרסם תיקון נתמך לפני הסתמכות עליו; הנספח החזותי, שורות 56–57, מורה להציע בדיקה נוספת ולקבל את אישורה כאשר נדרש. לרכז את ההבחנה הקיימת בין בדיקה שכבר נכללה בהיקף המאושר, חובת סקירה שטרם בוצעה והצעה אופציונלית חדשה, ולהפנות אליה משני המקומות. כך לא ייווצר אישור חוזר מצד אחד או ביצוע לא מאושר מצד אחר.
- **הבהרה — היקף מוגבל:** הוראות „כיסוי מלא של המקור” בפרק Combined summary צריכות להופיע ליד ההבחנה בין סיום המשימה שאושרה לבין הכרזה שהמקור כולו הושלם. בקשה לעמודים מסוימים אינה מתרחבת אוטומטית לכל המקור; סיכום מלא עדיין דורש כיסוי מלא כאשר מבקשים להצהיר עליו ככזה.
- **קיצור משמעותי:** כללי גרסה, שמירת ראיות, פרסום תיקונים וסיכום חוזרים בגוף הסקיל, ב־Convertible Sources, ב־Visual Sources ובנספחי Office. לרכז את הכללים המשותפים במקום אחד שכבר נכלל בתוכן שנשלח; בנספחי [DOCX][docx-sources], [XLSX][xlsx-sources], [PPTX][pptx-sources] ו־[Notebook][notebook-sources] להשאיר את ההבדלים הספציפיים. בפרט, לפצל את הפסקה הארוכה מאוד ב־XLSX לכותרות: מלאי, צפייה, מיפוי, פרסום וראיות שמורות. אין להסיר חובות סקירה או לשנות את שיטת טעינת הסקיל המלא.

### 3. מפת המקורות — `editorlm-corpus`

- **תיקון — סיכום אינו חובה בכל מקור:** Update one source, סעיף 2, דורש סיכום משולב ו־`generalSummaryPath` ללא סייג. [מדיניות הסיכום בנספח][corpus-map] מורה שבמקור בעל פטור תקף יש דווקא להשמיט נתיב סיכום והקשר. לפצל את המשפט לפי המדיניות: מקור המחויב בסיכום לעומת מקור פטור.
- **תיקון — רשימת שדות מוצגת כסגורה:** בנספח, שורה 31, הכותרת `Allowed fields` אינה כוללת `acquisition`, המופיע בסקיל GitHub ובמסלול Colab, או `identityResolution`, המתואר בהמשך אותו נספח. לשנות ל„שדות עדכון סיכום וניווט” ולהפנות במפורש לשדות הייעודיים. אין להרחיב בפועל את הרשאות הכלי.
- **הבהרה וקיצור:** בנספח, שורה 17, `registered` מלווה בהוראה להמשיך מהטקסט הקנוני הקיים, אף שהמונח רישום כשלעצמו אינו מבטיח שיש טקסט כזה. להתנות זאת בבדיקת זמינות הטקסט. את הוראות ההקשר הנוסף, הפזורות גם בסוף הקובץ, לאחד תחת Additional approved context; את כללי שמירת הגרסה להשאיר בנקודה אחת ולהפנות אליה.

### 4. השלמת מקורות לא ברורים — `editorlm-resolve-unclear-sources`

- **תיקון — סתירה פנימית:** בשורה 41 כתוב `Do not embed until required text resolves`, אך שורות 13 ו־43 מאפשרות הטמעה בהיקף נבחר של טקסט תקף למרות פערים. להחליף את האיסור הגורף בהבחנה בין תוכן שאינו זמין או תקף לבין שאר הטקסט הזמין; פער שלא נפתר יישאר פתוח.
- **תיקון — אישור הטמעה:** שורות 48–49 מורות לחדש הטמעה ולא לשאול עליה בנפרד, ללא התנאי של בחירת היקף. לנסח זאת כחזרה להטמעה שכבר נבחרה ואושרה, ולהפנות ל־Embedding כאשר טרם נבחר היקף. כך נשמרת גם הדרישה שלא לבקש שוב אישור קיים.
- **תיקון — תיאור מעטפת ההפצה:** [מעטפת Resolve שבתבנית המוצר][resolve-envelope] עדיין מתארת החלטות משתמש הנחוצות `before embedding`. גוף הסקיל כבר מגדיר פתרון פערים שאינו תנאי גורף להטמעה. ליישר את תיאור מעטפת ההפצה לגוף המעודכן, לרבות רכיבים חזותיים שאינם עמודים. הממצא אינו מתייחס לעותק המקומי תחת `.agents`.
- **קיצור:** הפסקה הארוכה בשורה 19 משכפלת את כללי PDF מתוך Visual Sources ומדריך הכלים. להשאיר כאן רק כיצד מזהים פריט לא פתור ולאיזה מסלול מחזירים אותו; להפנות להגדרה המלאה של חובה, הצעה ודחייה. להפריד בטבלה קצרה בין תמלול עמוד, רכיב Office ורכיב במסלול coverage.

### 5. תמלול כתב יד — `editorlm-handwriting-transcription`

- **קיצור:** ההוראות לשימוש חוזר בבדיקה קיימת מופיעות בשורות 19, 36 ו־40; האזהרה שתמונה או תמונה ממוזערת אינן אימות חוזרת בשורות 13 ו־40. לאחד כל כלל פעם אחת, בלי להסיר את החובה לצפות בפועל בפרטים הדרושים.
- **הבהרה:** שורה 38 דורשת תמלול של כל העמוד, בעוד הסקיל משמש גם לבדיקת קטע במהלך אימות. להבחין בין בדיקת קטע לצורך טענה לבין הגשת תמלול עמוד מלא למסלול הפרסום. אין להסיק מבדיקה מקומית שהעמוד כולו אומת, ואין להרחיב בקשה ממוקדת ללא צורך.
- **ניסוח:** להציג ליד הדוגמאות באנגלית גם דוגמה קצרה של סימון אי־ודאות בעברית, ולהבהיר שהסימון נכתב בשפת העבודה אך התמלול נשאר בשפת המקור. לשמור על ההבחנה הקיימת בין לא קריא, חסר בסריקה וטקסט שמסר המשתמש.

### 6. הטמעה וחיפוש סמנטי — `editorlm-embedding`

- **הבהרה:** ההבחנה בין הסכמת ההתקנה לבין בחירת המקורות חוזרת בפרקים Prepare ו־Embed ובמסמכים משותפים. לפתוח בכלל אחד: הסכמת השימוש אינה בוחרת מקורות; בחירה תקפה שכבר ניתנה נשמרת. לנסח בנפרד את משמעות התחזוקה המתמשכת ואת החריג לביצוע חד־פעמי, בהתאם למדיניות הקיימת.
- **קיצור וארגון:** סעיף Embed מספר 3 מכיל באותה פסקה תחזוקה אוטומטית, המתנה, מיפוי היקף לאחר שינוי, הצעת מחיר וביצוע חד־פעמי. לפצל למסלולים קצרים. את שורת שינויי השם והזהות שבסוף Hand off להעביר לפרק המתאים להכנת המקורות או לרענונם.
- **הבהרה — סיבת חלקיות:** Hand off, שורה 35, מציע עיבוד מקור לא מעובד. לקשור את ההצעה לחוסר המסוים: טקסט שאינו זמין, סקירה חסרה, או מקור שלא נבחר להטמעה. עיבוד נוסף אינו התשובה לכל אחד מהמצבים הללו. ההבחנה כבר קיימת בגוף הסקיל וצריכה להישמר גם בהמלצה הסופית.

### 7. בדיקת פערי ראיות — `editorlm-evidence-review`

- **הבהרה:** Prepare מגביל יצירת `EVIDENCE_GAPS.md` לבקשה מפורשת, אך Review אומר `Record` לכל נקודה. להבהיר ש„תיעוד” כאן הוא בתשובה או במסמך שהתבקש; אין לייצר קובץ אוטומטי בעקבות הפועל הכללי.
- **הבהרה — מסלול רפואי:** [Legal and Disability Questions][legal] מורה להפעיל קודם סיווג רפואי. באותו נספח ובסקיל הסיווג יש דרישה להיקף רפואי מאושר. להצמיד את הסייג להוראת ההפעלה, כדי שבקשת בדיקת פערים לא תתפרש כאישור חדש לסיווג כל המקורות הרפואיים.
- **קיצור וניסוח:** ההפניה ל־Returning from an inquiry מופיעה בהכנה ובהשלמה. להשאיר הפניה מחייבת אחת, ובהשלמה לתאר רק את הפעולה המקומית. בנספח המשפטי, „link the candidate provision ID” עלול לעודד הצגת מזהה טכני; ליישר לנוסח הסיווג: קישור עם שם סעיף קריא ומזהה שמור במטא־נתונים.

### 8. תכנון — `editorlm-plan`

- **הבהרה:** Write, סעיף 1, מורה ליצור קובץ תוכנית, וסעיף ההמשך מסייג שבקשת מתווה בלבד אינה דורשת תוכנית מפורטת. לאחד אותם להוראה אחת: כאשר התבקש תכנון, לשמור את ההיקף שהתבקש ולא להרחיב מתווה קצר למפרט מלא.
- שאלת ההגבלה לדוגמה אחת הועברה לסעיף ד6; אין לשנות את מספר הדוגמאות כתיקון ניסוח ללא בירור כוונת ההוראה.
- **קיצור:** לאחד את הוראת דיווח הקובץ והבקשה לעיין בו. את ההבחנה החשובה „אישור תוכנית אינו אישור כתיבה” להשאיר כהפניה מדויקת לכלל המשותף, עם חזרה לכתיבה כאשר אישורה כבר קיים.

### 9. כתיבה ועריכה — `editorlm-draft`

- **הבהרה — סוג הבקשה:** Draft, סעיף 3, מערבב „כתיבת סעיף” עם „הצעת שינוי אחד או שניים”. להפריד בין כתיבה חדשה בשלבים, תיקון ממוקד שהוזמן, ועריכה רחבה המחייבת הצעות מדורגות. לשמור על החריג הקיים של עבודה מלאה ללא עצירות נוספות כאשר זו בקשת המשתמש.
- **קיצור:** קריאת המסמך נדרשת גם ב־Prepare וגם ב־Draft; חריג העבודה ברצף מופיע שוב בסוף. לאחד כל אחד מהכללים במקום אחד. גם ההוראות לאי־המצאת הפניות ולבדיקתן יכולות להפנות לנספח המשותף במקום לחזור על פרטיו.
- סוגיית דוגמת `editorlm-source-versions` בנספח המשותף הועברה לסעיף ד1: זו התאמה לחוזה טכני שנבדק בקוד, ואינה כלולה בקיצור או בתיקון ניסוח אוטומטי.

### 10. סקירה ואימות — `editorlm-review`

- **תיקון/הבהרה — אישור שכבר ניתן:** Hand off, שורה 40, דורש לבקש אישור לתיקון הראשון בכל מקרה. הדבר אינו מסויג למקרה שבו התבקשו כבר כל התיקונים, בניגוד לחריג בפרק Correct. להוסיף „אם התיקון אינו מאושר כבר”, ולשמור את סדר ההצעות עבור עריכה רחבה שעדיין דורשת אישורים.
- **ניסוח:** להגדיר במשפט קצר את ארבע תוצאות הבדיקה: מאומת, מאומת בהסתייגות, ללא תמיכה, ולא ניתן לאימות מהחומר הזמין. במיוחד להבחין בין טענה שלא נמצאה לה תמיכה בחומר שנבדק לבין טענה שלא ניתן לבדוק מפני שהחומר הדרוש אינו זמין. אין להחליף חוסר יכולת לבדוק בקביעה שהטענה שגויה.
- **קיצור:** הוראות צפייה חוזרת, גרסה, כתב יד והחזרה לפתרון פערים מפוזרות בין Review ו־Correct. לרכז את הוראות המקור תחת בדיקת הראיות ואת הוראות השינוי תחת תיקון המסמך. להשאיר יצירת קובץ `VERIFICATION.md` רק עבור סקירה מלאה שהתבקשה.

### 11. הפקת תוצר — `editorlm-finalize`

- **קיצור:** תנאי `.delivery.md` וההבחנה בין יצירה מ־Markdown לבין אימות מסמך קיים חוזרים בגוף הסקיל, בנספח ההפניות, ב־[DOCX Templates][docx-templates], ב־[Hebrew DOCX][hebrew-docx] וב־[Hebrew HTML][hebrew-html]. לרכז את הכלל בנספח ההפניות, ובנספחי הפורמט להשאיר רק את ההתאמות הייחודיות. כל הנספחים כבר מצורפים; הקיצור אינו מחייב שינוי טעינה.
- **הבהרה — תבנית:** ב־DOCX Templates, שורות 14–16, מופיעים תבנית מפורשת, ברירת מחדל בעברית, ולאחר מכן תבנית יחידה מתאימה או בחירה בין כמה תבניות. להציג סדר הכרעה חד־משמעי ולהגדיר לאיזה מצב מתייחס כל סעיף. לשמר בחירה מפורשת של המשתמש ואת דרישות התבנית הקיימות.
- **תיקון בהנחיות משותפות:** הסקיל מאפשר יצירה באמצעות כלי מתאים אחר ולאחריה אימות; מדריך הכלים, Delivery, עדיין אומר להשתמש במסלול Word המנוהל, ללא הצגת החריג במקום זה. ליישר את ההפניה עם הכלל העדכני שכבר מופיע בהמשך המדריך, בלי להחליש את בדיקות התבנית, הציטוטים והכיווניות.
- **תיקון/הבהרה — פתיחת קובץ:** הסקיל מכבד `open_in: none`, ואילו [ההנחיות הכלליות][workflow], Project rules, דורשות פתיחה מיידית של כל קובץ משתמש שנוצר. לסייג את הכלל הכללי בהוראת הפתיחה של הפורמט ובבקשת המשתמש. הצעה להוספת מסלול בדיקה ל־PPTX הועברה לסעיף ד2, משום שזו הוראה נוספת ולא קיצור.

### 12. מחקר במקורות — `editorlm-research`

- שאלות מעמד ממצאי מחקר חיצוני ומיקום `work/retrieved/` הועברו לסעיפים ד3–ד4; הן אינן מוצגות כתיקוני ניסוח מאושרים.
- **קיצור:** להצמיד את „אין לבקש שוב מחקר שכבר אושר” להוראת בקשת האישור, במקום להשאירו רק בסיום. להעביר את פירוט Colab להפניה קצרה לנספח Notebook, משום שזהו מסלול רכישת מקור ולא כלל הכרחי בכל שאלה מקומית.

### 13. תיק ראיות — `editorlm-evidence-packet`

- **תיקון — סקיל כללי עם תנאי רפואי:** Build, סעיף 1, מדבר על בסיס סיכום מתוך אינדקס ראיות מאושר ועל תוכן לפי ליקויים. גם [Selection schema][selection] משתמש שוב ושוב ב־impairment. הסקיל מוגדר כפעולת מסירה כללית. לנסח „נושא/קבוצה שנבחרו” ולהציג את האינדקס הרפואי כדוגמה במקרה רפואי, בלי לשנות את שדות הסכמה או את הצורך לבסס כל תיאור בראיות שנבחרו.
- **הבהרה — רשימה מדויקת מהמשתמש:** „Build immediately” צריך להתפרש כהיעדר צורך באישור חוזר לרשימת העמודים, ולא כדילוג על בדיקת קיומם, הקשרם והגרסה. להצמיד אליו את הסייג הזה ולהימנע מחיפוש מועמדים חדשים כאשר הרשימה כבר מדויקת.
- **קיצור:** כללי עמוד המשותף לכמה מסמכים, חפיפת טווחים ואיסור הוספת מופעים חוזרים נמצאים בגוף ובנספח. להשאיר בגוף את גבול האישור ולהפנות לדוגמאות בנספח. לשמור במפורש את ההבדל בין בדיקה טכנית לבין בדיקה חזותית של דפי הניווט.

### 14. סיווג ראיות רפואיות — `editorlm-medical-evidence-classification`

- **הבהרה — בדיקה מול חסימה:** בפרק Coverage, שורה 66, רשימת בדיקות המוכנות כוללת היעדר סמני התקדמות וכיסוי מלא; שורה 69 מאפשרת כתיבה ממקטעים תקפים גם כשהסיווג טרם הושלם. לציין בסמוך לרשימה שהיא בדיקת מצב, ושממצאים חסרים משפיעים על טענת השלמות ועל המסקנות הרלוונטיות, בהתאם למדיניות הקיימת. כך לא תיווצר חסימת כתיבה גורפת בניגוד לחריג המפורש.
- סוגיית הגרסה שבסמן `editorlm-medical-progress` הועברה לסעיף ד1 לצד חוזה מטא־נתוני ההפניות; אין לשנות את מבנה הסמן במסגרת עריכה לשונית.
- **קיצור:** כללי זהות ליקוי, נתיב סעיף, קישור קריא ומזהה נסתר חוזרים בגוף הסקיל וב־[Impairment Schedule][schedule]. להשאיר בנספח את מבנה הקישור והמטא־נתונים, ובגוף את אחריות הסיווג והכיסוי. לאחד גם את דרישת שמירת הממצאים השונים עם רשימת סוגי הממצאים, בלי לפגוע בכרונולוגיה או בממצאים סותרים.
- **הבהרה של עדיפות:** הכלל הרגיל לעריכת מסמך משתמש וההרשאה לעדכון אינדקס במהלך עיבוד מופיעים באותה פסקה. להבהיר שהעדכונים המהותיים שכבר אושרו כחלק מסיווג/עיבוד נמשכים ללא עצירה נוספת, בעוד שכתיבת `IMPAIRMENT_SUMMARY.md` נשארת פעולה נפרדת. אין להוסיף לה הרשאה מתוך אישור האינדקס.
- **תיקון נקודתי במסירה:** שורה 85 דורשת `.delivery.md` באופן גורף. לסייג למסלול הפקה מנוהל מ־Markdown, כפי שכבר מוגדר ב־Finalize; מסמך קיים אינו דורש המרה חוזרת ל־Markdown לצורך מסירה.

### 15. טיעון לוועדה רפואית — `editorlm-medical-committee-argument`

- **הבהרה:** Prepare, סעיפים 4–5, חוזר על רשימת המוכנות המלאה של הסיווג, ואחר כך מתיר כתיבה ממקטעים בדוקים. להפנות לבדיקת המצב שבסקיל הסיווג ולהשאיר כאן רק את השפעת הפערים על הטיעון המסוים. קיום הטמעה או סיכום אינו צריך להתפרש כהוכחה שהטענה נתמכת.
- **ניסוח מטעה:** בסעיף Update and deliver מספר 3 כתוב `do not ask for a complete user list`. בהקשר הנוכחי לא ברור אם הכוונה לא לדרוש מהמשתמש להכין רשימה או לא לבקש אישור חוזר לרשימה שכבר נתן. להחליף לניסוח מפורש: רשימה מלאה ומדויקת שהמשתמש מסר אינה דורשת אישור חוזר; רשימה שהסוכן בחר דורשת אישור.
- שאלת התחולה המשפטית של ספר הליקויים הועברה לסעיף ד5; אין כאן קביעה שהטענה שגויה או המלצה לשנותה ללא בדיקה משפטית נפרדת.
- **קיצור ותיקון מסירה:** הפרטים על קישור לאינדקס, עותק מסירה והמרת הפניות חוזרים בנספח המשותף ובסקיל הסיווג. לרכז אותם שם. גם כאן יש לסייג את דרישת עותק המסירה למסלול Markdown הרלוונטי, בהתאם ל־Finalize.

### 16. מקורות מ־GitHub — `editorlm-github-projects`

- **ארגון:** הסקיל קצר, אך כמעט כולו רשימת סעיפים ברמה אחת. לחלק לשלוש כותרות: בדיקת מאגר, רכישת קבצים מאושרים, ורישום ומסירה לעיבוד. אין צורך להוסיף פירוט טכני או להרחיב את היקף הפעולה.
- **הבהרה:** להבחין במשפט קצר בין אישור לבדוק מאגר, אישור לרכוש קבצים מסוימים ואישור לעבד אותם כמקורות. בקשה מפורשת יכולה כבר לכלול את האישורים המתאימים; אין לבקש אותם שוב. כך „העברה לעיבוד” בסיום לא תתפרש כאישור אוטומטי לעיבוד כל קובץ שהורד.
- **ניסוח במעטפת:** תיאור מעטפת ההפצה כללי יותר מתיאור גוף הסקיל, שמחריג במפורש אזכור GitHub אגבי וקריאה מקומית רגילה. ליישר את תנאי ההפעלה בשני המקומות כדי לצמצם הפעלה מיותרת. אין צורך לשנות את מבנה המעטפת הקצרה.

## ג. תיקונים משותפים שכדאי לבצע פעם אחת

1. **הפניה שאינה ניתנת לאיתור לפי כותרת:** כמה סקילס מפנים ל־`Embedding scope rule`, אבל ב־[WORKFLOW.md][workflow] אין כותרת כזו. הכלל מפוזר בין Default stages, Approval and continuation ו־Valid portions of sources. לתת לכלל הקיים כותרת ועוגן ברורים, ולהפנות אליהם; לא לשנות את המדיניות תוך כדי האיחוד.
2. **מונחי אימות אחידים:** להשאיר הבחנה בין בדיקת זהות/מיקום, בדיקת תמיכה בטענה ופתיחה בפועל בצופה. אלה בדיקות שונות, לא כפילות שיש למחוק. שינוי דוגמאות הגרסה אינו חלק מפריט לשוני זה; הוא מופיע בסעיף ד1.
3. **גבול הכלים המקומיים:** [מדריך הכלים][tool-guide], Conversion, אומר להשתמש רק בכלים המנוהלים; Focused source reading והנספח Convertible Sources מתירים כלי מקומי זמין לפערי כיסוי בעיבוד מאושר. לסייג את המשפט הגורף: פרסום ורשומות בכלים המנוהלים; בדיקת פערים לפי מסלול החלופה המאושר. אין להרחיב זאת לעקיפת כלי המקור בזמן כתיבה.
4. **שמות מצבים ומונחים:** להקפיד על הבחנה עקבית בין רישום, חילוץ מקומי, טקסט זמין, סקירה, סיכום, השלמת מקור והטמעה. להימנע משימוש ב־„unprocessed” כאשר למעשה חסרה רק סקירה או רק בחירת היקף הטמעה. כללי ההבחנה קיימים, אך חלק מהוראות הסיום והתיאורים עדיין משתמשים במונח הכללי.
5. **מקור סמכות וקיצוץ בטוח:** כללי אישור והמשך יישארו בהנחיות המשותפות; חוזה גרסה וציטוטים בנספח ההפניות; תנאי סיכום ומפת מקורות ב־Corpus Map; פרטי פורמט בנספח המתאים. להשאיר בכל סקיל את התנאים הנדרשים לביצועו ולהפנות למקום שכבר נכלל בטעינה. חזרה קצרה על גבול קריטי אינה בהכרח מיותרת; אין למחוק אותה אם ההוראה המלאה אינה זמינה באותו שלב.

## ד. דורש החלטה או אימות טכני — מחוץ לתיקוני הניסוח

1. **חוזה גרסה בהפניות ובסמני התקדמות.** ב־[Working references and delivery][references], המשפט המתחיל `Retain the complete returned source version` דורש זהות וגרסה מלאה, בעוד המשפט המתחיל `Each decoded NFC source path` מציג שני hashes בלבד. נבדק [בודק ההפניות][checker]: בקריאת `editorlm-source-versions` הוא מקבל `schemaVersion: 1`, ובהמשך `inspect` הוא כבר דורש `sourceId`, `versionId` ו־`canonicalRevision`. ב־[בדיקה הקיימת][checker-test] בשם `canonical line references follow identity across moves and reject removed identities and revision mismatches`, גרסה עם שני hashes בלבד צפויה להחזיר `unverifiable`. לכן בקוד הנוכחי אין בסיס לקביעה שעצם הצגת השדות המלאים מחייבת שינוי סכמה או קוד; היא עשויה להיות התאמת הדוגמה לחוזה שכבר קיים. עם זאת, אין לבצע זאת כקיצור לשוני: יש לבדוק את דוגמת ההנחיה מול הבודק בפועל לפני מימוש, ובנפרד את מסלול סמן `editorlm-medical-progress`, ולא להעתיק מבנה מאחד לשני. בבדיקה זו הקוד והבדיקה נקראו בלבד; לא הורצו ולא שונו.
2. **מסלול בדיקת תוצר PPTX ב־Finalize.** הסקיל מציין PPTX כתוצר, אך הוראות הבדיקה המפורטות עוסקות ב־DOCX/HTML/PDF. החלטה אם להוסיף מסלול מפורש, ואילו בדיקות וכלים יחייב, היא הרחבת הנחיות. אין להוסיף אותה אוטומטית במסגרת תיקון ניסוח או לבלבל בינה לבין נספח עיבוד מקורות PPTX הקיים.
3. **מיקום מועמדים למחקר.** Research, בפרק External material, משתמש ב־`work/retrieved/<site>/`. לפני שינוי נתיב יש להכריע אם מדובר בתוצר משתמש או בחומר זמני, ולבחון את ההוראות הקיימות שמבדילות ביניהם. אין להעביר קבצים או לשנות מדיניות תיקיות כחלק מקיצור הסקיל.
4. **מעמד ממצאי מחקר חיצוני.** יש להחליט אם ובאילו תנאים ניתן להשיב מתוך חיפוש חיצוני מאושר לפני רישום החומר כראיה בקורפוס. ההבחנה בין תשובת מחקר לבין כתיבה מתוך מקור רשום אינה יוצרת בעצמה היתר חדש. עד להכרעה, אין להסיר תנאי רישום או עיבוד מההנחיות.
5. **תחולה משפטית של ספר הליקויים.** Medical Committee Argument, בפרק Define the case, כולל קביעה על כמה מסלולי ועדות. לא נקבע כאן שהיא שגויה. שינוי תוכנה, הוספת חריגים או שינוי דרישת בדיקת התחולה מחייבים בחינת המקור המשפטי והחלטת מוצר נפרדת; לא מדובר בשיפור ניסוח בלבד.
6. **הגבלת מספר הדוגמאות ב־Plan.** ההוראה `Read one example only after user selection` יכולה לבטא הגבלה מכוונת. אפשר להבהיר את הנוסח רק לאחר בירור כוונתו; אין להפוך „אחת” ל„אחת או יותר” במסגרת קיצור.

7. **הגדרת נושא מתוך מסמך.** המסלול מתואר ב[מסמך המוצר הארכיוני][product], אך אינו מפורט בפרק הגדרת הנושא בתיעוד הנוכחי או בגוף הסקיל. יש לברר אם זו השמטת תיעוד של החלטה שעדיין תקפה לפני הוספת הנחיה. אין להחזיר מדיניות מהארכיון במסגרת תיקון ניסוח בלבד.

## ה. סדר טיפול מוצע

תחילה לבחור לאישור רק תיקונים מאומתים שנותרו: נתיב התוכנית, תנאי ההטמעה הסותרים, חריג הסיכום הפטור, ההפניה החסרה לכלל היקף ההטמעה ויישור הוראות כלי ההפקה. ההצעה לתקן שם כלי הוסרה: שם הכלי הנוכחי ב־Convertible Sources תקין. גם ממצא מעטפת Embedding המקומית הוסר; מעטפת ההפצה כבר מעודכנת. AGENTS ו־CLAUDE של הפיתוח נוספו מחדש, לבקשה המפורשת הנוספת, בסעיף ו בלבד ובהפרדה מממצאי הסקילס של המוצר.

לאחר מכן לדון בנפרד בסעיף ד. אם קיימים בעת המימוש שינויים פתוחים בסקילס, יש לתאם עמם קיצור ואיחוד רחבים; לפני המימוש יש לרענן את הבדיקה מול הקבצים, הכותרות והביטויים המצוטטים. אין לראות ברשימת ההצעות או בעדכון מסמך זה אישור לשינוי הסקילס.

## ו. מסמכי פיתוח ותיעוד — מחוץ לפרויקט המשתמש

ארבעת הקבצים הבאים משמשים לפיתוח EditorLM, להגדרת קטלוג השירות או לתיעודו. הם אינם קובצי ההנחיות שמותקנים בפרויקט המשתמש. בפרט, `AGENTS.md` ו־`CLAUDE.md` שבשורש מאגר הפיתוח אינם תבניות המוצר שבסעיף א2. ההצעות כאן נפרדות מהצעות השיפור לסקילס.

**רשימת הסקילס של הפיתוח והשירות:** `gateway/skill-service/manifest.json` הוא הקטלוג הטכני המקומי ובו 16 סקילס; `04_Managed_Skills_and_Agent_Hosts.md` כולל רשימה תיאורית. אין להעתיק את הקטלוגים האלה לפרויקט המשתמש לצורך ההפרדה. ספירת המילים ב־JSON היא ספירת יחידות טקסט טכנית, לא מדד לאורך הוראות בשפה טבעית.

<div class="editorlm-review-table" dir="rtl">
<table dir="rtl" style="direction:rtl;text-align:right;width:100%;border-collapse:collapse;table-layout:fixed;color:#172033;background:#fff;">
<colgroup><col style="width:24%"><col style="width:18%"><col style="width:10%"><col style="width:38%"><col style="width:10%"></colgroup>
<thead><tr><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">קובץ או רשימה</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">תפקיד והיקף</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">מילים</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">הצעות לשיפור</th><th dir="rtl" style="direction:rtl;text-align:right;padding:10px;border:1px solid #d7dee8;background:#e7edf4;">פתיחה מהירה</th></tr></thead>
<tbody>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>AGENTS.md</code> בשורש המאגר</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">סביבת הפיתוח — נכלל בעקבות הרחבת הבקשה, בנפרד מהמוצר</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">3,393</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>קיצור:</strong> לצמצם חזרה בין Required user-project behavior, Recommended order and user choice ו־Writing and delivery באמצעות הפניה למקורות הסמכות. <strong>התאמת תיעוד:</strong> תיאור הטמעה אוטומטית אחרי עיבוד ונתיב <code>.editorlm/skills/user/</code> אינם תואמים להנחיות המוצר המקומיות העדכניות. לתעד וליישר רק לפי ההחלטה המאושרת; אין להסיק מהפער שצריך לשנות את לוגיקת הסקילס. לשמור את כללי הפיתוח, ההגנה על מקורות וההפרדה בין מאגר הפיתוח לפרויקט משתמש.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../AGENTS.md">פתיחת AGENTS של הפיתוח</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>CLAUDE.md</code> בשורש המאגר</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">סביבת הפיתוח — מסמך נפרד, לא תבנית ההתקנה</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">2,945</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>התאמת תיעוד:</strong> נשארו מסלולי <code>skills/defaults</code>, תיאור סקילס ברירת מחדל כניתנים לעריכה, סקירה במדגם והטמעה אוטומטית. להשוות כל אחד מול החלטת המוצר העדכנית, בלי להחזיר התנהגות ישנה לסקילס. <strong>קיצור:</strong> למנוע שני עותקים ארוכים ומתפצלים של אותם כללי פיתוח; קביעת מנגנון שיתוף חדש תהיה החלטה נפרדת, לא עריכה אוטומטית.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../CLAUDE.md">פתיחת CLAUDE של הפיתוח</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>manifest.json</code></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">קטלוג טכני מקומי — 16 שמות, גרסאות, יכולות ונספחים מצורפים</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">187</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">אין צורך בקיצור לשוני של JSON. להשתמש בו כבסיס להשוואת רשימות התיעוד, בלי לשנות שמות, גרסאות, <code>includedReferences</code> או שיוך יכולות לצורך עריכת ניסוח. אין להסיק מרישום מקומי שהסקיל כבר פורסם או זמין לכל משתמש.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../../gateway/skill-service/manifest.json">פתיחת הקטלוג</a></td>
</tr>
<tr>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><code>04_Managed_Skills_and_Agent_Hosts.md</code></td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">תיעוד: Managed skill catalog ו־References included with skills</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;">3,556</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><strong>התאמת תיעוד:</strong> הרשימה כבר כוללת את כל 16 הסקילס ואת 14 קובצי ה־references, וכן את גוף התמלול המשמש כנספח; הממצא הקודם על פריטים חסרים הוסר. נותר ליישר את גרסת Source Processing המוצגת כ־1.0.104 לגרסת 1.0.106 בקטלוג, ואת גרסת Embedding המוצגת כ־1.0.15 לגרסת 1.0.16. להבחין בתיאור ההעברה להטמעה בין סיום עיבוד לבחירת היקף, בלי להציג פרסום בשירות כאילו אומת.</td>
<td dir="rtl" style="direction:rtl;text-align:right;vertical-align:top;padding:10px;border:1px solid #d7dee8;overflow-wrap:anywhere;"><a href="../Project_Book/04_Managed_Skills_and_Agent_Hosts.md">פתיחת הרשימה התיאורית</a></td>
</tr>
</tbody>
</table>
</div>

**לא יושמה אף אחת מההצעות בסקילס.** עודכן מסמך הסקירה בלבד, כולל טבלה מאוחדת לסקילס ול־references, טבלה להנחיות פרויקט המשתמש וטבלה נפרדת למסמכי הפיתוח. כיוון RTL נשמר בשלוש הטבלאות. אינדקס התיעוד, קובצי המוצר ו־AGENTS/CLAUDE לא שונו. השלב הבא הוא לעיין ברשימת התיקונים המעודכנת ולבחור אילו מהם לאשר למימוש.

[subject]: <../../gateway/skill-service/skills/project-subject/SKILL.md>
[processing]: <../../gateway/skill-service/skills/source-processing/SKILL.md>
[corpus]: <../../gateway/skill-service/skills/corpus/SKILL.md>
[resolve]: <../../gateway/skill-service/skills/resolve-unclear-sources/SKILL.md>
[handwriting]: <../../gateway/skill-service/skills/handwriting-transcription/SKILL.md>
[embedding]: <../../gateway/skill-service/skills/embedding/SKILL.md>
[evidence-review]: <../../gateway/skill-service/skills/evidence-review/SKILL.md>
[plan]: <../../gateway/skill-service/skills/plan/SKILL.md>
[draft]: <../../gateway/skill-service/skills/draft/SKILL.md>
[review]: <../../gateway/skill-service/skills/review/SKILL.md>
[finalize]: <../../gateway/skill-service/skills/finalize/SKILL.md>
[research]: <../../gateway/skill-service/skills/research/SKILL.md>
[packet]: <../../gateway/skill-service/skills/evidence-packet/SKILL.md>
[classification]: <../../gateway/skill-service/skills/medical-evidence-classification/SKILL.md>
[argument]: <../../gateway/skill-service/skills/medical-committee-argument/SKILL.md>
[github]: <../../gateway/skill-service/skills/github-projects/SKILL.md>
[references]: <../../gateway/skill-service/skills/draft/references/source-references.md>
[corpus-map]: <../../gateway/skill-service/skills/source-processing/references/corpus-map.md>
[convertible]: <../../gateway/skill-service/skills/source-processing/references/convertible-sources.md>
[visual]: <../../gateway/skill-service/skills/source-processing/references/visual-sources.md>
[docx-sources]: <../../gateway/skill-service/skills/source-processing/references/docx-sources.md>
[xlsx-sources]: <../../gateway/skill-service/skills/source-processing/references/xlsx-sources.md>
[pptx-sources]: <../../gateway/skill-service/skills/source-processing/references/pptx-sources.md>
[notebook-sources]: <../../gateway/skill-service/skills/source-processing/references/notebook-sources.md>
[legal]: <../../gateway/skill-service/skills/evidence-review/references/legal-and-disability.md>
[selection]: <../../gateway/skill-service/skills/evidence-packet/references/selection-schema.md>
[docx-templates]: <../../gateway/skill-service/skills/finalize/references/docx-templates.md>
[hebrew-docx]: <../../gateway/skill-service/skills/finalize/references/hebrew-docx.md>
[hebrew-html]: <../../gateway/skill-service/skills/finalize/references/hebrew-html.md>
[schedule]: <../../gateway/skill-service/skills/medical-evidence-classification/references/impairment-schedule.md>
[workflow]: <../../gateway/skill-service/workflow/WORKFLOW.md>
[tool-guide]: <../../gateway/skill-service/tool-guide/TOOL_GUIDE.md>
[product]: <../Archive/Product/EditorLM_Project_Summary.md>
[resolve-envelope]: <../../resources/project-shell/skills/stubs/resolve-unclear-sources/SKILL.md>
[checker]: <../../src/sources/referenceChecker.ts>
[checker-test]: <../../test/referenceChecker.test.ts>
[project-agents]: <../../resources/project-shell/AGENTS.md>
[project-assets]: <../../src/project/projectAssets.ts>
[dev-agents]: <../../AGENTS.md>
[dev-claude]: <../../CLAUDE.md>
[project-map]: <../../resources/project-shell/PROJECT_MAP.md>
[skill-manifest]: <../../gateway/skill-service/manifest.json>
[skill-catalog-doc]: <../Project_Book/04_Managed_Skills_and_Agent_Hosts.md>
