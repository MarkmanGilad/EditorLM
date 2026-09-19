> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.
> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.

# תכנון מחדש של מערכת המסמכים

**עדיפות הפיתוח כעת:** [צמצום הנחיות הסוכן בסקילס המנוהלים](implementation/12_Managed_Skill_Guidance_Cleanup.md), לאחר שהצעת ה־OCR המקבילי מומשה ונבדקה מקומית. התוכנית והערות הסקירה אושרו למימוש: להסיר הדרכת־יתר וכפילויות סכמת כלי, לשמר חוזי תוצאה וקצב סקירה הדרגתי, ולתקן את סתירת אימות ה־DOCX.

- **תאימות לאחור:** האפליקציה בשלב בטא וטרם הופצה. אין דרישה לתמוך בפרויקטים ישנים, להסב אותם או לשמר את פעולתם לאחר שינוי מבנה. התכנון והבדיקות מתמקדים בפרויקטים חדשים; אין להוסיף מנגנוני מעבר או בדיקות תאימות לצורך זה.

תיקייה זו מרכזת את מסמכי העבודה לבנייה מחדש של מערך התוצרים הנסמכים על מקורות: הרישום הטכני, הקורפוס, הטקסט הקנוני, מפת המיקומים, חלוקת מסמכים, הסיכומים והכלים שבאמצעותם הסוכן מאתר וקורא מידע. המטרה היא לצמצם כפילות ותוצרים שאינם משמשים בפועל, ולבסס מסלול עבודה ברור וחסכוני בטוקנים.

העברת הקבצים לכאן היא ארגון התיעוד בלבד. מסמכי הארכיטקטורה ורשימת התוצרים הקודמת נשמרים כחומר רקע. התכנון העדכני ב־[00_Corpus_and_Source_Summaries_Update.md](implementation/00_Corpus_and_Source_Summaries_Update.md) קובע טקסט קנוני אחד וסיכום משולב אחד לכל מקור, ללא קובצי משנה או מפת מסמך נפרדת. שלבים 1–7 מומשו מקומית, עם בדיקות קבלה שנותרו פתוחות. שלב 08 משלים את שילוב PDF, Word ו־RTF; הפיתוח והבדיקות המקומיות שלו הושלמו ב־2.1.8, וקבלה ידנית ופריסה נותרו נפרדות. מסמך 09 עוסק בגבולות האישור, 10 בפטור מסיכומי חוקים ותקנות, 11 בהצעת OCR מקבילי, 12 בצמצום הנחיות הסוכן, ו־13–14 בהאצלה ובניתוב מודלים. שלבים 09–11 מומשו ונבדקו מקומית, עם שערי קבלה או פריסה פתוחים כמפורט בכל מסמך; שלבים 12–14 טרם מומשו. המצב העדכני מפורט באינדקס השלבים.

היקף התכנון הנוכחי הוא מסמכי הטקסט ונתוני הניווט הנלווים להם. תכנון RAG, הטמעה וקטורית וחיפוש סמנטי נמצא מחוץ להיקף זה. אזכורים שלהם במסמכים הקיימים נשמרים כרקע ואינם נושאים לבנייה מחדש בפרק זה.

## מסמכי התכנון והבדיקה

<div dir="rtl">

