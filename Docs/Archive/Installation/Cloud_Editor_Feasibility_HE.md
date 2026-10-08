> Archived 2026-10-08. Historical plan/evidence; original status statements below describe their own checkpoint. Current implementation: Project Book; remaining acceptance: chapter 9; dated deployment evidence: chapter 11.

# בדיקת היתכנות: EditorLM בדפדפן

תאריך: 7 באוקטובר 2026. העורך נשאר בסביבת פיתוח מקומית; עדכון שירות ההתחברות נפרס בענן. אין אירוח עורך בענן, Coder מרובה משתמשים או גרסת מתקינים חדשה.

## התאמות בענף נפרד

באישור הבעלים נוצר `codex/cloud-transition`. נוספה התחברות לעורך דפדפן באמצעות אישור באתר ואיסוף הסשן מסביבת העבודה עם PKCE, בלי כתובת חזרה שולחנית או הפניה שרירותית. המסלול השולחני נשמר. ההתחברות מבוטלת ביציאה, בהחלפת חשבון או בסגירת המארח; סשן תקין נשמר ב־SecretStorage דרך נעילת החשבון הקיימת. המיומנויות נשארות בשירות המאומת ונמשכות בכלי, לפי החלטת הבעלים.

קומפילציית TypeScript, ‏50 בדיקות לקוח ממוקדות ו־253 בדיקות שירות החשבון עברו. אין שינוי סכמת נתונים. באישור הבעלים פורסמו רק ארבעת קובצי שירות החשבון בקומיט `d2d40f40958b9cf9e7fb0befe5d176ba3600f83e` על `main`, בלי ארבעת השינויים המקומיים הקודמים שלא פורסמו. CI מספר `37542066494` עבר, כולל בדיקות PostgreSQL/Auth אמיתיות בסביבה זמנית. Render פרס אוטומטית לאחר CI: ‏`dep-db2nk1tg1s2s73fcc3vg`, התחלה 01:45:27 והגעה ל־Live ב־01:46:34 לפי שעון ישראל. לא הופעלה פריסה ידנית נוספת.

בדיקה חיה אישרה health ועמוד השלמת התחברות, יצירת ניסיון כניסה שולחני ודפדפני, המתנה לפני אישור, דחיית PKCE שגוי ודחיית ערבוב מסלולים. קבלה: `.test-runtime/cloud-editor-poc-20261007/live-signin-smoke.json`. אלה בדיקות מסלול ללא חשבון; הן אינן הוכחה לכניסה מלאה של משתמש.

הלקוח נבנה ונקרא כהרחבה לא ארוזה מתיקיית הרחבות ניסוי נפרדת תחת `/tmp/editorlm-cloud-poc-20261007/development-extensions`; ה־VSIX והמתקינים נשארו 2.6.47 ללא שינוי. תיקיית הבדיקה החדשה היא `auth-workspace`, ללא מסמכי המשתמש שהוסיף לתיקיית הניסוי הקודמת. כפתור הכניסה בעורך פתח את האתר והציג את מזהה סביבת הדפדפן התואם בשני הצדדים. נבחר חשבון הניסיון שהבעלים ציין, והאתר עבר למסך הזנת קוד המייל. לאחר שהבעלים הזין את הקוד, האתר הציג אישור חיבור והעורך הציג חשבון רשום ומסלול ניסיון פעיל. זהות חשבון הניסיון אומתה במסך החשבון, והחיבור נשמר לאחר רענון הדפדפן. אתחול פרויקט, MCP ועיבוד נשארים לבדיקה; הבעלים אישר Trust; ההקמה נתקלה בחסם חבילות Linux המתואר בהמשך. סקריפטי ההפעלה והקבלה נמצאים בתיקיית הניסוי המוחרגת.

## הכנת הקמה ב־Linux — טרם פורסמה

אחרי אישור Trust, הקטלוג לא הציג סוכנים: החוזה והחבילות החתומות הקיימים תומכים ב־Windows וב־macOS בלבד. ההודעה הכללית על חיבור לאינטרנט אינה אבחון של תקלה ברשת. אין לעקוף חתימות או להתחזות למערכת הפעלה אחרת כדי להמשיך.

בענף הענן הוכנה תמיכה מפורשת ב־Linux: הלקוח מבקש קטלוג Linux, והשירות מחזיר חבילות Linux רק לבקשה מפורשת כזו. החבילות חייבות להיות נפרדות מחבילות שולחניות; ערבוב מערכות באותה חתימה נדחה. קטלוג ברירת המחדל וטביעתו נשארים זהים ללקוחות הקיימים, וגם בחירת הגרסה האחרונה ב־Windows אינה בוחרת חבילת Linux. אימות חתימות והרשאות נשאר פעיל.

נבנו מועמדים לא חתומים 2.3.6 ל־Linux x64 בלבד: editorlm.core, provider.codex, provider.claude-code. גרסת קוד הפיתוח הועלתה ל־2.6.48, שהיא גם רצפת הלקוח של המועמדים. הבונה משתמש בדגל מפורש --linux-preview; חבילות Mac/Windows הרגילות נשארות כפי שהן. המועמדים בתיקייה `.test-runtime/cloud-editor-poc-20261007/linux-capability-candidates`. לא נחתמו או פורסמו חבילות, לא נפרס שירות המיומנויות ולא נבנה VSIX או מתקין חדש. העורך החי עדיין משתמש בבניית ההתחברות הקודמת.

נתיב Python המנוהל ופקודת Python במעטה פרויקט הותאמו ל־Linux ו־XDG_DATA_HOME; מסך ההקמה מתאר אחסון בסביבת העבודה ולא מבטיח שהקבצים נשארים במחשב הדפדפן. אין בכך התקנת Python או OCR. בסביבת WSL הנוכחית חסרים Python 3.12, ספריות עיבוד המסמכים ו־Tesseract; Node עם SQLite זמין. מיפוי Writer/Calc נשאר במפורש מוגבל לפלטפורמות שנתמכו ונבדקו קודם.

אימות: קומפילציה, 56 בדיקות יכולות/הקמה/Windows/macOS, שתי בדיקות Linux על Node של code-server ב־WSL, 26 בדיקות ממשק/אבחון לאחר תיקון הנתיבים, וכל 129 בדיקות שירות המיומנויות עברו. אלה בדיקות הכנה וחוזים; אין עדיין אתחול חי, כלי MCP ב־Codex, קליטת מקור או אחזור בחשבון הניסיון. להמשך נדרשים חתימה ופרסום של המועמדים אחרי בדיקת פניות הגרסה, פריסת התאמת השירות, ועדכון והכנת סביבת Linux לניסוי. אין מיגרציה או שינוי למתקינים הקיימים.

