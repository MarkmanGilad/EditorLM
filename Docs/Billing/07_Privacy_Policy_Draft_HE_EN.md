# 07 — טיוטת מדיניות פרטיות / Privacy Policy Draft

## OCR amendment prepared for owner review — 2026-10-12 (not published)

This bounded amendment applies only to OCR processing in the new environment. It does not add the workspace-hosting region to public text. It has not changed the approved `cloud-trial-privacy-2026-10-12-v1`, accepted consent records or any service setting. The Azure OCR plan requires content, purpose, provider, region and retention disclosure before customer activation.

**English replacement for the OCR paragraph:**

When OCR is needed, content from the pages requiring recognition is sent to Microsoft Azure Document Intelligence to extract text and structure for your personal workspace. The configured OCR resource is in North Europe (Ireland). Microsoft's Document Intelligence privacy documentation states that submitted content and analysis results are temporarily stored in that region and automatically deleted 24 hours after analysis completes. This provider retention period is separate from retention of your project files and extracted text in EditorLM. Relevant processing consent permits automatic OCR within the accepted scope and displayed usage prices; it is not general permission to publish sources or send them to unrelated providers.

**החלפה מוצעת לפסקת ה־OCR בעברית:**

כאשר נדרש OCR, תוכן העמודים הדורשים זיהוי נשלח ל־Microsoft Azure Document Intelligence לצורך חילוץ טקסט ומבנה לסביבת העבודה האישית. משאב ה־OCR המוגדר נמצא באזור צפון אירופה (אירלנד). לפי תיעוד הפרטיות של Microsoft לשירות, התוכן שנשלח ותוצאות הניתוח נשמרים זמנית באזור זה ונמחקים אוטומטית 24 שעות לאחר השלמת הניתוח. תקופת שמירה זו אצל הספק נפרדת משמירת קובצי הפרויקט והטקסט שחולץ ב־EditorLM. הסכמת העיבוד המתאימה מאפשרת OCR אוטומטי בתחום שאושר ולפי מחירי השימוש המוצגים; אין בכך הרשאה כללית לפרסום מקורות או לשליחתם לספקים שאינם נדרשים לפעולה.