| מסמך | תפקיד ומעמד |
| :--- | ---: |
| [Source_Based_Artifacts_List.md](Source_Based_Artifacts_List.md) | רשימת התוצרים לפי ההצעה הקודמת, לרבות ההבחנה בין כתיבה רגילה לעבודה רפואית; נקודת מוצא לבחינה מחדש. |
| [00_Corpus_and_Source_Summaries_Update.md](implementation/00_Corpus_and_Source_Summaries_Update.md) | מבט־על תמציתי בנקודות: תפקידי התוצרים, יצירתם, עדכונם והשימוש בהם; מבנה מוצע, ללא תוכנית מימוש. |
| [implementation/README.md](implementation/README.md) | מסמכי הפיתוח: היקף, תלות, שינויים בסקילס ובכלים ובדיקות קבלה; האינדקס מפריד בין מימוש מקומי, תכנון והצעות פתוחות. |
| [11_Parallel_OCR.md](implementation/11_Parallel_OCR.md) | עדכון הנחיות ממומש מקומית: חפיפת OCR מותרת למקורות מאושרים נפרדים; תזמון והאצלה נשארים לסוכן, בלי מכסה או תזמון אפליקטיבי. |
| [12_Managed_Skill_Guidance_Cleanup.md](implementation/12_Managed_Skill_Guidance_Cleanup.md) | תוכנית צמצום: הסרת הדרכת־יתר וכפילויות סכמת כלי, שמירת גבולות מוצר וקצב סקירה הדרגתי, ותיקון סתירת אימות ה־DOCX. |
| [Trial_Project_Script_Audit.md](Trial_Project_Script_Audit.md) | בדיקת סקריפטים בשמונת פרויקטי הניסוי: כלים חסרים, חפיפה לכלים קיימים ושיפור הכוונת הסוכן. |
| [Corpus_Navigation_and_Knowledge_Architecture.md](Corpus_Navigation_and_Knowledge_Architecture.md) | תיעוד הארכיטקטורה הקיימת: היררכיית הידע, תוצרים וסדר הקריאה של הסוכן. |
| [Source_Processing_Design.md](Source_Processing_Design.md) | תיעוד תהליך העיבוד, יצירת התוצרים, חלוקת מקורות ארוכים ועדכונם. |
| [Parallel_Visual_Review.md](Parallel_Visual_Review.md) | הצעה היסטורית שהוחלפה במסמכי 13–14. אינה מקור להוראות יצירת חלקים או סיכומי חלקים בתכנון הנוכחי. |
| [Osmo7_Codex_Timing_and_Cost_Baseline.md](Osmo7_Codex_Timing_and_Cost_Baseline.md) | מדידת בסיס מתוארכת לשלבים 13–14: זמן, טוקנים ועלות לפי שלב בריצת Codex בפרויקט אוסמו 7, והשוואת עלות לדגמי GPT‑5.6. |

</div>

## מסמכי עזר שנשארים במקומם

מסמכי המימוש והבדיקות ממשיכים לשמש כרישום המימוש והאימות של המערכת. מסמכים רחבים יותר מקושרים כאן כדי לא לערבב את יתר נושאיהם בתכנון זה.

<div dir="rtl">

| מסמך | רלוונטיות |
| :--- | ---: |
| [04_Source_Discovery_and_Status.md](../Implementation/04_Source_Discovery_and_Status.md) | רישום טכני ועדכון מצב מקורות. |
| [05_Basic_Source_Processing.md](../Implementation/05_Basic_Source_Processing.md) | יצירת תוצרים ורישום השלמה. |
| [06_Format_Processing_and_Source_Locations.md](../Implementation/06_Format_Processing_and_Source_Locations.md) | טקסט קנוני ומיפוי למקור. |
| [09_Planning_Drafting_Verification_and_Delivery.md](../Implementation/09_Planning_Drafting_Verification_and_Delivery.md) | השימוש בתוצרי המקורות בהמשך העבודה. |
| [10_OCR_and_Agent_Reviewed_Text.md](../Implementation/10_OCR_and_Agent_Reviewed_Text.md) | יצירת טקסט מאומת ושימור שיוכו לעמודים. |
| [Open_Technical_Decisions.md](../Future_Plans/Open_Technical_Decisions.md) | בפרט חלוקה למקטעים, סף פיצול מסמכים ארוכים, גרסאות מקור וחידוש עיבוד שנקטע. |
| [11_Directed_Document_Retrieval_for_Evidence_Gaps.md](../Future_Plans/11_Directed_Document_Retrieval_for_Evidence_Gaps.md) | הצעה משיקה להבאת מקורות נוספים; אינה חלק ממבנה תוצרי המקורות הקיימים. |
| [12_Evaluation_Privacy_and_Packaging.md](../Operations/12_Evaluation_Privacy_and_Packaging.md) | בדיקות איכות הטקסט המעובד וההפניות למקור. |

</div>

## נקודת הפתיחה להמשך

המבנה המוצע מוגדר במבט־העל; תוכנית השינויים מפורטת ב־[implementation/README.md](implementation/README.md). מתחילים בבדיקת שלב 1 ומבצעים שלב אחד בכל פעם. רענון הקורפוס יבוצע אוטומטית אחרי כל שינוי שנשמר ברישום. סקירת אוסמו 5 ושאר פרויקטי הניסוי משמשת בסיס לבדיקת שימוש בכלים.