## דרישת המוצר

המשתמש נכנס לאתר ומפעיל את EditorLM בלי להתקין VS Code, Coder, Docker, הרחבות או סוכנים במחשב שלו. רכיבי ההרצה מותקנים בשרת. המשתמש מתחבר לחשבונות הסוכנים בתהליכים הרשמיים שלהם.

הבעלים הבהיר ששימוש בטלפון אינו נדרש. הבדיקה והמשך התכנון מתמקדים בדפדפן במחשב.

הבעלים אישר ניסוי היתכנות נפרד עם שני פאנלי הסוכנים וקובץ דמה, ובהמשך חידש את הבדיקה עם Codex תחילה. התחברות Codex ועריכת קובץ דמה הושלמו; Claude עדיין ממתין לבדיקה. לא הועתקו אישורים או מפתחות מחשבונות קיימים.

## מה נבדק

| רכיב | גרסה | תוצאה |
| --- | --- | --- |
| code-server | 4.140.0, Linux amd64 | הותקן מההפצה הרשמית ונפתח ב־Chrome. SHA-256 של הארכיון אומת מול נתוני ההפצה. |
| Codex, הרחבת OpenAI | 26.5908.31748, Linux x64 | הותקנה מ־Open VSX; התחברות ChatGPT הושלמה באמצעות CLI רשמי באותו פרופיל ניסוי. הודעה בפאנל הובילה לקריאה ועריכה של קובץ הדמה, והשינוי אומת על הדיסק. ההתחברות והיסטוריית השיחה נשמרו לאחר רענון הדפדפן. |
| Claude Code, הרחבת Anthropic | 2.1.292, Linux x64 | הותקנה מ־Open VSX; הפאנל מציג התחברות באמצעות מנוי Claude, חשבון Console וספקים נתמכים. ההתחברות לא הושלמה. |
| EditorLM | VSIX קיים 2.6.47, ללא שינוי | ההרחבה נטענה; לאחר שהבעלים התקדם מעבר להסכמות, ניסיון ההתחברות הציג `Website sign-in could not be opened. Try again.`. אין התחברות או אתחול פרויקט. |
| מציג Office התלוי בהרחבה | VSIX קיים 0.86.5 | ההתקנה הצליחה. פתיחת מסמכי Office לא נבדקה. |
| עריכת טקסט | `cloud-test.txt` | קובץ דמה בעברית ובאנגלית נפתח ונערך בדפדפן. תוכן השינוי אומת בקובץ שעל מערכת הקבצים של השרת המקומי. |

עצם טעינת הפאנלים אינה מוכיחה ששיחה, אישור פעולות, שינוי קבצים בידי הסוכן או שימור כניסה עובדים מקצה לקצה.

### בדיקת Codex עם חשבון אישי

הבעלים הפעיל בחשבון ChatGPT את אפשרות ההתחברות בקוד מכשיר ואישר התחברות באתר הרשמי. אתר ההתחברות הציג הצלחה, אך הפאנל נשאר בהמתנה במספר ניסיונות; לאחר שהופיעה תיבת שיחה, הבקשה הראשונה נכשלה בשגיאת רענון הרשאה. לכן מסלול קוד המכשיר עדיין אינו מאומת לעבודה אמינה בניסוי זה.

לאחר אישור הבעלים לעבור להתחברות רגילה, הופעל `codex login` מתוך הבינארי הרשמי של ההרחבה, עם אותו `HOME` ו־`CODEX_HOME` של הניסוי. ההתחברות חזרה לשרת המקומי ב־`localhost:1455`, התהליך דיווח הצלחה, ו־`codex login status` אישר התחברות באמצעות ChatGPT. זהו מסלול שנבדק כשהדפדפן והשרת נמצאים באותו מחשב; אין בכך אימות של חזרה מ־OAuth לשרת ענן מרוחק.

בקשת ניסיון חוזר בפאנל Codex הוסיפה בדיוק את השורה `Codex browser test passed.` לקובץ `/tmp/editorlm-cloud-poc-20261007/workspace/cloud-test.txt`. תוכן הקובץ הקודם, לרבות העברית, נשמר ואומת בקריאה ישירה מהדיסק. לא נבחרו מודל או רמת חשיבה, ולא שונו הרשאות הסוכן לצורך הבדיקה. לאחר רענון הדפדפן הוצגו תיבת שיחה והיסטוריית המשימה ללא כניסה נוספת. לא נבדקה הפעלה מחדש של WSL או של שרת העורך. צילום התוצאה: `.test-runtime/cloud-editor-poc-20261007/codex-browser-success.jpg`.

לאחר רענון הדפדפן, EditorLM ופאנל Codex נטענו שוב וקובץ הדמה נפתח עם השינוי שנשמר. צילום הבדיקה נשמר ב־`.test-runtime/cloud-editor-poc-20261007/browser-editor.jpg` (תוצר ניסוי מקומי, מוחרג מ־Git). בדיקת `bash -n` עברה לשני הסקריפטים, `git diff --check` עבר, ונבדקה נוכחות שורת העריכה והעברית בקובץ שעל השרת. הניסוי המותקן השתמש בחבילות קיימות ללא אריזה; בדיקות הבנייה של הענף החדש מתועדות בנפרד לעיל.

## סביבת הבדיקה והגבולות שלה

### חסם התחברות EditorLM בדפדפן

לאחר בדיקת Codex, הבעלים ניסה להתחבר ל־EditorLM והתקבלה הודעת פתיחת אתר כללית. בדיקת הקוד מצאה שהלקוח (`src/gateway/accountService.ts`, `desktopCallback.ts`) וגם שירות החשבון (`gateway/account-service/desktop_signin.py`, `desktop_routes.py`) מתירים רק חזרה מסוג `vscode://editorlm.editorlm/auth-callback?windowId=<id>` לחלון VS Code שולחני. כתובת חזרה של עורך דפדפן אינה נתמכת בחוזה הנוכחי. הודעת הממשק מסתירה את החריגה המקורית, ולכן סיבת החריגה המדויקת בזמן ריצה לא נלכדה; אי־התאימות בחוזה ההתחברות אומתה בקוד. פתיחת האתר ידנית לבדה אינה משלימה חיבור לפרופיל העורך.