**Evidence and activation conditions:** resource `editorlm-ocr-d66e` was read from the new subscription on 2026-10-12: kind `FormRecognizer`, location `northeurope`, SKU `S0`. [Microsoft's specific data/privacy document](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/document-intelligence/data-privacy-security), updated 2026-07-28 and checked 2026-10-12, defines the 24-hour period from completion. The older API FAQ describes it from submission; the draft uses the specific privacy document's later boundary and makes no early-deletion promise. No document was sent to Azure during this check.

Owner approval, a new immutable public policy version, matching user processing consent and scoped OCR service configuration remain required before customer activation. Existing acceptance must not be rewritten. The current SQL admission contract accepts consent from normal trial activation/transfer only; the Gmail administrator's manual plan/gift is not such consent. Do not fabricate an activation or treat administrator setup as customer consent. End-to-end OCR testing must use a genuinely consented eligible account.


**New-environment publication — 2026-10-12:** the owner approved the cloud/credit candidate's contents after reviewing its public test preview. The approved document is now published as [`cloud-trial-privacy-2026-10-12-v1`](https://test-account.editorlm.com/legal/cloud-trial-privacy-2026-10-12-v1#en), effective 2026-10-12. Its approved bilingual sections are unchanged except for the publication date and version. This approval/publication applies to the new environment only; the old production v1 and its consent history are preserved. Earlier draft-status/proposed-v2 notes below are historical and do not override this checkpoint. No customer acceptance or registration activation is implied. See the [deployment receipt and verification](../Implementation_Plans/Dedicated_Azure_Separation_2026-10-09.md).

**סטטוס:** גרסה `trial-privacy-2026-10-03-v1` אושרה בידי הבעלים ופורסמה ב־2026-10-03; היא עדיין הגרסה המוגשת באתר. היא מתארת קבצים ״במחשב שלך״, אינה מזכירה את Microsoft Azure כמארח סביבת העבודה ואינה מתארת את שימור סביבת הענן ומחיקתה. **טיוטת v2 להלן (נערכה 2026-10-10) מתאימה את המדיניות למוצר ענן־בלבד וממתינה לאישור בעלים.** האישור הוא אישור בעלים; אינו חוות דעת משפטית או הוכחת קבלה טכנית. עד הפרסום, v1 נשארת בתוקף ואין לשנות את ה־HTML שלה, את מזהה ההסכמה שלה או את תצוגתה ההיסטורית.
**נערך:** 2026-10-10. **מזהה טיוטה:** trial-privacy-2026-10-10-draft1. אין להשתמש בו כגרסת מסמך ציבורי לפני אישור ופרסום.

**תצוגת טיוטת v2 לסקירה:** [HTML עם עברית מימין לשמאל ופרטי קשר בשורות נפרדות](07_Privacy_Policy_Preview_v2_HE_EN.html). **תצוגת v1 שאושרה (היסטורית):** [07_Privacy_Policy_Preview_HE_EN.html](07_Privacy_Policy_Preview_HE_EN.html).

**גרסת פרסום מוצעת:** `trial-privacy-2026-10-10-v2`; תאריך תחילה: ייקבע בעת הפרסום. כתובת ציבורית מתוכננת: `https://app.editorlm.com/legal/trial-privacy-2026-10-10-v2` (תיווצר רק עם הפרסום). רק חלקים א ו־B נכללים בעמוד הציבורי; ההערות הפנימיות והודעת מסך הכניסה נשארות בנפרד.

**גרסה חיה כיום:** `trial-privacy-2026-10-03-v1`; `https://app.editorlm.com/legal/trial-privacy-2026-10-03-v1`.

**תוספת הייצוא המנהלי מ־2026-10-09** (שהייתה בסעיף ה) שולבה בסעיף 7 של v2; סעיף ה נשאר למטה כתיעוד ההחלטה.

## שינויים מ־v1 — לסקירת הבעלים

| סעיף | v1 (מחשב הלקוח) | v2 (ענן) |
| --- | --- | --- |
| 1 | ״אין בכך מחיקה של הקבצים המקומיים״ | ״...של הקבצים בסביבת העבודה״ |
| 2 | — | שורות חדשות: תוכן סביבת העבודה; מצב הסביבה ושימוש במשאבים; רישומי תפעול ובקרה של הסביבה |
| 3 | ״הקבצים המקומיים״; ״נשמרים מקומית״; ״תיקייה מסונכרנת לענן״; ״מחוץ למחשב״ | ״סביבת העבודה בענן״; אחסון בדיסק מסמכים אישי ב־Microsoft Azure; הדפדפן אינו מקום האחסון; גבולות גישת התפעול לתוכן; כלי הסוכן מותקנים בסביבה ופועלים עם חשבונך אצל הספק |
| 4 | Supabase, Render, Resend, Cloudflare, OpenAI | נוספו Microsoft Azure (אירוח סביבת העבודה) וספקי כלי הסוכן שבחרת; רשימת המדינות ללא ציון מדינת האירוח |
| 5 | אתר בלבד | גם סביבת העבודה בדפדפן משתמשת בעוגיות ובאחסון |
| 6 | ״קבצים מקומיים... בשליטתך״ | מחזור חיי סביבת העבודה: דיסק נשמר ביתרת אפס; ארכוב אחרי 48 שעות; מחיקת ניסיון שלא הומר אחרי 90 יום עם שתי הודעות; ניסיון ריק אחרי 7 ימים; מחיקת סביבה בסגירת חשבון לפי ההיקף שאושר; שמירת דיסק אינה גיבוי מאומת |
| 7 | ״הגן על המחשב״ | ״הגן על הדפדפן והמכשירים״; נוסף מסלול מסירה לבקשה משפטית (החלטת 2026-10-09) |

**עדכון פנימי 2026-10-09:** תוספת הייצוא המנהלי לגרסת הפרטיות הבאה מופיעה בסעיף ה בסוף המסמך. חלקים א ו־B של הגרסה שאושרה נשמרים ללא שינוי.

## א. נוסח מוצע לפרסום בעברית

### מדיניות הפרטיות של EditorLM

**תאריך תחילה:** [ייקבע בעת הפרסום]. **גרסה:** [תיקבע בעת הפרסום].

#### 1. מי אחראי וכיצד פונים

החברה שפרטיה מופיעים להלן מפעילה את EditorLM ואחראית לעיבוד מידע החשבון והשירות המתואר כאן. החברה התאגדה במדינת מסצ׳וסטס, ארצות הברית.

**שם החברה וכתובתה:**

G.O. Markman Holdings LLC\
93 Goodell Street\
Belchertown, MA 01007\
USA

לפניות פרטיות, עיון, תיקון או בקשת מחיקה:

[gilad@markman.co.il](mailto:gilad@markman.co.il)

מסירת מידע לצורך פתיחת חשבון היא לבחירתך ואינה חובה חוקית מצדך. ללא כתובת דואר מאומתת ונתוני האבטחה הנדרשים לא נוכל לפתוח חשבון או לספק שירותים המחייבים כניסה. בחירה שלא להעביר טקסט להטמעה מונעת את ההטמעה ואת החיפוש הסמנטי התלוי בה; אין בכך מחיקה של הקבצים בסביבת העבודה שלך.

#### 2. איזה מידע מעובד ולשם מה

| סוג מידע | מטרה |
| --- | --- |
| כתובת דואר, מזהה חשבון ופרטי אימות וכניסה | פתיחת חשבון, אימות, ניהול גישה, הודעות שירות ותמיכה |
| התוכנית, הזמנות וקודים שמומשו, תוקף גישה, יתרות ורישומי שימוש | הפעלת ההצעה, חישוב שימוש וטיפול בבקשות הארכה |
| גרסת מסמכים שאושרו ומועד האישור | תיעוד ההסכמה לתנאי הניסיון |
| המקורות, המסמכים, הטקסט המעובד והאינדקס שהעלית או יצרת בסביבת העבודה | אחסון ועיבוד בסביבת העבודה האישית שלך לצורך הפעולות שבחרת |
| מצב סביבת העבודה: הפעלה, כיבוי, שימוש בחישוב ובאחסון, מועדי כניסה ועבודה פעילה | הקצאת משאבים, כיבוי אוטומטי, ניצול היתרה, שימור וארכוב הסביבה |
| כתובת רשת, נתוני דפדפן, מועדי בקשות ואירועי תקלה ואבטחה | הגבלת קצב, מניעת שימוש לרעה, איתור תקלות והגנת השירות |
| מזהה מוגן הנגזר מכתובת דואר מאומתת | מניעת ניצול חוזר של ניסיון, גם אחרי סגירת חשבון |
| תוכן פנייה שנשלחה אלינו | מענה, טיפול בתקלה או בבקשת פרטיות |

מזהה מניעת הניסיון החוזר נוצר באמצעות מפתח סודי. הוא מצמצם את החשיפה הישירה של כתובת הדואר, אך אינו מידע אנונימי ואינו הוכחה שמדובר באדם יחיד. ספקי התשתית עשויים לעבד כתובות רשת מלאות גם כאשר מנגנון מסוים של EditorLM שומר מזהה מוגן בלבד.

#### 3. סביבת העבודה בענן והעיבוד החיצוני

EditorLM פועל בדפדפן בתוך סביבת עבודה אישית בענן. המקורות, הטקסט המעובד, המסמכים ואינדקס החיפוש שלך נשמרים בדיסק מסמכים אישי של אותה סביבה, המתארח אצל Microsoft Azure. הדפדפן הוא ממשק בלבד ואינו מקום האחסון. בסיס נתוני החשבון של EditorLM נפרד מסביבת העבודה ואינו מאגר של מסמכי הפרויקט שלך. המרה, זיהוי טקסט ואינדוקס מתבצעים בתוך סביבת העבודה.

סביבת העבודה משויכת לחשבונך בלבד. גישת תפעול לסביבה מוגבלת לתחזוקה, אבטחה, מחזור החיים של הסביבה ובקשות שלך; איננו קוראים את תוכן המסמכים שלך למטרות אחרות, ואיננו משתמשים בו לפרסום או לאימון מודלים.

לצורך הטמעה, קטעי טקסט נשלחים מסביבת העבודה דרך שער EditorLM ל־OpenAI; גם שאילתת חיפוש סמנטי חדשה עשויה להישלח. התוצאות המספריות חוזרות לאינדקס שבסביבת העבודה. אישור השימוש שניתן בעת הגדרת הפרויקט מאפשר תחזוקה אוטומטית כאשר מקורות מתווספים או משתנים.

לפי [תיעוד OpenAI](https://developers.openai.com/api/docs/guides/your-data), נתוני API אינם משמשים לאימון כברירת מחדל, אך לוגים למניעת שימוש לרעה עשויים לכלול תוכן ולהישמר עד 30 יום, עם חריגים משפטיים ואבטחתיים. אין כאן התחייבות לאפס שמירה.

כלי הסוכן המותקנים בסביבת העבודה, כגון Codex, Claude Code או GitHub Copilot, פועלים עם החשבון שלך אצל אותו ספק ועשויים לשלוח אליו טקסט ותמונות מהפרויקט בהתאם להרשאותיך ולהגדרותיך. עיבוד זה כפוף לתנאי אותו ספק ולמדיניות הפרטיות שלו, ואינו נעשה בשמנו. לפני עיבוד מידע של אחרים או מידע רגיש, יש לוודא שיש לך סמכות מתאימה ולהתאים את ההרשאות ואת בחירת הכלים.

#### 4. ספקים ומקבלי מידע

| ספק או מקבל | תפקיד והמידע הרלוונטי |
| --- | --- |
| Microsoft Azure | אירוח סביבת העבודה האישית: מכונה, דיסק המסמכים, רשת ואחסון העברות; קובצי הפרויקט, האינדקס ונתוני התפעול של הסביבה |
| Supabase | אימות, בסיס נתוני חשבונות, זכאות ושימוש, ותשתית שער ההטמעה המעבירה את טקסט הבקשה |
| Render | אירוח שירותי החשבון והכישורים; נתוני בקשות, חשבון ותפעול הדרושים לשירותים אלה |
| Resend | מסירת הודעות כניסה ושירות; כתובת נמען, תוכן ההודעה ומידע על מסירתה |
| Cloudflare | תשתית דומיין ובדיקת אדם באמצעות Turnstile; אותות דפדפן ורשת הנדרשים לבדיקה |
| OpenAI | עיבוד טקסט שנשלח להטמעה ושאילתות התלויות בה |
| ספק כלי הסוכן שבחרת (למשל OpenAI ל־Codex, Anthropic ל־Claude Code, GitHub ל־Copilot) | מקבל טקסט ותמונות ישירות מכלי הסוכן לפי החשבון וההרשאות שלך אצלו; איננו מוסרים לו מידע מצדנו |
| אנשי תפעול ותמיכה מורשים | טיפול בחשבון, בסביבת העבודה, באבטחה ובפניות, לפי הצורך בתפקידם |

[מדיניות Turnstile](https://www.cloudflare.com/turnstile-privacy-policy/) מתארת עיבוד של כתובת IP, נתוני דפדפן וחיבור ומקור האתר לצורך בדיקת תעבורה. Cloudflare מעבדת אותות גם לשיפור השירות בתפקיד עצמאי. אין מדובר רק בכפתור בדפדפן.

מידע עשוי להיות מעובד במדינות שונות, לרבות ארצות הברית ואירופה, בהתאם לספק ולהגדרותיו. אין התחייבות שכל העיבוד נשאר במדינה אחת. נוכל למסור מידע גם כשנדרש לפי דין או לצורך טיפול באירוע אבטחה או הגנה על זכויות, במידה הנחוצה ובהתאם לדין.

#### 5. עוגיות ואחסון בדפדפן

האתר וסביבת העבודה משתמשים במנגנוני כניסה, עוגיות או אחסון בדפדפן לצורך שמירת מצב ההתחברות, קישור הדפדפן לסביבת העבודה שלך, הגנה מפני בקשות מזויפות ואבטחת ההרשמה. רכיבי ספקים, ובהם בדיקת האדם, עשויים לעבד מידע בעת טעינתם. חסימת מנגנונים הכרחיים עשויה למנוע כניסה, הרשמה או פתיחת סביבת העבודה. אפשר לנהל את האחסון באמצעות הדפדפן; מחיקתו אינה מחיקת החשבון או סביבת העבודה.

#### 6. תקופות שמירה, סביבת העבודה וסגירת חשבון

מידע החשבון והשימוש נשמר במהלך פעילות החשבון לצורך השירות, בירור שימוש ואבטחה. סיום ניסיון אינו סוגר או מוחק את החשבון אוטומטית.

דיסק המסמכים של סביבת העבודה נשמר כל עוד החשבון זכאי לשירות, וגם כשהיתרה אפס או שהניסיון הסתיים. סביבה שכבויה 48 שעות רצופות עשויה לעבור לארכוב: המכונה מוסרת ודיסק המסמכים נשמר ומחובר למכונה חדשה בכניסה הבאה. אם בתוך 90 יום מסיום ניסיון לא ניתנו לחשבון מנוי, רישיון או הארכה, דיסק המסמכים ושאר משאבי הסביבה נמחקים לאחר שתי הודעות דואר, כ־30 ימים וכ־7 ימים לפני המחיקה. סביבת ניסיון ריקה, שלא נוצר בה פרויקט ולא הועלה אליה מקור, נמחקת 7 ימים אחרי סיום הניסיון לאחר הודעה אחת. מנוי, רישיון או הארכה שניתנו לפני המחיקה מבטלים אותה. שמירת הדיסק אינה גיבוי מאומת, ועליך לשמור עותק משלך של מסמכים חשובים.

סגירת חשבון ומחיקת סביבת העבודה הן פעולות נפרדות. בבקשת סגירה או מחיקה נפרט מה יוסר, ונמחק רק את ההיקף שאושר; עבודה שכבר החלה מסתיימת לפני המחיקה. הרשמה חדשה באותה כתובת דואר אינה מקבלת גישה לסביבת העבודה של החשבון הקודם.

לאחר סגירת חשבון חינמי, רשומותיו נשמרות למשך שנה קלנדרית לפני שהן מיועדות למחיקה במסגרת נוהל המפעיל. מזהה מניעת הניסיון החוזר נשמר בנפרד למשך שנה ממועד הסגירה. המחיקה אינה בהכרח מיידית ביום פקיעת התקופה; היא מבוצעת בתהליכי התחזוקה. חובה משפטית, מחלוקת, בקשה פתוחה או אירוע שטרם הוכרע עשויים להצדיק שמירת מידע רלוונטי לזמן נוסף.

רישומי ניהול מיועדים לניקוי לאחר שנה; רישומי תקריות לאחר שנה מסיום הטיפול. אמצעי אימות והגבלת קצב קצרי חיים כפופים לתוקף שלהם; חיבור שנשמר בדפדפן יכול להישאר פעיל עד פקיעתו או ביטולו. רישומים הדרושים למניעת ביצוע כפול של פעולות עשויים להישמר כל עוד הצורך קיים.

עותקי גיבוי מוגבלים בגישה ומוחלפים או נמחקים לפי מחזור השמירה שלהם; בקשת מחיקה אינה מבטיחה מחיקה מיידית מכל גיבוי. תקופות השמירה אצל ספקים חיצוניים כפופות גם למדיניותם. עותקים שהורדת או ששמרת בשירות אחר נשארים בשליטתך.

#### 7. אבטחה וזכויות

אנחנו משתמשים בבקרות גישה, אימות, הצפנה בתעבורה, הפרדה בין סביבות העבודה של משתמשים שונים ובקרות למניעת שימוש לרעה. אין מערכת שמבטיחה חסינות מלאה. יש להגן גם על הדפדפן והמכשירים שלך, על הדואר, על חשבונות הספקים ועל העותקים שלך.

אפשר לפנות אלינו לעיון במידע האישי ולבקשת תיקון, וכן לבקש סגירת חשבון או מחיקה. נטפל בבקשה בהתאם לדין החל ולחריגים החלים עליה; ייתכן שנבקש מידע מינימלי לאימות זהותך. זכויות נוספות עשויות לחול בהתאם למקום מגוריך ולדין הרלוונטי. אין לשלוח צילום תעודה או חומר רגיש שלא התבקש. לפניות: [gilad@markman.co.il](mailto:gilad@markman.co.il).

אפשר לפנות אלינו בבקשה משפטית למסירת נתונים גם אם היתרה אפס או שהגישה הרגילה לשירות פקעה. מנהל מורשה יטפל בבקשה לאחר אימות זהות ובעלות ובחינת היקף הבקשה לפי הדין החל. הטיפול במסלול זה אינו מותנה ברכישת מנוי או בטעינת יתרה, ואינו מקנה גישה רגילה לסביבת העבודה. הנתונים שנקבעו למסירה יימסרו באופן מאובטח למבקש המאומת, תוך הגנה על מידע של אחרים ועל סודות אבטחה. נתעד את הטיפול ונשמור את המידע הדרוש לו בהתאם למדיניות השימור ולדין החל. אין בכך הבטחה לשחזור מידע שכבר נמחק כדין.

#### 8. שינויים

נפרסם עדכונים למדיניות עם תאריך וגרסה. על שינוי מהותי במטרות או באופן העיבוד נודיע בדרך מתאימה, ונבקש הסכמה חדשה ככל שנדרש. אין בהסכמה לתנאי שימוש הרשאה בלתי מוגבלת לכל שימוש עתידי במידע.

## B. Proposed English publication text

### EditorLM Privacy Policy

**Effective date:** [Set on publication]. **Version:** [Set on publication].

#### 1. Responsibility and contact

G.O. Markman Holdings LLC, a company organized in Massachusetts, United States, operates EditorLM and is responsible for the account and service data processing described here. Our address is 93 Goodell Street, Belchertown, MA 01007, USA. Contact [gilad@markman.co.il](mailto:gilad@markman.co.il) for privacy inquiries, access, correction or deletion requests.

Providing information to open an account is voluntary, not a legal obligation on your part. Without a verified email address and necessary security information, we cannot open an account or provide authenticated services. Choosing not to transmit text for embedding prevents embedding and dependent semantic searches; it does not delete the files in your workspace.

#### 2. Information and purposes

| Information | Purpose |
| --- | --- |
| Email address, account identifier and authentication/sign-in details | Account creation, verification, access, service messages and support |
| Plan, redeemed invitations/codes, access period, balance and usage records | Delivering the offer, accounting for usage and handling extension requests |
| Accepted document versions and acceptance time | Recording agreement to trial terms |
| Sources, documents, processed text and indexes you upload to or create in the workspace | Storage and processing in your personal workspace for the operations you choose |
| Workspace state: start, stop, compute and storage use, entry times and active work | Resource allocation, automatic stop, balance accounting, retention and archiving of the workspace |
| Network address, browser data, request times, errors and security events | Rate limiting, abuse prevention, troubleshooting and service protection |
| Protected identifier derived from a verified email address | Preventing repeat trial use, including after account closure |
| Information you send in a support request | Responding to support or privacy requests |

The repeat-trial identifier uses a secret key to reduce direct exposure of your email address. It is not anonymous information or proof of a unique person. Infrastructure providers may process full network addresses even where an EditorLM control retains only a protected identifier.

#### 3. Cloud workspace and external processing

EditorLM runs in your browser inside a personal cloud workspace. Your sources, processed text, documents and search indexes are stored on that workspace's personal document disk, hosted on Microsoft Azure. The browser is only an interface, not the storage location. EditorLM's account database is separate from the workspace and is not a repository of your project documents. Conversion, text recognition and indexing run inside the workspace.

The workspace is bound to your account only. Operational access to it is limited to maintenance, security, the workspace lifecycle and your own requests; we do not read your document content for other purposes and do not use it for advertising or model training.

Embedding sends text excerpts from the workspace through the EditorLM gateway to OpenAI; a new semantic-search query may also be transmitted. Numerical results return to the index in the workspace. The usage consent given during project setup enables automatic maintenance when sources are added or changed.

According to [OpenAI's documentation](https://developers.openai.com/api/docs/guides/your-data), API data is not used for training by default, but abuse-monitoring logs may contain content and be kept for up to 30 days, subject to legal and security exceptions. We do not promise zero retention.

The agent tools installed in the workspace, such as Codex, Claude Code or GitHub Copilot, operate with your own account at that provider and may send project text and images to it according to your permissions and settings. That processing is subject to the provider's terms and privacy policy and is not performed on our behalf. Before processing sensitive information or information about others, ensure you have appropriate authority and configure tools and permissions accordingly.

#### 4. Providers and recipients

| Provider or recipient | Role and relevant information |
| --- | --- |
| Microsoft Azure | Hosting of the personal workspace: machine, document disk, network and transfer storage; project files, index and workspace operational data |
| Supabase | Authentication, account/entitlement/usage database, and embedding gateway infrastructure transmitting request text |
| Render | Account and skill-service hosting; request, account and operational data needed for those services |
| Resend | Sign-in and service email delivery; recipient address, message content and delivery information |
| Cloudflare | Domain infrastructure and Turnstile human verification; browser and network signals needed for verification |
| OpenAI | Processing text submitted for embedding and dependent queries |
| The provider of your selected agent tool (for example OpenAI for Codex, Anthropic for Claude Code, GitHub for Copilot) | Receives text and images directly from the agent tool under your own account and permissions; we do not disclose information to it ourselves |
| Authorized operations and support personnel | Account, workspace, security and support administration as needed for their roles |

The [Turnstile policy](https://www.cloudflare.com/turnstile-privacy-policy/) describes processing of IP addresses, browser/connection signals and site origin for traffic checks. Cloudflare also processes signals independently to improve its service. This is not merely a browser button.

Information may be processed in different countries, including the United States and Europe, depending on the provider and configuration. We do not promise processing exclusively in any single country. We may also disclose information where legally required or as necessary and lawful to address security incidents or protect rights.

#### 5. Cookies and browser storage

The website and the workspace use sign-in mechanisms, cookies or browser storage to maintain login state, bind your browser to your workspace, protect against forged requests and secure registration. Provider components, including human verification, may process information when loaded. Blocking essential mechanisms can prevent sign-in, registration or opening the workspace. Browser controls let you manage storage; clearing it does not delete your account or workspace.

#### 6. Retention, workspace and account closure

Account and usage data is kept while the account operates for service delivery, usage inquiries and security. Trial expiry does not automatically close or delete an account.

The workspace document disk is retained while the account is entitled to the service, including when the balance is zero or the trial has ended. A workspace stopped for 48 consecutive hours may be archived: the machine is removed and the document disk is kept and attached to a new machine on your next entry. If, within 90 days after a trial ends, the account has not received a subscription, licence or extension, the document disk and the remaining workspace resources are deleted after two email notices, about 30 days and about 7 days before deletion. An empty trial workspace, in which no project was created and no source was uploaded, is deleted 7 days after the trial ends, after one notice. A subscription, licence or extension granted before deletion cancels it. Retaining the disk is not a verified backup; keep your own copy of important documents.

Account closure and workspace deletion are separate actions. On a closure or deletion request we state what will be removed and delete only the approved scope; work already in progress finishes before deletion. A new registration with the same email address does not receive access to the previous account's workspace.

After a free account is closed, its records are retained for one calendar year before becoming due for deletion through the operator's procedure. A separate repeat-trial identifier is retained for one year from closure. Deletion is performed through maintenance processes and is not necessarily immediate on the expiry date. A legal obligation, dispute, open request or unresolved incident may justify keeping relevant information longer.

Administrative logs become due for cleanup after one year; incident records after one year from resolution. Short-lived authentication and rate-limit records have their own expiry. A remembered browser session may remain active until expiry or revocation. Records needed to prevent duplicate operations may remain while that need persists.

Access-restricted backups are replaced or deleted according to their retention cycle; a deletion request does not guarantee immediate removal from every backup. External providers also apply their own retention policies. Copies you download or keep with another service remain under your control.

#### 7. Security and rights

We use access controls, authentication, encryption in transit, separation between different users' workspaces and abuse-prevention controls. No system is completely immune from security risks. Protect your browser and devices, email, provider accounts and your own copies too.

You may request access to and correction of personal information, account closure or deletion. Requests are handled under applicable law and its exceptions; we may request minimal information to verify your identity. Additional rights may apply depending on your residence and relevant law. Do not send identity-document copies or sensitive material unless requested. Contact [gilad@markman.co.il](mailto:gilad@markman.co.il).

You may submit a legal request for delivery of your data even if your balance is zero or your ordinary service access has expired. An authorized administrator handles the request after verifying identity and ownership and assessing its scope under applicable law. Handling through this route does not depend on purchasing a subscription or loading balance, and it does not grant ordinary workspace access. Data determined for delivery is delivered securely to the verified requester, protecting other people's information and security secrets. We record the handling and retain the information needed for it under our retention policy and applicable law. This is not a promise to recover data already lawfully deleted.

#### 8. Updates

Policy updates will carry a new date and version. We will give appropriate notice of material changes to processing purposes or practices and request renewed consent where required. Agreement to service terms is not unrestricted permission for future data use.

## ג. הודעה קצרה מוצעת למסך הזנת הדואר

הנוסח משולב לפני שדות ההרשמה ורכיב בדיקת האדם, עם קישור למדיניות המלאה מהגדרות השרת. טופס חדש או שמור נחסם אם מדיניות אינה מוגדרת. ההודעה עוסקת בנתוני הכניסה בלבד ואינה משתנה ב־v2; עם פרסום v2 יש לעדכן רק את קישור המדיניות. הודעה זו אינה מחליפה את אישור תנאי ההצעה בעת הפעלת הניסיון.

**עברית:** G.O. Markman Holdings LLC תעבד את כתובת הדואר ונתוני האבטחה שלך לצורך כניסה, ניהול חשבון ומניעת שימוש לרעה, בעזרת ספקי השירות המפורטים במדיניות הפרטיות, ובהם Supabase, Render, Resend ו־Cloudflare Turnstile. מסירת המידע לבחירתך; בלעדיו לא ניתן להשלים כניסה. לעיון במידע, תיקון ופניות פרטיות: gilad@markman.co.il. [מדיניות הפרטיות — יש לקשר לכתובת הציבורית המאושרת].

**English:** G.O. Markman Holdings LLC processes your email and security information for sign-in, account administration and abuse prevention with the providers described in our Privacy Policy, including Supabase, Render, Resend and Cloudflare Turnstile. Providing this information is voluntary; without it, sign-in cannot be completed. For access, correction and privacy inquiries, contact gilad@markman.co.il. [Privacy Policy — link to the approved public URL].

## ד. השלמות פנימיות לפני פרסום — אינן חלק מהמדיניות הציבורית

1. **פרטי המפעיל והדין:** השם, הדואר, ההתאגדות במסצ׳וסטס והכתובת נמסרו בידי הבעלים ב־2026-10-02 ושולבו בנוסח; לא בוצע אימות רישום עצמאי. לבדוק עם ייעוץ מתאים את דרישות הדין לפי קהל ההשקה; אין להסיק תחולת דין או פטור ממנו ממספר EIN. אין כאן אישור משפטי, קביעה שאין חובת רישום/הודעה/ממונה, או הצהרת התאמה ל־GDPR.
2. **ספקים והעברות:** לאמת לפני פתיחה לציבור את חוזי עיבוד המידע, אזורי השירות, הרשאות והעברות בין מדינות. Turnstile מתוכנן ונוסחו כלול לקראת ההפעלה; טרם אומת חיבור ייצור. לא אומת מסלול Zero Data Retention ב־OpenAI ואין להבטיח אותו. **ל־v2:** הבעלים הורה ב־2026-10-10 שלא לציין בנוסח הציבורי את אזור האירוח של Azure או את מדינתו; הנוסח מציין רק את הספק. האזור בפועל מוגדר ב־`infrastructure/azure/workspace_target.py`; משאב ה־OCR הניסיוני באזור אחר אינו חלק מהמוצר. אם יאושר OCR בענן של Azure, יש לעדכן את הטבלה לפני ההפעלה.
3. **ניטור ושמירה:** לתעד את תקופות לוגי האירוח, דואר התמיכה ויצואי הגיבוי. גיבוי Supabase Pro מתוכנן למחזור של שבעה ימים; אין להסיק ממנו מחיקה של יצוא עצמאי. אין להסתפק בנוסח הציבורי הכללי במקום נוהל. ניקוי חשבונות סגורים ורישומים תפעוליים מחייב בעל תפקיד וביצוע; לא לטעון שכולו אוטומטי. לבחון קביעת תקופות קצרות יותר לרישומים שאינם נחוצים עוד.
4. **בדיקת תעבורה בפועל:** לאמת העדר תוכן מקור בלוגים, רשימת עוגיות ורכיבי האתר וסביבת העבודה, היעדר כלי פרסום/ניתוח נוספים והודעות השגיאה. אם יימצאו רכיבים נוספים, לעדכן את הגילוי וההסכמה לפני פרסום. עצם כתיבת המדיניות אינה בדיקת אבטחה.
5. **הפעלה:** לקבל אישור מפעיל ובדיקה משפטית מתאימה, להשלים תאריך/גרסה/כתובות ציבוריות וקישור לתנאי השימוש, ולהציג את ההודעה הקצרה לפני איסוף הנתונים. הסכמה לתנאים, גילוי פרטיות ואישור השימוש/הטמעה הם פעולות נפרדות; אין להציג אישור אחד ככיסוי בלתי מוגבל לכולן.
6. **תנאי פרסום ייחודיים ל־v2 שהבעלים צריך לאשר במפורש:** (א) סעיף 6 מתחייב להודעות דואר לפני מחיקת ניסיון; מנגנון ההודעות והמחיקה לפי מסמך 12 טרם הופעל, ולכן אין למחוק בפועל לפני שההודעות קיימות, או שיש לרכך ל״נודיע מראש״. (ב) סעיף 3 מצהיר שתפעול אינו קורא תוכן מסמכים למטרות אחרות ואינו משתמש בו לאימון; זו התחייבות חדשה שיש לאשר, ויש לוודא שגישת התפעול והלוגים בפועל תואמים אותה. (ג) ציון Microsoft Azure כמארח, ללא אזור או מדינה (החלטת הבעלים 2026-10-10). (ד) ״הפרדה בין סביבות העבודה״ בסעיף 7 נסמכת על מכונה ודיסק נפרדים לכל חשבון; פרק 13 מציין שבידוד דיירים מלא עדיין לא הושלם, ולכן הנוסח נמנע מהבטחת בידוד מלא.

### בסיס עובדתי ומקורות לעורך

החלטת מוצר נוספת מ־2026-10-09 והנוסח המוצע לה נמצאים בסוף המסמך. הם אינם חלק מגרסת הפרסום `trial-privacy-2026-10-03-v1` או מתצוגת ה־HTML ההיסטורית.

- [תוכנית ההכנות](02_Preparation_Without_Development_HE.md), [מימוש הניסיון](05_Stage_3_Web_Trial_And_Release_HE.md), [כללי השמירה בקוד](../../gateway/supabase/baseline/006_manual_retention.sql), [זהות ניסיון ותפוגתה](../../gateway/supabase/baseline/011_trial_activation.sql), [כניסה לאתר](../../gateway/account-service/website_signin.py).
- [OpenAI — Data controls](https://developers.openai.com/api/docs/guides/your-data) ו־[Cloudflare — Turnstile privacy policy](https://www.cloudflare.com/turnstile-privacy-policy/) נפתחו ונבדקו ב־2026-10-02 לצורך גילוי עיבוד הספקים. אין בכך אימות ההגדרות בחשבונות המפעיל.
- [הרשות להגנת הפרטיות — חובת יידוע](https://www.gov.il/BlobFolder/legalinfo/duty_to_notify/he/notify13.pdf): תוצאת החיפוש הרשמית שנבדקה ב־2026-10-02 מפרטת יידוע על רצוניות, מטרה, בעל שליטה, נמענים וזכויות עיון ותיקון. פתיחת קובץ המקור בכלי הגלישה נכשלה; אין להציג את המסמך המלא ככזה שנבדק או את הטיוטה כחוות דעת על תחולת הדין.

## ה. תוספת לגרסת הענן הבאה — ייצוא מנהלי, 2026-10-09

**נוסח מלא לעיון, 2026-10-10:** [מדיניות פרטיות לענן ולקרדיטים — עברית ואנגלית](07_Cloud_Privacy_Policy_Candidate_HE_EN.html). הטיוטה משלבת אחסון פרויקטים אישי ב־Azure, שירות חשבון ב־Azure, Supabase להזדהות/חשבונות ושער ההטמעה, עיבוד OCR ב־Azure Document Intelligence, תקופות שימור הניסיון והייצוא המנהלי. ב־2026-10-12 אומת ששירות הכישורים החדש מותקן על שרת Azure המבודד, והטבלה בתצוגת המועמד עודכנה בהתאם. שירותי Render של המערכת הקיימת לא שונו. הטיוטה עדיין ממתינה לאישור פרסום. הושמטה ההצהרה המספרית הישנה על שמירת נתוני OpenAI, משום שלא בוצע אימות ספק עדכני במסגרת הכנה זו; לא הובטחה מדיניות שמירה אחרת. זו אינה מדיניות מפורסמת, חוות דעת משפטית או הוכחה שהתצורה/נוהלי השימור הושלמו. נתיבי האתר, המסמך ההיסטורי ומזהי ההסכמה שלו לא השתנו.

**מעמד:** הבעלים אישר מסלול ייצוא ידני בידי מנהל לבקשה משפטית מתועדת גם ביתרת אפס, לאחר אימות זהות ובעלות. זהו אישור מדיניות מוצר; ההסדר טרם מומש או פורסם ואינו קביעה משפטית. הנוסחים הבאים מיועדים להוספה לסעיף 7 בגרסה החדשה, לאחר השלמת הנוהל ובדיקת הפרטיות המתאימה. לא משנים את הגרסה שפורסמה, את מזהה ההסכמה או את תצוגת ה־HTML שלה. שינוי זה אינו משלים את יתר ההתאמות הנדרשות במדיניות לגרסת הענן.

**נוסח מוצע בעברית:** אפשר לפנות אלינו בבקשה משפטית למסירת נתונים גם אם יתרת הקרדיטים אפס או שהגישה הרגילה לשירות פקעה. מנהל מורשה יטפל בבקשה לאחר אימות זהות ובעלות ובחינת היקף הבקשה לפי הדין החל. הטיפול במסלול זה אינו מותנה ברכישת מנוי או בטעינת קרדיטים, ואינו מקנה גישה רגילה לעורך. הנתונים שנקבעו למסירה יימסרו באופן מאובטח למבקש המאומת, תוך הגנה על מידע של אחרים ועל סודות אבטחה. נתעד את הטיפול ונשמור את המידע הדרוש לו בהתאם למדיניות השימור ולדין החל. אין בכך הבטחה לשחזור מידע שכבר נמחק כדין. לפנייה: [gilad@markman.co.il](mailto:gilad@markman.co.il).

**Proposed English wording:** You may contact us with a legal request for delivery of data even if your credit balance is zero or ordinary service access has expired. An authorized administrator will handle the request after verifying identity and ownership and assessing its scope under applicable law. This process does not require a subscription purchase or credit top-up and does not provide ordinary editor access. Data approved for delivery will be provided securely to the verified requester, with safeguards for other people's information and security secrets. We will record the handling of the request and retain the information needed for it under the retention policy and applicable law. This does not promise recovery of information already lawfully deleted. Contact [gilad@markman.co.il](mailto:gilad@markman.co.il).

**קבלה ופרסום:** [הנוהל המנהלי במסמך 13](13_Operations_and_Retention.md#manual-legal-data-delivery-including-zero-balance-and-archived-workspaces) מפרט אימות זהות ובעלות, החזקת שימור באתר עם MFA, העתק קריאה בלבד מהדיסק האישי, תחימת נתונים, בדיקת סודות, מסירה מאובטחת וניקוי עותקי ביניים. הקוד והבדיקות המקומיות של ההחזקה אינם קבלה של מסירת נתונים בפועל מסביבה בארכיון; זו נדרשת לפי מסמך 11 סעיף 7. יש לקבוע גרסה ומועד תחילה חדשים, הודעה והסכמה ככל שנדרשות. אין לטעון שהנוסח נבדק משפטית או שהמסלול פעיל לפני השלמתם.
