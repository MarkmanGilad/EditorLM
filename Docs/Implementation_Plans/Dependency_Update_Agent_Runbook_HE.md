# מדריך לסוכן: בדיקה והכנה של עדכון לרכיב חיצוני

המדריך מיועד ל־Codex או ל־Claude Code שמנהל המערכת מפעיל על המחשב שלו, בעקבות מייל מ[בדיקת העדכונים היומית](Dependency_Update_Watch_Plan_HE.md).

**התפקיד:** להכין את העדכון בענף נפרד, לבדוק אותו ולדווח. ההחלטה, המיזוג והפרסום שייכים למנהל.

## קלט

שורת הפתיחה מהמשימה כוללת:

- את הרכיב;
- את הסביבה: מחשב או ענן;
- את הגרסה המוצמדת;
- את הגרסה החדשה;
- את מספר המשימה.

אם אחד מהפרטים חסר, שאל את המנהל ואל תנחש.

## כללים

- **עבודה מבודדת.** עבוד ב־worktree חדש מ־`origin/desktop`, בענף `deps/<רכיב>-<גרסה>`. אל תיגע בעותק הראשי של המנהל ובשינויים שלא נשמרו בו.
- **הורדות.** הורד רק את הרכיב עצמו, ורק מהמקור הרשום ב־`desktop/dependencies.json`. חשב SHA-256 לכל קובץ שהורדת. כל מקור אחר דורש אישור.
- **דברים שאסור לעשות בלי אישור מפורש:**
  - קריאה בתשלום לספק;
  - התקנת חבילה במערכת;
  - דחיפה לענף שחרור;
  - קידום קטלוג או פרסום.
- **התאמה שלא נכנסת במקומה.** אל תכתוב תיקון "על עיוור". אם התאמה לא נכנסת והמבנה החדש לא ברור, עצור ודווח.
- **אישור אימות.** אל תסמן משהו כמאומת אם לא בדקת אותו בפועל.

## שלבים

### 1. מה השתנה

- קרא את כל הערות השחרור בין הגרסה המוצמדת לגרסה החדשה, לא רק את האחרונה.
- סמן כל שינוי שנוגע לאחד מאלה:
  - התחברות והרשאות;
  - MCP;
  - גישה לקבצים מחוץ לפרויקט;
  - sandbox;
  - עבודה במקביל בכמה שיחות או לשוניות;
  - ממשק הפאנל;
  - שמירה;
  - פורמט ההגדרות.
- קבע עדיפות:
  - **גבוהה:** תיקון אבטחה או בידוד.
  - **רגילה:** שאר השינויים.
  - **לא רלוונטית.**

**דוגמה:** Claude Code ‏2.1.337 מתקנת מחיקה של חיבור MCP תקף של שיחה אחרת. לכן העדיפות גבוהה, וצריך לבדוק שתי שיחות במקביל עם כלי EditorLM.

הגרסה גם מסירה אזהרה על קריאה וחיפוש מחוץ לפרויקט. בדוק שההגנה של EditorLM על קבצים מחוץ לפרויקט לא נשענה על האזהרה הזו.

### 2. בדיקת ההתאמות שלנו