אי־התאימות טופלה במסלול אישור ואיסוף נפרד המתואר לעיל, תוך שימור PKCE והמאמת השולחני הקיים. השירות נפרס והלקוח הלא־ארוז פתח בהצלחה את אישור האתר; לאחר הזנת קוד המייל בידי הבעלים הושלם חיבור החשבון לעורך. לא הועתקו אישורי חשבון. כלי EditorLM והמיומנויות עדיין לא נבדקו בפאנל Codex משום שהפרויקט לא אותחל.

- Docker Desktop היה מותקן אך נכשל בהפעלת המנוע בגלל שגיאה מקומית בקובץ `dockerInference`. לא בוצע איפוס או שינוי בהתקנת Docker.
- הבדיקה בוצעה ב־Ubuntu 22.04 הקיים תחת WSL, עם תיקיית בית ופרופיל הרחבות נפרדים. זו הפרדה של נתוני ניסוי, **לא בידוד אבטחתי של משתמשי שירות**: התהליך רץ כמשתמש WSL הקיים ול־WSL יש גישה למערכת המארחת.
- שרת הבדיקה מאזין רק ב־`127.0.0.1:18763`, עם סיסמת ניסוי אקראית. לא נפתח שירות ציבורי, חשבון ענן, דומיין או משאב בתשלום.
- נתוני ההרצה: `/tmp/editorlm-cloud-poc-20261007` בתוך Ubuntu. זו תיקייה זמנית, לא אחסון ייצור מתמיד.
- סקריפטי ההקמה וההפעלה: `.test-runtime/cloud-editor-poc-20261007/setup.sh` ו־`start.sh` במאגר הפיתוח, בתיקייה מוחרגת מ־Git. הסקריפט הראשוני מתקין את העורך ושני הסוכנים; EditorLM ומציג Office הותקנו לאחר מכן מה־VSIX הקיימים.
- קובץ הדמה: `/tmp/editorlm-cloud-poc-20261007/workspace/cloud-test.txt`. לא הועברו מקורות לקוחות ולא אותחל מעטה פרויקט במאגר הפיתוח.
- הניסוי המותקן נשאר בגרסה ובמתקינים הקיימים. התאמות הקוד החדשות מבודדות בענף; אין פריסת אחסון ענן או שינוי לפרויקטים מקומיים קיימים.

## Coder ו־VS Code הרשמי

Coder מנהל סביבות עבודה בשרת; הוא אינו דורש התקנה במחשבי הלקוחות כדי להשתמש בעורך הדפדפן. ניתן לשלב בו code-server. התקנת Coder וניהול סביבות באמצעותו לא נבדקו בניסוי זה.

Microsoft מציינת בתיעוד VS Code Server כי אירוחו כשירות אינו מותר. קיומו של מודול VS Code Web ב־Coder אינו כשלעצמו הרשאה להציע את הפצת Microsoft כחלק משירות ללקוחות. מסלול הבדיקה המומלץ הוא Coder עם code-server בקוד פתוח. תנאי הפצה ואירוח של ההרחבות נבדקים בנפרד מרישיון העורך.

## השלמת הבדיקה

1. משלימים התחברות ובדיקת עריכה עם Claude, ומבררים את כשל קוד המכשיר של Codex לפני בחירת מסלול ההתחברות בענן.
2. בדיקת קריאה ועריכה עם Codex ושימור כניסה לאחר רענון הושלמו. נותר לבדוק אישורים לפעולה שדורשת אישור, חידוש עבודה לאחר הפעלה מחדש, ואותן בדיקות עם Claude.
3. בודקים התחברות EditorLM ואתחול פרויקט בדיקה נפרד, כלי MCP, עיבוד מקור דמה, אחזור, פתיחת קישורי PDF ויצירת מסמך. טעינת מסך ההסכמות אינה אימות של פעולות אלה.
4. לצורך בדיקת ענן אמיתית בוחרים שרת ותקציב מאושרים, מתקינים את התשתית בצד השרת, ומפעילים סביבת משתמש מבודדת עם HTTPS ואחסון מתמיד. בודקים תהליכי חזרה מהתחברות OAuth כשהדפדפן והשרת במחשבים שונים.
5. לפני שירות ללקוחות משלימים הפרדת משתמשים, הגנת אישורי כניסה, גיבוי, הקצאת משאבים ועצירת סביבות לא פעילות; בודקים רישיונות Coder וההרחבות ואת שינוי מדיניות אחסון המקורות בענן. אלה אינם מאושרים כמימוש מוצר באמצעות ניסוי זה.

## תיעוד רשמי שנבדק

- [code-server והפצתו ברישיון MIT](https://github.com/coder/code-server)
- [שילוב code-server בתוך Coder](https://coder.com/docs/code-server/coder)
- [מגבלות VS Code Server כשירות](https://code.visualstudio.com/docs/remote/vscode-server#_can-i-host-the-vs-code-server-as-a-service)
- [התחברות Codex וקוד מכשיר](https://learn.chatgpt.com/docs/auth)
- [הרחבת Codex](https://learn.chatgpt.com/docs/codex/ide)
- [הרחבת Claude Code](https://code.claude.com/docs/en/vs-code)
- [תנאי אירוח Claude Code והתחברות המשתמש](https://code.claude.com/docs/en/legal-and-compliance)

## פרסום חבילות ניסוי Linux — 2026-10-07

הבעלים אישר לפרוס את תמיכת Linux ולפרסם את שלוש חבילות הניסוי. החבילות `editorlm.core`, `provider.codex` ו־`provider.claude-code` בגרסה `2.3.6` נחתמו במפתח הפרסום הקיים ונבדקו מול מפתח האמון. הן מיועדות ל־Linux x64 וללקוח `2.6.48` ומעלה בלבד; החבילות הקודמות נשארות ללא שינוי. קובצי החתימה והפרסום שמורים בתיקיית הניסוי המוחרגת.

פריסת השירות נעשית מענף `main` באמצעות הפריסה האוטומטית לאחר CI, דרך עותק עבודה מבודד שאינו כולל את השינויים המקומיים האחרים. ניסיון `5953dfe0` עבר את בדיקות השירות אך נכשל בבדיקת מלאי ה־baseline ההיסטורי, משום שנוספו אליו מעטפות ללא נכסים. התיקון `a193e395` מסיר את העותקים המיותרים מהארכיון; מעטפות אלה נמסרות דרך קטלוג בסיס הנתונים ואין להן נכסי הורדה. ה־baseline לא שונה, לא הורץ על שירות חי, ונבדק מחדש מקומית. פרסום הנתונים מותנה בפריסה מוצלחת של סינון Linux כדי להגן על לקוחות שולחניים ישנים.

העותק הלא־ארוז בעורך הניסוי עודכן ל־`2.6.48`. מסך ההקמה מציין שקריאת סריקות עדיין אינה זמינה בסביבה זו. קומפילציה ו־24 בדיקות מקומיות עברו (בדיקה ייעודית ל־Linux מדולגת ב־Windows); בדיקות Linux מורצות בנפרד ב־WSL. אין שינוי למתקינים שפורסמו.

הפריסה החוזרת הושלמה: CI של השירות `37544977080` ושל החשבונות `37544977043` עברו; Render סימן את `a193e395931b8f20a99b0f6883e97b311ac70af4` כ־Live בפריסה האוטומטית `dep-db2o1nbrjlhs73flnen0`. לאחר מכן פורסמו רק שלוש רשומות `2.3.6` ב־Supabase, בעסקה המאמתת את תוכן המעטפות המדויק. לא בוצעו שינויי הרשאות, סכימה או פרויקט קיים. השוואת מזהים, גרסאות, סטטוסים וטביעות אישרה שכל 34 הרשומות הקודמות נשארו ללא שינוי. בדיקת `/healthz` החזירה `ok`, קטלוג מיומנויות `184` ומאגר תקנות `1.0.1`.

בדפדפן נטען הקטלוג המאומת והופיעו שתי אפשרויות הסוכן. ההתחברות הקודמת ל־Codex נשמרה; הבעלים השלים גם התחברות ל־Claude ונצפה פאנל שיחה פעיל. הוכנו בחירות Codex ו־Claude ושפות עברית לבדיקת ההקמה. שתי בדיקות Linux ב־WSL עברו. חיבור כלי MCP עצמם עדיין דורש השלמת ההקמה ואימות קריאה בפועל; התחברות לפאנל אינה הוכחה להפעלת הכלים.

### תיקון תלות Codex והשלמת הגדרת הכלים

בבדיקה החיה Claude עבר אימות כלים, אך Codex נשאר ממתין בשלב התקנת התוסף. גרסת OpenVSX המותקנת (`26.5908.31748`) אינה מצהירה על תלויות הרחבה, בעוד רשימת התלויות השולחנית של EditorLM דרשה `openai.codex-audio`. בענף הענן Linux משתמש כעת בתלויות ממניפסט ההרחבה הרשומה; בהתקנה חדשה VS Code מתקין את התלויות המוצהרות של ההרחבה. הרשימה הקיימת ל־Windows ו־macOS נשמרה. המימוש עדיין מאמת את הרישום ואת פעולת MCP, ואינו מסתפק בקיום קובצי ההרחבה.

לאחר טעינה מחדש והפעלה חוזרת של Codex הממתין, העורך הציג השלמת התקנה ושתי שורות `Local tools and MCP configuration verified`. האימות כולל קריאת הרישום, תהליך stdio, רשימת כלים וגישור לפרויקט; הוא אינו מאמת את חשבון הסוכן. קומפילציה ו־34 בדיקות חיבור/יכולות עברו ב־Windows (בדיקה ייעודית ל־Linux מדולגת שם), ושבע בדיקות עברו בתוך WSL Linux. לא נארז VSIX חדש ולא שונו המתקינים שפורסמו.

בדיקת פאנל Codex הושלמה ב־2026-10-07 בשעה 02:23 (ישראל): בקשת קריאה בלבד הפעילה `get_project_workflow` ו־`editorlm_project_status`. פלט הכלי נפתח ונבדק בפאנל: `initialized: true`, אפס מקורות רשומים, חשבון פעיל ו־`managedSkillsAllowed: true`. לא התבקש עיבוד מקורות או הטמעה. צילום ההוכחה שמור בקובץ הניסוי המוחרג `codex-tools-verified.jpg`. כפתור ״סיום״ סגר את ההקמה והפרויקט נשאר מוגדר. חיבור Claude עבר בדיקת MCP המקומית והבעלים קיבל תשובת שיחה; הפעלת כלי דרך שיחת Claude ועיבוד/אחזור מסמך עדיין אינם מאומתים.

### סביבת Python, OCR והמרת PDF מקומית — 2026-10-07

ה־PDF שהבעלים הוסיף נרשם, אך ההמרה האוטומטית הראשונה נכשלה משום ש־Python הפרטי טרם הותקן בניסוי. הותקן Python `3.12.10` מהפצת `astral-sh/python-build-standalone`, גרסת `20250409`, עם אימות SHA-256 שפרסם המפיץ. ספריות המסמכים הותקנו לפי `installer/python-requirements-runtime.txt`, בנתיב הפרטי של סביבת הניסוי בלבד.

לבקשת הבעלים נוסף Tesseract `5.5.3`, חבילת conda-forge `linux-64/tesseract-5.5.3-h7618cdf_0.conda`, באמצעות micromamba `2.9.0-0` הרשמי שטביעתו אומתה. התלויות נשמרות בתיקייה נפרדת מתחת ל־runtime של הניסוי; חבילות Ubuntu והסביבה המארחת לא שונו. קובצי `eng`, `heb`, `osd` הורדו מה־commit הקבוע ומהטביעות שבמניפסט OCR של המאגר. שתי תמונות דמה נבדקו בהצלחה: טקסט אנגלי וספרות, וטקסט עברי. רשימת החבילות המדויקת וקבלות האימות נשמרו ביומני סביבת הניסוי; סקריפטי ההקמה נשמרו תחת `.test-runtime/cloud-editor-poc-20261007/`.

חידוש ההמרה בוצע דרך `editorlm_start_source_ocr`, ללא עריכת כלים או רשומות בתוך הפרויקט. כלי מצב הפרויקט דיווח: המרה הסתיימה, מקור אחד כשיר להטמעה ומוטמע, 17 מקטעים, ללא חובות השלמה חובה בכיסוי הנוכחי. `processedSources` עדיין אפס ו־`sourceProcessingComplete` עדיין false: לא בוצעו סקירת תוכן או תיאור מקור בידי סוכן, ולכן אין לטעון לעיבוד מלא. הבדיקה אינה מוכיחה שה־PDF שהועלה נזקק ל־OCR; רכיב OCR נבדק בנפרד על תמונות הדמה, תוך שימור מסלול הטקסט המקורי במסמך.

מסך ההקמה ב־Linux בודק כעת את זמינות מנוע OCR ושפות `eng` ו־`heb` לפני הצגתן ככלולות. קומפילציה ו־23 בדיקות ממשק עברו. זו עדיין סביבת WSL מקומית אחת, ללא Coder רב־משתמשים, שרת לקוחות או מתקינים חדשים.

### השלמת OCR, מציג Markdown ובדיקת תור Codex — 2026-10-07

בניסיון OCR של המקור השני נמצאה תלות נוספת של Tesseract: נתיב `tessdata` הפרטי הכיל שפות, אך חסרו בו תיקיות `configs` ו־`tessconfigs` מחבילת המנוע. נוספו קישורים לתיקיות אלה בתוך runtime הניסוי, ובדיקת הדמה הורחבה להפעלה עם `txt tsv` ולאימות יצירת שני קובצי הפלט. לאחר אישור מפורש של הבעלים להפעלה חוזרת על המקור השני, ההמרה וההטמעה הסתיימו. כלי המצב דיווח על שני מקורות כשירים ומוטמעים ו־20 מקטעים; `processedSources` נשאר אפס. לא נערכה סקירת תוכן בידי סוכן ולא נטען לעיבוד מלא. קובצי המקור לא שונו.

מציג Markdown הקיים `editorlm.rtf-markdown-editor` בגרסה `3.3.8` הותקן מה־VSIX המקומי המאומת, ללא בניית עורך נוסף. קובץ הדמה `work/RTL-preview-test.md` נפתח בעורך ברירת המחדל ונבדקו חזותית כותרות, עברית ואנגלית, רשימה וטבלה. בדיקת DOM אישרה `direction: rtl` ו־`text-align: right` בכותרת. סקריפט עדכון העותק הלא־ארוז שומר כעת גם רישומי הרחבות נוספות שכבר הותקנו בניסוי.

תיקון התור הקיים (`codexQueuePatch.ts`) כלול גם בעותק הפיתוח של הניסוי, אך בכוונה מופעל רק ב־Windows ובמשפחת `26.930`. סביבת Linux מריצה `openai.chatgpt 26.5908.31748`, ולכן מדלגת עליו. בקוד הספק נמצא עדיין מטפל שחרור נעילה ללא ערך חזרה, אך מתאם התור שונה מהמבנה שהותר לתקן, ואין להסיק מכך לבדו שאותה תקלה מתרחשת. לא שונו קובצי הספק ולא הורחב תחום התיקון.

בבדיקה חיה נשלחה בקשת דמה להרצת `sleep 35` ללא קריאת קבצים, ובזמן הריצה נוספו שתי הודעות באמצעות `Queue`. שלוש התשובות `QUEUE_FIRST_DONE`, `QUEUE_SECOND_DONE`, `QUEUE_THIRD_DONE` התקבלו לפי הסדר, התור התרוקן והפאנל חזר למצב שאינו עובד. התקלה לא שוחזרה בתרחיש זה; זו אינה הוכחה לכל תרחישי התור, חידוש חלון או החלפת בעלות על שיחה. צילום משותף של תוצאת התור ומציג RTL נשמר ב־`.test-runtime/cloud-editor-poc-20261007/rtl-and-codex-queue-verified.jpg`.

מול צילום רשימת ההרחבות השולחנית שמסר הבעלים, מותקנות בניסוי חמש הרחבות: EditorLM, Codex, Claude Code, Office Viewer ו־RTF Markdown Editor. עדיין לא הותקנו בו Email Reader, Copilot RTL ו־Print. מניפסט גרסת Codex שבניסוי אינו דורש `openai.codex-audio`; אין להתקין תלות שולחנית זו רק כדי להשוות את מספר ההרחבות. צילום הרשימה אינו מוכיח שהרחבת GitHub Copilot עצמה מותקנת, ותוסף RTL אינו תחליף לסוכן. לא נבנה או פורסם מתקין חדש.

### יצירת Word ו־PDF ב־Linux והשלמת בדיקות הניסוי — 2026-10-07

באישור הבעלים הותקנו בסביבת הניסוי בלבד Pandoc 3.10.2 ו־LibreOffice 26.8.0.3, בארכיונים הרשמיים ובאימות SHA-256 מול המפיץ. תלויות NSS/NSPR חולצו מחבילות Ubuntu לנתיב פרטי, ללא התקנת מערכת. כלי Word משתמש ב־Pandoc ליצירת DOCX ובממיר Writer הקיים לבדיקת עימוד ב־Linux; מסלול Word השולחני נשמר. פתיחה אוטומטית ב־Word אינה ברירת מחדל ב־Linux.

נשמרים פרופיל רינדור פרטי, מגבלת זמן, בדיקת סביבת גופנים ותוכנה ושימור DOCX המקורי. תבנית Word מקושרת מנותקת רק מעותק הרינדור ובמסלול המסירה המפורש; בדיקת קליטת מקורות נשארת ללא שינוי. תוקנו כותרת כפולה שנוצרה ממטא־נתוני HTML וסדר עמודות בטבלאות עבריות. ניסיון הרינדור הראשון זיהה שינוי בסביבת LibreOffice בזמן האתחול; לאחר התייצבות האתחול הבדיקה החוזרת עברה ללא עקיפת הבדיקה.

קובץ דמה הועלה דרך Upload של סייר הדפדפן ל־sources. Codex ביצע עיבוד ואחזור ממוקד והפיק מסמך דרך כלי EditorLM. לאחר התיקונים נוצרו `work/בדיקת ענן מתוקנת.docx` ו־`work/בדיקת ענן מתוקנת.pdf`; תמונת העמוד היחיד נבדקה חזותית: כותרת אחת, עברית וטבלה בכיוון תקין. צילום הרינדור נשמר ב־`.test-runtime/cloud-editor-poc-20261007/cloud-word-verified.png`. אין בכך אימות של מסמכים מורכבים: נותרו בדיקות מרובות עמודים, גופנים, מספור, שינויים במעקב ותבניות מייצגות. הממיר שומר תוצאות שדות קיימות בעותק הרינדור, ולכן שדות PAGE/NUMPAGES אינם הוכחה למספור מעודכן; קישורים פעילים מנוטרלים בעותק בלבד. הכלי ממשיך להחזיר `visualVerified: false` עד לבדיקה חזותית נפרדת.

קומפילציה עברה. בדיקות Word ב־Node: שבע עברו ואחת המותנית ב־Word מקומי דולגה; ארבע בדיקות נכסי כלים ממוקדות עברו. בדיקות Python של ממיר מסמכים: 11 עברו; פתרון Word: שש עברו. חמש בדיקות Linux החדשות עברו בסביבת Python הפרטית ב־WSL, כולל יצירת תמונת עמוד דרך PDFium; במחשב Windows דולגה בדיקת PDFium כאשר הספרייה לא הייתה זמינה שם.

Email Reader 0.2.7 ו־Print 1.6.0 הותקנו מהחבילות הקיימות. תצוגת הודעת EML מדומה בעברית נבדקה; עיבוד EML/MSG כמקור עדיין אינו מאומת. Print פתח תצוגה מקדימה של Markdown, אך הדפסה למדפסת לא אומתה ו־RTL בתצוגה זו דורש בדיקה נוספת. הוחל תיקון האתחול הקיים והמאומת של Print באמצעות `installer/prepare-print.cjs`. מסך ההגדרות הציג ששפות OCR עברית ואנגלית כלולות. לא נוסף Copilot RTL, בהתאם לבקשת הבעלים.

בוצעה הפעלה מחדש של שרת code-server: טביעות ששת קובצי המקור והעבודה שנבדקו נשמרו, חשבון EditorLM נשאר פעיל ו־Codex ביצע לאחר מכן את משימת מסמך הדמה ללא כניסה נוספת. אין בכך בדיקה של אתחול WSL או שרת ענן מרוחק. לא נבנה VSIX או מתקין חדש ולא בוצעה פריסה.

### עריכה ידנית של Office בדפדפן

מציג Office הקיים אינו עורך, ו־LibreOffice במצב headless משמש להמרה בלבד. הבעלים ביקש לבחון עריכה ידנית גם ב־Word, Excel ו־PowerPoint. ניתן לבחון רכיב מוכן כגון ONLYOFFICE עם חיבור לשמירה, הרשאות ונעילת מסמכים; התאמה לעברית ורישוי מסחרי טרם נבדקו. שילוב Microsoft 365 בתוך האתר מחייב בחינת CSPP/WOPI וזכאות המשתמשים; רכישת מנוי יחיד אינה משלימה שילוב כזה. חלופת OneDrive ועריכה באתר Microsoft מחייבת מנגנון החזרת שינויים לסביבת העבודה. לא נבחר, הותקן או נרכש עורך Office.

מקורות רשמיים שנבדקו: [ONLYOFFICE Docs](https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works), [Microsoft CSPP](https://learn.microsoft.com/en-us/microsoft-365/cloud-storage-partner-program/online/overview), [Office for the web ב־OneDrive](https://support.microsoft.com/en-us/excel/using-office-for-the-web-in-onedrive).

### תיקון ייצוא PDF והדפסה בדפדפן — 2026-10-07

דיווח הבעלים שוחזר ביומן העורך: ייצוא PDF מעורך Markdown נכשל משום שלא נמצא Chrome/Chromium בסביבת השרת. לאחר אישור מפורש הותקן בארכיון פרטי המנוע הרשמי Chrome for Testing Headless 155.0.8059.39, ממשפחת Chromium. המקור: [רשימת ההפצות הרשמית](https://googlechromelabs.github.io/chrome-for-testing/), ארכיון linux64; SHA-256 שנמדד לאחר הורדה ב־HTTPS: `39dcb8c46550632a3d911850ab3b8af840b4e3f6d8622faa2018eb8756278786` (קבלה מקומית, לא השוואה לטביעת מפיץ). ספריית libasound2 חולצה מחבילת Ubuntu לפרופיל הפרטי; תלויות NSS/NSPR הקודמות שימשו גם כאן. לא הותקן דפדפן או רכיב מערכת במחשב Windows.

עורך Markdown תומך כעת בנתיב מפעיל מפורש `EDITORLM_CHROMIUM`, ללא בחירת דפדפן אחר כאשר הנתיב שהוגדר שגוי. ללא המשתנה נשמר חיפוש הדפדפנים הקיים. שש בדיקות איתור עברו. התיקון נבנה בעותק פיתוח לא־ארוז; לא פורסמה גרסת הרחבה. לאחר הפעלה מחדש הממשק אישר `PDF exported to RTL-preview-test.pdf`. הקובץ ב־work מכיל עמוד אחד; כל העמוד נבדק בתמונת רינדור ונמצאו עברית, רשימה וטבלה קריאות. טביעתו: `d3871f65ac8c60b4146ead7ddcefc02420fc44510e1bc070ddf08149f8af878b`; צילום הרינדור: `.test-runtime/cloud-editor-poc-20261007/markdown-export-page-1.png`. מנגנון ההפעלה הקיים של הדפדפן משתמש ב־`--no-sandbox`; הניסוי אינו הוכחה לבידוד מנוע זה בשירות מרובה משתמשים, והחלטת בידוד לפריסת לקוחות נותרת פתוחה.

נמצא גם שבמסגרות מציג PDF של code-server אין הרשאת `allow-modals`. כפתור Print ו־Ctrl+P במציג ב־Web מעבירים כעת בקשה למארח לפתיחת אותו PDF בלשונית דפדפן, בלי להחליש את sandbox. המארח מגיש צילום של המסמך הפתוח בלבד בשרת loopback, בכתובת אקראית של 256 ביט שפגה לאחר חמש דקות, ללא קבלה של נתיב קובץ מה־webview ועם `no-store`. הפתיחה עוברת דרך `asExternalUri` של העורך. המסלול השולחני נשמר. שש בדיקות שרת/ניווט PDF עברו, לרבות דחיית כתובות ובקשות שאינן מורשות ושימור העתק עצמאי של המסמך.

בבדיקה החיה, Print על `work/בדיקת ענן מתוקנת.pdf` פתח לשונית PDF דרך ה־proxy המאומת של code-server. כלי האוטומציה לא אפשר המשך בדיקת ממשק Chrome PDF, ולכן הדפסה למדפסת פיזית או שמירה מתוך חלון ההדפסה טרם אומתו. אין לבלבל את פתיחת הלשונית והייצוא המוצלח עם אישור הדפסה בפועל. פריסת ענן אמיתית עדיין מחייבת בדיקת מדיניות proxy/פורטים והפרדת משתמשים; השירות הנוכחי נשאר מקומי בלבד.

לאחר פתיחת לשונית ההדפסה הבעלים אישר: ״עובד״. זהו אישור משתמש למסלול המתוקן; סוג היעד (מדפסת או שמירה ל־PDF) לא צוין, ולכן אין לייחס לבדיקה יעד מסוים.

### Azure multi-user preparation — 2026-10-07

The owner approved continuing the cloud transition for up to 20 users, with no fixed spending cap but an explicit requirement to avoid waste. Azure is selected. A separate EditorLM subscription is required before provisioning, to keep the service apart from existing personal resources and simplify a later ownership transfer. A subscription transfer across Microsoft Entra tenants can still require rebuilding role assignments and managed identities; a separate subscription does not guarantee a seamless transfer.

Prepared on `codex/cloud-transition`, not deployed: an opt-in Coder OIDC consent endpoint in the account service, using the existing Supabase OAuth server and EditorLM browser session. It is disabled unless `EDITORLM_CLOUD_ENABLED=true`. Enabled configuration requires the exact HTTPS Coder origin, a dedicated OAuth client UUID and an explicit allowlist of at most 20 account UUIDs. Consent checks the current active account, client, user, callback and scopes; approval requires the existing CSRF and Origin checks. Redirect responses are restricted to the configured Coder callback. No project documents or agent credentials enter this endpoint. Existing Coder sessions are not revoked by this gate; revocation must be addressed before opening the pilot.

Validation: `.test-runtime/Scripts/python.exe -m unittest discover -s gateway/account-service -p 'test_*.py'` passed all 261 tests on Windows. These are local tests, not a live Supabase-to-Coder integration check. The unsigned-in consent flow currently asks the user to sign in and return; seamless continuation remains open.

Azure CLI is installed in an ignored private test virtual environment. Its account configuration is outside the repository and Dropbox. At this checkpoint, the portal is open but CLI authentication has not been confirmed. No new Azure subscription or resource has been verified as created. Coder infrastructure, a credential-free workspace image, isolation between users, durable storage and backup/restore, wildcard HTTPS application routing, live agent sign-in and two-user acceptance checks remain to be implemented and verified. The existing code-server experiment is still local.

Azure sign-in was subsequently completed and confirmed through Azure CLI. The account exposes one existing enabled subscription (`Microsoft Azure`). The existing billing account is an individual Microsoft Customer Agreement account, with one active billing profile and Microsoft Azure Plan SKU `0001` reported as enabled. An authorized request to create the separate `EditorLM-Cloud` subscription, using the idempotent alias `editorlm-cloud-20261007`, was rejected by Azure with `NotAllowed` / `NoAzurePlanFound`: "Not all Azure plans are enabled / active for this billing profile. Please contact Azure Support." This is an Azure billing-service rejection, not a local approval-policy rejection. The creation request did not return a subscription ID. No deployment to the existing personal subscription was attempted. Billing/subscription support is the next external dependency; do not create repeated aliases or change billing/payment details to bypass it.

### Azure foundation after approved temporary subscription reuse — 2026-10-07

The owner explicitly approved starting in a dedicated resource group within the existing subscription while separate-subscription creation remains blocked. Created `rg-editorlm-cloud-pilot` in `israelcentral`; the word pilot describes the initial two-user rollout of the actual application, not a second product. Existing application resources were not reused. The owner approved cloud hostnames; after checking the desktop account endpoint, the selected names are `cloud.editorlm.com` and `*.workspaces.editorlm.com`. The existing `app.editorlm.com` Render account endpoint remains unchanged.

`infrastructure/azure/foundation.py` renders a credential-free ARM template; `bootstrap-control.sh` initializes the dedicated Linux control VM. Azure accepted the deployment after correcting the managed-disk API version to `2024-03-02`. Foundation resources include a Standard B2s control VM, separate persistent control-data disk, an isolated VNet with control/workspace subnets, security groups denying private lateral traffic, and explicit NAT egress for future workspaces. Public SSH is not allowed. Coder 2.36.7 is pinned to its published GitHub artifact SHA-256; it binds only to loopback. PostgreSQL uses the persistent disk and a local Unix socket. Public reverse-proxy activation is deferred until HTTPS and authentication are ready. Coder installation acceptance, two actual user workspaces, persistence/restore and isolation checks are not yet complete.

The control public address is `20.217.194.20`. An Azure DNS zone for `workspaces.editorlm.com` and its wildcard A record have been created; Cloudflare must delegate that subdomain to `ns1-03.azure-dns.com`, `ns2-03.azure-dns.net`, `ns3-03.azure-dns.org`, and `ns4-03.azure-dns.info`. Cloudflare also needs a DNS-only `cloud` A record for the control address. Do not modify the existing account, managed-skill, root-site, or email records. The wildcard DNS zone is included in the rendered foundation template.

The signed-in Azure identity has Contributor, which permits provisioning but not role assignments. Azure rejected the scoped DNS Zone Contributor assignment to the control VM's managed identity. The existing subscription owner is `crmadmin@mt-law.co.il`; owner action or a suitably scoped role assignment is required for automatic certificate renewal and workspace provisioning. No role assignment was successfully granted, and no credentials were copied to workspaces. This is an Azure authorization rejection, not an automatic local approval-review block. The VM's operator key and deployment parameters are stored under the operator's LocalAppData, outside Dropbox and Git. Foundation resources incur Azure usage charges while provisioned, including persistent networking/storage charges even when the VM is stopped.

Control installation acceptance: the first archive-extraction command failed because the official tar member did not match the requested literal path. The bootstrap was corrected to extract the checksum-verified archive and rerun without formatting or replacing the existing database. Coder 2.36.7 then started successfully; a remote probe returned `active` and `/healthz` returned `OK`. PostgreSQL is on `/srv/editorlm` backed by the separate ext4 managed disk, Coder listens on `127.0.0.1:3000`, and nginx is inactive. SSH listens inside the VM but is not allowed by the NSG. The original cloud-init attempt retains its error status; the subsequent explicit repair and service probe are the acceptance evidence. No public cloud-editor acceptance is claimed.

The owner can ask the Azure administrator but deferred that action because it is night. After the service probe, control-VM deallocation was requested to avoid idle compute charges. Persistent disks, IPs, NAT and DNS continue to incur their normal charges. Verify VM state before reporting deallocation complete. Resume by starting the same VM after the scoped permissions and DNS delegation are ready; do not rebuild or delete its persistent data.

Public DNS verification after the owner's Cloudflare correction: `cloud.editorlm.com` and the wildcard probe `dns-check.workspaces.editorlm.com` both resolved through resolver `1.1.1.1` to `20.217.194.20`; the workspace delegation returned four NS records. Azure instance view confirmed `VM deallocated`. DNS setup is complete for this foundation; HTTPS and the public application remain unconfigured. The next owner-dependent step is the scoped Azure permissions from the subscription administrator, deferred until daytime. No compute restart was requested.

### Browser Copilot RTL and optional Linux capabilities — 2026-10-07

The owner confirmed successful GitHub Copilot sign-in and a response in the local browser editor. Copilot remains an optional agent alongside Codex and Claude Code. All agents now start unselected on every supported platform; existing project selections remain intact. User-facing Copilot labels omit Experimental / ניסיוני. The Linux capability candidates include the medical regulations capability, selected only where appropriate; the signed production catalog has not been published by this change.

The browser distribution now reuses the maintained Copilot RTL output script and Monaco per-line input hook. `infrastructure/azure/prepare-browser-rtl.cjs` accepts only the pinned code-server commit and exact upstream HTML/JavaScript hashes, records its changes, rejects foreign edits, rolls back failed writes and preserves the CSP nonce. The archive SHA-256 and both baseline files were checked against the retained code-server 4.140.0 archive. A content-hashed bundle URL prevents an existing browser's immutable asset cache from retaining the old LTR input code. Copilot RTL 2.3.9 development source supplies the existing native status-bar Auto / RTL / LTR menu in an already-prepared browser workspace; this path writes configuration only and never patches executable assets. The future workspace launcher must grant its single workspace user write access to that configuration file, while executable assets remain operator-owned.

Live Chrome acceptance at 127.0.0.1:18763 verified Hebrew input RTL, English input LTR in Auto, manual RTL and LTR, and the native direction menu. Synthetic mixed-language input was not submitted; the prior draft was restored and Auto left selected. Screenshots are retained in ignored `.test-runtime/cloud-editor-poc-20261007/copilot-rtl-browser-verified.png` and `copilot-direction-menu.png`. Compilation, desktop RTL/installer-reference checks, all 47 focused Linux setup/provider/capability checks, and both browser control/integrity tests passed. The local unpacked EditorLM and RTL extensions were updated; no release VSIX, Windows/macOS installer set, catalog publication or public deployment is claimed.

A private Azure image-builder VM and private image-bundle storage have also been provisioned. The uploaded allowlisted asset bundle is an intermediate snapshot made before these latest UI/RTL changes; it must be rebuilt or overlaid and verified before capture. No customer documents, account profiles or provider credentials were included. Remote runtime installation, capture and two-user acceptance remain open. Deallocation of the idle image builder was requested to avoid wasted compute; confirm its final state before reporting it stopped. Existing control deallocation, DNS completion and the administrator RBAC dependency remain as recorded above.

Account-level saved onboarding preferences and a New workspace / My workspaces entry screen were discussed and recommended. They are not implemented by this checkpoint; agent authentication remains personal and initial agents remain unselected until chosen.


### Cloud entry preparation and current-permission access — 2026-10-07

Account-service changes now implement the opt-in cloud dashboard (New workspace / My workspaces) and account-owned preferences for language, selected agents and optional disability regulations. Preferences use the authenticated user's metadata, never authorization or plan entitlement; no schema migration is introduced. All 264 account-service tests passed using existing isolated Python dependencies. These screens have not yet been deployed or visually accepted, and a Coder workspace template must still consume their parameters.

Project setup and settings now allow no selected agents, including deselection of the last agent. Only selected agents have configuration checks and warnings; disabling EditorLM integration retains the installed extension and its own account session. Pending setup drafts still include mandatory core. Compilation and 76 focused capability/setup/Copilot tests passed; one Linux-only test was skipped on Windows. These latest core changes still need overlay into the Azure image before capture. No new VSIX or installer was published.

The rebuilt private Azure bundle (SHA-256 d89919aa4507e65bb67e9ae373b8ef40db335675e3762a2632a4d761ecd72398) was installed on editorlm-image-builder with manifest verification and successful code-server, document-library, Pandoc, LibreOffice, English/Hebrew OCR and headless Chromium probes. It includes the verified browser RTL preparation, but predates the latest empty-agent setup changes. Capture, credential/log cleanup, non-root workspace acceptance and multi-user isolation tests remain open. Deallocation was requested after installation to avoid idle compute charges.

Administrator RBAC approval is needed for the planned managed-identity provisioning and DNS renewal automation; it does not prevent operator-managed preparation with the owner's existing Contributor permissions. The control VM was started and infrastructure/azure/prepare-control-https.sh issued a trusted cloud.editorlm.com certificate, valid until 2027-01-05. An external HTTPS request validated TLS and returned the deliberately configured 503. Coder remains loopback-only: public sign-in, workspace routing, wildcard workspace TLS and a usable user workspace are NOT ready. The control-host certificate uses HTTP validation with a configured Certbot renewal timer; wildcard workspace DNS renewal still needs the scoped permissions or a manual operator action. No Azure user credential was installed on either VM.


### מסלולי התחברות הסוכנים בענן — 2026-10-07

Codex בענן מציג כעת רק התחברות בקוד מכשיר. Claude פותח את הקישור הידני המקורי וממתין להדבקת קוד האישור בפאנל. ההתאמות קשורות לגרסאות ו־hash מקור מדויקים, ונכללות בקוד הפיתוח של בניית תמונה ועדכון סביבה, תחת `infrastructure/azure/cloud-codex-login.cjs` ו־`cloud-claude-login.cjs`. העדכון הוחל בסביבות הקיימות בלי לבטל התחברות או להפעיל מחדש את העורך. פירוט הבדיקות והגבולות נמצא בפרק 11; אימות מסכי הכניסה המעודכנים ממתין לרענון ובדיקה בידי הבעלים.


### גרסת Codex יציבה ומעקב עדכונים — 2026-10-07

שתי הסביבות הקיימות עודכנו ל־Codex 26.1002.51308 באישור הבעלים, עם שימור התחברות בקוד, קישור Claude הידני, קובצי ההתחברות ורישומי הסוכנים. בבדיקה חיה הופיע GPT-6.1 Sol והעברית נשמרה בפתיחת הגדרות לאחר רענון. הגרסה נקבעה בקוד הבנייה והמעדכן תחת infrastructure/azure/. הוגדר מעקב יומי אחר עדכוני שלושת הסוכנים. שמירה בשרת ההקמה ממתינה לסיום סביבת קבלה אחרת; השלמה משמרת נכללת במעקב לפי האישור הקיים. פרטי הבדיקות והגבולות רשומים בפרק 11.