בטבלת [מרשם ההתאמות](#מרשם-ההתאמות) מצא כל שורה של הרכיב. לכל שורה:

1. **האם ההתאמה נכנסת?**
   - **התאמות "קולניות"** עוצרות את הבנייה אם העוגן לא נמצא. הרץ את שלב הבנייה או את בדיקת העוגן על הקובץ החדש.
   - **התאמות "שקטות"** מדלגות בלי שגיאה. בדוק אותן במפורש וספור את העוגנים בעצמך.
2. **האם היא עדיין נחוצה?** הרץ את בדיקת הרגרסיה של ההתאמה בלי ההתאמה, מול הגרסה החדשה.
   - **הבעיה תוקנה אצל הספק:** הצע להסיר את ההתאמה ולהשאיר את בדיקת הרגרסיה.
   - **הבעיה עדיין קיימת:** ההתאמה נשארת.
3. **אם העוגן זז:** התאם את ההתאמה למבנה החדש, עם עוגן ייחודי חדש. עדכן את הבדיקה ותעד מה השתנה. התאמה שתלויה בשמות מכווצים (minified) תישבר כמעט בכל עדכון, ולכן חפש עוגן יציב יותר.
4. **התאמה שמוגבלת למשפחת גרסאות,** למשל תור ההודעות של Codex: אל תרחיב את המשפחה. הרחבה דורשת החלטת בעלים.

### 3. עדכון הגרסה המוצמדת

| רכיב | היכן |
| --- | --- |
| Codex, ‏Claude Code במחשב | `desktop/access/agents.json`: גרסה וגיבוב לכל פלטפורמה |
| מציגים | `desktop/package_pilot.py` (גיבובי VSIX), ומקורות `vendor/` כשיש עותק מתוחזק |
| VSCodium | `desktop/build_gate.py` (`VERSION` וגיבובי הארכיון) |
| Copilot המובנה | `desktop/bundled_copilot.py` (גרסה, תגית Code OSS וקומיט) |
| Python, ‏LibreOffice, ‏Pandoc, ‏FFmpeg | `installer/third-party-manifest.json` ו־`desktop/package_pilot.py` |
| סוכנים בענן | רשימות הגרסאות ב־`src/integrations/cloudClaudeActivity.ts`, ו־`infrastructure/azure/codex-cloud-release.json` |

בכל מקרה עדכן גם את `desktop/dependencies.json`.

### 4. בדיקות

- **תמיד:** `npm run compile` והבדיקות שבעמודת "בדיקה" לכל התאמה שנגעת בה.
- **סוכנים במחשב:** `node --test desktop/test/prepare-agents.test.cjs desktop/test/workspace-startup.test.cjs` ו־`node desktop/test/native.mjs --agents`. ב־CI זה התהליך `desktop-agent-install.yml`, על Windows ועל מק.
- **העורך, Copilot או מציגים:** `node desktop/test/native.mjs`, בדיקות `desktop/test/*.test.cjs`, והשלבים ב[מדריך שדרוג חבילות התצוגה](Desktop_Package_Upgrade_Checks_HE.md).
- **החבילה המלאה:** השווה את הכישלונות לריצה על הענף ללא שינוי. דווח רק על כישלון חדש. אל תשנה בדיקות כדי שיעברו.

### 5. רשימה לבדיקה ידנית של המנהל

הסוכן לא מבצע את הבדיקות האלה. הוא מכין אותן כרשימה בדוח:

- התקנה ופתיחה ב־Windows ובמק, מהבנייה של הענף.
- כניסה ב־Codex בקוד מכשיר, וב־Claude בקישור ידני.
- שתי שיחות או לשוניות במקביל שמפעילות כלי EditorLM.
- ההתנהגויות הספציפיות שסומנו בשלב 1.
- בענן: אותן בדיקות ב־code-server בסביבת הבדיקה.

### 6. דוח

הדוח נכתב כתגובה במשימה ובקובץ `deps-report.md` בענף:

1. רכיב, סביבה, גרסה ישנה וגרסה חדשה, ועדיפות.
2. שינויים רלוונטיים, עם קישור להערות השחרור.
3. טבלת התאמות. לכל התאמה: נכנסת, לא נכנסת, הותאמה, או מוצעת להסרה. ובאיזו בדיקה זה הוכח.
4. בדיקות שרצו, עם מספרים מדויקים. מה לא נבדק.
5. הרשימה לבדיקה הידנית.
6. מסלול ההפצה:
   - גרסת סוכן או מציג עוברת בחבילת רכיבים;
   - העורך, Copilot או סביבת ההרצה דורשים בסיס חדש;
   - הענן עובר במסלול הענן.
7. ההחלטות שמחכות למנהל.

אחרי אישור המנהל: רשום קבלה בפרק 11 בשתי המהדורות. אם השתנה עוגן או הוסרה התאמה, עדכן גם את המרשם שבמסמך הזה ואת [מדריך שדרוג חבילות התצוגה](Desktop_Package_Upgrade_Checks_HE.md).

## מרשם ההתאמות

- **"קולנית"** = נכשלת בבנייה או בריצה אם העוגן חסר או לא ייחודי.
- **"שקטה"** = מדלגת בלי שגיאה. בשורות האלה בודקים ידנית.

### העורך: VSCodium ‏1.143.17232 (`desktop/build_gate.py`)

| מזהה | מה ההתאמה עושה | עוגן | סוג | בדיקה |
| --- | --- | --- | --- | --- |
| VSC-1 | שער הגישה ב־`out/mainImpl.js` אחרי `code/mainAppReady` | ביטוי רגולרי, פעם אחת | קולנית | `desktop/test/native.mjs` |
| VSC-2 | שמירה לפני נעילה ב־`workbench.desktop.main.js` | `X.on("vscode:runAction",` | קולנית | `native.mjs`, ‏`save-before-lock.test.cjs` |
| VSC-3 | הדבקת טיוטה ל־Codex (`_editorlm.pasteCodexDraft`) | `e8e(XW,s=>s.paste());`, שמות מכווצים ושביר מאוד | קולנית | `prepare-agents.test.cjs` |
| VSC-4 | סימן EditorLM בשורת הכותרת | `this.dragRegion=…titlebar-drag-region` | קולנית | `titlebar-window.test.cjs`, ובדיקה ב־`package_pilot.py` |
| VSC-5 | לשונית הצ'אט בשם Copilot | `"workbench.panel.chat"` | קולנית | `native.mjs` |
| VSC-6 | `chat.disableAIFeatures` כבוי כברירת מחדל | ביטוי רגולרי | קולנית | `native.mjs` |
| VSC-7 | ביטול "Disabling builtin chat extension" | מחרוזת מדויקת | קולנית | `native.mjs` |
| VSC-8 | פקודת `_editorlm.copilotAvailableForSignIn` | `registerActions(…CHAT_SETUP_ACTION_LABEL=`, שמות מכווצים | קולנית | `native.mjs` |
| VSC-9 | בקשת כניסה בשליחה ובהרצה חוזרת | שלוש מחרוזות מדויקות | קולנית | `native.mjs` |
| VSC-10 | CSS מיתוג (`workbench-branding.css`) | הוספה בסוף, בלי עוגן | שקטה | אין |
| VSC-11 | `product.json`: שמות, תיקיות, הסרת `updateUrl` | עדכון מילון | שקטה | אין |
| VSC-12 | חישוב מחדש של גיבובי `product.json` | מפתחות קיימים | קולנית | `native.mjs` |
| VSC-13 | Windows: שם, סמל ומחרוזות גרסה (rcedit), ו־`VisualElementsManifest` | החלפת מחרוזת | חלקית שקטה | אין |
| VSC-14 | מק: שם, `Info.plist`, סמל | ישיר | שקטה | אין |

### Copilot Chat ‏0.71.0 (`desktop/bundled_copilot.py`, נבנה מ־Code OSS ‏1.143.0)

| מזהה | מה ההתאמה עושה | סוג | בדיקה |
| --- | --- | --- | --- |
| COP-1 | בדיקת זהות וגרסת `engines` | קולנית | — |
| COP-2 | ייבוא חבילת ה־SDK לפי פלטפורמה | קולנית | אין |
| COP-3 | ניטרול `ensureShims()` | קולנית | אין |
| COP-4 | התאמת העברת תמונות, רק ל־Copilot ‏0.67.0 (`src/integrations/copilotImageTransport.ts`) | מוגבלת לגרסה | `test/copilotImageTransport.test.ts` |
| RTL-1 | Copilot RTL ‏2.3.0 (`vendor/copilot-rtl/patch.cjs`): סקריפט לפני `</head>` | קולנית | `test/copilotRtl.test.ts`, ‏`test/installerRtlBackup.test.ts` |
| RTL-2 | Copilot RTL: וו Monaco `_getTextDirection(x,y){` | **שקטה** אם העוגן לא ייחודי | אותן בדיקות |

### מציגים (`desktop/evidence_viewers.py`; גיבובי VSIX ב־`desktop/package_pilot.py`)

| מזהה | רכיב | מה ההתאמה עושה | סוג | בדיקה |
| --- | --- | --- | --- | --- |
| VIEW-1 | Office ‏0.86.5 | ריווח פסקאות בכותרת עליונה ותחתונה, ב־`dist/webview.js` וב־worker ששמו כולל גיבוב קבוע בקוד | קולנית | `docx-story-spacing.test.cjs`, בודקת רק את הלוגיקה |
| VIEW-2 | Office | מעקב דיסק, ו־`Range: bytes=0-` | קולנית | `preview-refresh.test.cjs`, בודקת רק את הלוגיקה |
| VIEW-3 | Office | קישורי `editorlm` לאסמכתאות | קולנית | `scripts/test-pdf-evidence-click.cjs` |
| VIEW-4 | Office | `ooxmlViewer.mcpServer.enabled` = never ב־`package_pilot.py` | קולנית | — |
| VIEW-5 | תצוגת Markdown המובנית | מעקב דיסק, תמונת מצב ורצף | קולנית | `preview-refresh.test.cjs` |
| VIEW-6 | תצוגת Markdown המובנית | ניתוב קישורי אסמכתאות | קולנית | אין בדיקה שמכסה את ההתאמה |
| VIEW-7 | דוא״ל ‏0.2.7 | מעקב, טעינה ושחרור | קולנית | `test/emailReaderCompatibility.test.cjs`, ‏`scripts/verify-email-vsix.py` |
| VIEW-8 | Markdown עשיר ‏3.3.8 | מעקב, קישורי `editorlm` ו־`/open-media` | קולנית | `scripts/test-rtf-*.cjs` |

### עותקי מקור מתוחזקים

| מזהה | מקור | שינויים | תיעוד |
| --- | --- | --- | --- |
| SRC-1 | `vendor/office-viewer-source` (`upstream-revision.txt`) | זהות 0.86.5, מעברים למנוע 0.86.1 | אין `UPSTREAM.md` |
| SRC-2 | `vendor/email-reader` (מ־0.2.6) | פענוח iconv, ‏`dir=auto`, זהות | `UPSTREAM.md` |
| SRC-3 | `vendor/rtf-markdown-editor` ‏3.3.8 | שמירה, כיווניות, קישורים | אין `UPSTREAM.md`, השינויים לא מתועדים |
| SRC-4 | `resources/pdf-viewer` (מ־0.1.11) | עמוד פתיחה, מעבר לעמוד, קישורי אסמכתאות | `UPSTREAM.md`; בדיקה `test/pdfPageNavigation.test.ts` |

### סוכנים

| מזהה | רכיב | מה ההתאמה עושה | סוג | בדיקה |
| --- | --- | --- | --- | --- |
| AG-1 | Codex, רק ב־Windows ורק במשפחת 26.930 (`src/integrations/codexQueuePatch.ts`) | תיקון תור ההודעות | **שקטה** מחוץ למשפחה. בתוכה, אם המבנה לא תואם, ההתאמה נעצרת ומבוטלת, והשגיאה נרשמת רק ביומן | `test/codexQueuePatch.test.ts`; תוכנית הסרה ב־[Compatibility_Maintenance.md](Compatibility_Maintenance.md) |
| AG-2 | Claude Code במחשב | אין התאמה בקוד הסוכן. בודקים רק התנהגות | — | `native.mjs --agents` |
| AG-3 | סוכנים בענן (`infrastructure/azure/cloud-*.cjs`) | פעילות, כניסה, עדכון ומימון. כל התאמה מאמתת גרסה או גיבוב מוכרים ומסרבת לקוד לא מוכר | קולנית | פרק 13 בספר הפרויקט; רשימות גרסאות ב־`src/integrations/cloudClaudeActivity.ts` |

### סביבת ההרצה (`desktop/package_pilot.py`)

| מזהה | רכיב | שינוי | סוג |
| --- | --- | --- | --- |
| RT-1 | LibreOffice | העתקת DLL של Visual C++ ל־`program/` | קולנית |
| RT-2 | Python ‏3.12.16 | התקנת `installer/python-requirements-runtime.txt` ובדיקת ייבוא | קולנית |
| RT-3 | Node, ‏Pandoc, ‏FFmpeg | חילוץ ובדיקת גיבוב בלבד, בלי שינוי | — |

## פערים ידועים

אלה נקודות שהמנהל צריך להחליט עליהן. כשהן נוגעות לרכיב שמעדכנים, מציינים אותן בדוח.

- **VSC-3 ו־VSC-8** נשענים על שמות מכווצים, וכנראה יישברו בכל עדכון של VSCodium.
- **אין בדיקה אוטומטית** ל־VSC-10, ‏VSC-11, ‏VSC-13, ‏VSC-14, ‏COP-2, ‏COP-3 ו־VIEW-6.
- **VIEW-1** כתוב עם שם קובץ worker קבוע. שם שמשתנה בגרסה חדשה יעצור את הבנייה.
- **RTL-2 ו־AG-1** מדלגות בשקט, ולכן צריך לבדוק אותן במפורש.
- **AG-1** חל רק על Codex ‏26.930. במחשב מוצמד היום 26.51120.50957, ולכן ההתאמה לא פעילה שם.
- **ל־SRC-1 ול־SRC-3** אין `UPSTREAM.md`, ולכן קשה להשוות אותם לגרסה חדשה של הספק.
- **[מדריך שדרוג חבילות התצוגה](Desktop_Package_Upgrade_Checks_HE.md)** לא מכסה את VSC-1 עד VSC-3 ואת RT-1.
