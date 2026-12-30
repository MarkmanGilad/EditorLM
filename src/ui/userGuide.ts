import { guideImages } from "./guideMarkers.js";

/** Where the guide screenshots are served from inside the Help webview. */
export interface GuideImageSource { base: string; csp: string }

interface GuideStep { image?: string; title: [string, string]; text: [string, string]; marks?: Array<[string, string]> }
interface GuideTopic { id: string; title: [string, string]; summary: [string, string]; steps: GuideStep[] }

// Short topics in working order. Marker letters match scripts/guide-images and the generated positions.
const guideTopics = (platform: NodeJS.Platform): GuideTopic[] => [
  { id: "workspace", title: ["Your workspace", "סביבת העבודה"], summary: ["The folders, the document, your assistant and the EditorLM panel.", "התיקיות, המסמך, הסוכן והפאנל של EditorLM."], steps: [
    { image: "workspace", title: ["Four areas in one window", "ארבעה אזורים בחלון אחד"],
      text: ["Everything happens in one window. Your files stay in the project folder on this computer.", "הכול קורה בחלון אחד. הקבצים נשמרים בתיקיית הפרויקט במחשב הזה."],
      marks: [["Explorer: the sources and work folders", "סייר הקבצים: התיקיות sources ו־work"], ["The open document", "המסמך הפתוח"], ["Your assistant’s chat", "חלון השיחה של הסוכן"], ["The EditorLM icon opens the panel", "הסמל של EditorLM פותח את הפאנל"]] },
    { image: "panel", title: ["The EditorLM panel", "הפאנל של EditorLM"],
      text: ["The panel shows what matters now. The assistant decides and explains the next step.", "הפאנל מציג את מה שחשוב עכשיו. הסוכן מחליט על הצעד הבא ומסביר אותו."],
      marks: [["Ask the assistant how to continue", "שאל את הסוכן כיצד להמשיך"], ["Sources available for search", "מקורות זמינים לחיפוש"], ["Your account and balance", "החשבון והיתרה"], ["Settings, account and Help", "הגדרות, חשבון ועזרה"]] },
  ] },
  { id: "sources", title: ["Adding sources", "הוספת מקורות"], summary: ["What happens after you copy a document into sources.", "מה קורה אחרי שמעתיקים מסמך אל sources."], steps: [
    { image: "sources", title: ["Copy documents into sources", "מעתיקים מסמכים אל sources"],
      text: ["Drag files from your computer into sources, or copy them there with your file manager. Results you write go to work.", "גוררים קבצים מהמחשב אל sources, או מעתיקים אותם לשם בסייר הקבצים של המחשב. התוצרים נשמרים ב־work."],
      marks: [["sources: your original documents", "sources: המסמכים המקוריים"], ["work: plans, drafts and finished documents", "work: תוכניות, טיוטות ומסמכים מוכנים"], ["Status bar: sources available for search", "שורת המצב: מקורות זמינים לחיפוש"]] },
    { image: "panel", title: ["Processing is automatic", "העיבוד אוטומטי"],
      text: ["EditorLM prepares supported files for search. Scanned pages need approval for text recognition. You can follow progress in the EditorLM panel.", "המערכת מכינה קבצים נתמכים לחיפוש. עמודים סרוקים דורשים אישור לזיהוי טקסט. אפשר לעקוב אחר ההתקדמות בחלונית EditorLM."],
      marks: [["", ""], ["How many sources are ready, and what is still in progress", "כמה מקורות מוכנים, ומה עדיין בעבודה"]] },
  ] },
  { id: "agent", title: ["Working with your assistant", "עבודה עם הסוכן"], summary: ["Ask what to do next and where your files are saved.", "שואלים איך להמשיך ואיפה נשמרו הקבצים."], steps: [
    { image: "agent", title: ["Ask how to continue", "שואלים כיצד להמשיך"],
      text: ["Write in your own words. The assistant reads your sources and tells you the file name and folder of everything it creates.", "כותבים במילים שלכם. הסוכן קורא את המקורות ומציין את שם הקובץ והתיקייה של כל מה שהוא יוצר."],
      marks: [["Write here", "כותבים כאן"], ["The reply names the file and its folder", "התשובה מציינת את הקובץ ואת התיקייה"], ["Switch between assistant tabs", "מעבר בין לשוניות הסוכנים"]] },
    { title: ["You stay in control", "ההחלטה נשארת אצלכם"],
      text: ["Sign in to the assistant in its chat. Its provider manages access and usage. Review requests for access before you approve them.", "מתחברים לסוכן בחלון השיחה שלו. הספק מנהל את החשבון והחיוב. כשמופיעה בקשת הרשאה, בודקים אותה לפני האישור."] },
  ] },
  { id: "word", title: ["Working with Word", "עבודה עם Word"], summary: ["Edit a DOCX in work and review tracked changes in Word.", "עורכים מסמך DOCX בתיקיית work וסוקרים את השינויים ב־Word."], steps: [
    platform === "win32" ? { image: "office-menu", title: ["Open the document in Word", "פותחים את המסמך ב־Word"],
      text: ["Right-click a Word file in work and choose Open in Word. The assistant edits that open document directly, as tracked changes by EditorLM, and you can keep working in parallel.", "לוחצים לחיצה ימנית על קובץ Word בתיקייה work ובוחרים ״פתח ב־Word״. הסוכן עורך את המסמך הפתוח עצמו, כשינויים במעקב בשם EditorLM, ואפשר להמשיך לעבוד במקביל."],
      marks: [["Open in Word", "פתח ב־Word"]] } : {
      title: ["Prepare the document for editing", "מכינים את המסמך לעריכה"],
      text: ["Save and close the DOCX in Word, then ask the assistant to edit the file in work. Reopen it in Word to review the changes.",
        "שומרים וסוגרים את המסמך ב־Word, ואז מבקשים מהסוכן לערוך את קובץ ה־DOCX שבתיקיית work. בסיום פותחים אותו שוב ב־Word לסקירת השינויים."] },
    { title: ["Accept or reject changes", "מאשרים או דוחים שינויים"],
      text: platform === "win32"
        ? ["In Word, use Review to accept or reject each change. Use Open read-only in Office to read an original in sources.", "ב־Word, בכרטיסייה ״סקירה״, מאשרים או דוחים כל שינוי. לקריאת מסמך מקורי בתיקיית sources בוחרים ״פתח לקריאה בלבד ב־Office״."]
        : ["In Word, use Review to accept or reject each change. Use the EditorLM viewer to read originals in sources.", "ב־Word, בכרטיסייה ״סקירה״, מאשרים או דוחים כל שינוי. את מסמכי המקור שבתיקיית sources קוראים במציג של EditorLM."] },
  ] },
  { id: "template", title: ["New document from a template", "מסמך חדש מתבנית"], summary: ["Create a Word, Excel or PowerPoint file with a right-click.", "יצירת קובץ Word,‏ Excel או PowerPoint בלחיצה ימנית."], steps: [
    { image: "office-new", title: ["Create from the Explorer", "יוצרים מתוך הסייר"],
      text: ["Right-click the work folder, choose New Office document and the type. Then pick blank, a project template from sources/templates or one of your own Office templates.", "לוחצים לחיצה ימנית על התיקייה work, בוחרים ״מסמך Office חדש״ ואת הסוג. אחר כך בוחרים מסמך ריק, תבנית של הפרויקט מ־sources/templates או תבנית אישית שלכם ב־Office."],
      marks: [["New Office document", "מסמך Office חדש"], ["Choose a template", "בחירת תבנית"]] },
  ] },
  { id: "account", title: ["Account and settings", "חשבון והגדרות"], summary: ["Credits, measured activity, languages and assistants.", "קרדיטים, פעילות שנמדדה, שפות וסוכנים."], steps: [
    { image: "account", title: ["Your account", "החשבון שלך"],
      text: ["EditorLM credits pay for semantic search. The activity chart shows tokens your assistants used in this project; that usage is billed by the assistant’s provider, not by EditorLM.", "קרדיטים של EditorLM משמשים לחיפוש הסמנטי. גרף הפעילות מציג טוקנים שהסוכנים השתמשו בהם בפרויקט; השימוש הזה מחויב אצל ספק הסוכן, לא ב־EditorLM."],
      marks: [["Available and used credits, and your plan", "קרדיטים זמינים ושנוצלו, והמנוי"], ["Account actions", "פעולות בחשבון"], ["Activity measured in this project", "פעילות שנמדדה בפרויקט הזה"]] },
    { image: "settings", title: ["Settings", "הגדרות"],
      text: ["Change languages at any time. The assistants are installed with EditorLM; signing in to each one happens in its own panel.", "אפשר לשנות שפות בכל עת. הסוכנים מותקנים יחד עם EditorLM, וההתחברות לכל אחד מהם נעשית בפאנל שלו."],
      marks: [["Languages", "שפות"], ["Assistants: installed; sign in from the assistant", "סוכנים: מותקנים; ההתחברות מתוך הסוכן"], ["Office settings", "הגדרות Office"]] },
  ] },
];

const escape = (value: string) => value.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]!));

/** Topic tiles plus one hidden panel per topic, each a short sequence of steps.
 *  Marker positions are returned as CSS because the webview policy blocks inline styles. */
export function userGuideTopicsHtml(he: boolean, images?: GuideImageSource, platform = process.platform, topicActions: Readonly<Record<string, string>> = {}, desktopTags = false): { tiles: string; panels: string; css: string } {
  const topics = guideTopics(platform);
  if (desktopTags) {
    const sources = topics.find(t => t.id === "sources")!;
    sources.summary = ["Add files, mark passages and return to saved evidence.", "הוספת קבצים, תיוג קטעים וחזרה למקור."];
    sources.steps.push(
      { title: ["Tag whole documents", "תיוג מסמכים שלמים"],
        text: ["In an initialized project, select one or more files in Explorer. Right-click and choose Tag Documents. Enter a name, for example First year. For a group, review the number of new links and apply your selection.",
          "בפרויקט מוכן לעבודה בחרו בסייר קובץ אחד או כמה קבצים. לחצו לחיצה ימנית ובחרו ״תייג מסמכים״. הקלידו שם, למשל ״שנה ראשונה״. בתיוג קבוצה בדקו את מספר השיוכים החדשים ואשרו את הבחירה."] },
      { title: ["Mark an exact passage", "סימון קטע מדויק"],
        text: ["Right-click the file and choose Open for Tagging. Select words and choose Tag Passage. Type the first letters of a tag or create one. If the viewer cannot match the words precisely, use Open Text for Tagging. This keeps the original file intact.",
          "לחצו לחיצה ימנית על הקובץ ובחרו ״פתח לתיוג״. סמנו מילים ובחרו ״תייג קטע״. הקלידו את תחילת שם התגית או צרו תגית חדשה. אם המציג מתקשה לזהות את המילים, בחרו ״פתח טקסט לתיוג״. הקובץ המקורי נשאר כפי שהוא."] },
      { title: ["Return to the original", "חזרה למקור"],
        text: ["Expand Tags in Explorer. Choose a document tag to narrow the files and a passage tag to narrow the excerpts. Select a result to revisit it. If the wording changed, check the proposed match or select the passage again.",
          "פתחו את ״תגיות״ בסייר. תגית מסמך מצמצמת את רשימת הקבצים ותגית קטע מצמצמת את רשימת הציטוטים. בחרו תוצאה כדי לחזור למילים שסומנו. אם הנוסח השתנה, בדקו את ההתאמה המוצעת או סמנו שוב."] },
      { title: ["Use and protect your notes", "שימוש בהערות וגיבוי"],
        text: ["You can ask the assistant to find saved passages by tag. Its tag search includes notes only on explicit request. Use Backup and recovery in Tags to save a separate project copy. Check for sensitive quotes and notes before sharing it.",
          "אפשר לבקש מהסוכן למצוא קטעים שנשמרו לפי תגית. חיפוש התגיות של הסוכן כולל הערות רק לבקשתכם המפורשת. בחרו ״גיבוי ושחזור״ בסייר התגיות כדי לשמור עותק נפרד של הפרויקט. בדקו אם יש בו ציטוטים והערות רגישים לפני שיתוף."] },
    );
  }
  const t = (pair: [string, string]) => he ? pair[1] : pair[0];
  const rules: string[] = [];
  const tiles = topics.map((topic, index) => `<button type="button" class="topic" data-topic="${topic.id}" aria-controls="topic-${topic.id}"><span class="num">${index + 2}</span><strong>${t(topic.title)}</strong><small>${t(topic.summary)}</small><span class="count">${he ? (topic.steps.length === 1 ? "מסך אחד" : `${topic.steps.length} מסכים`) : `${topic.steps.length} screen${topic.steps.length > 1 ? "s" : ""}`}</span></button>`).join("");
  const panels = topics.map(topic => `<section class="topic-panel" id="topic-${topic.id}" data-panel="${topic.id}" hidden aria-label="${escape(t(topic.title))}">
    ${topic.steps.map((step, index) => {
      const shot = step.image && images ? guideImages[step.image] : undefined;
      const label = (i: number) => he ? shot?.marks[i]?.label ?? "אבגד"[i] : "ABCD"[i];
      const marks = shot ? (step.marks ?? []).map(([en, hebrew], i) => ({ i, text: he ? hebrew : en })).filter(mark => mark.text && shot.marks[mark.i]) : [];
      if (shot) rules.push(`.fig-${step.image}{max-width:${shot.width}px}`);
      const figure = shot ? `<figure class="shot fig-${step.image}"><img src="${images!.base}/${step.image}.png" width="${shot.width}" height="${shot.height}" alt="${escape(t(step.title))}">${marks.map(({ i }) => {
        const box = shot.marks[i], id = `m-${topic.id}-${index}-${i}`;
        rules.push(`.${id}.box{left:${box.x}%;top:${box.y}%;width:${box.w}%;height:${box.h}%}.${id}.pin{left:${Math.min(97, box.x + box.w)}%;top:${box.y}%}`);
        return `<span class="box ${id}"></span><span class="pin ${id}">${label(i)}</span>`;
      }).join("")}</figure>` : "";
      return `<article class="step" data-step="${index}"${index ? " hidden" : ""}><div class="step-text"><p class="counter">${he ? `שלב ${index + 1} מתוך ${topic.steps.length}` : `Step ${index + 1} of ${topic.steps.length}`}</p><h3>${t(step.title)}</h3><p>${t(step.text)}</p>
        ${marks.length ? `<ol class="marks">${marks.map(mark => `<li><span class="pin">${label(mark.i)}</span>${escape(mark.text)}</li>`).join("")}</ol>` : ""}
        ${index === 0 ? topicActions[topic.id] ?? "" : ""}<div class="step-nav"><button type="button" data-guide="next"${index === topic.steps.length - 1 ? " hidden" : ""}>${he ? "הבא" : "Next"}</button><button type="button" class="secondary" data-guide="previous"${index === 0 ? " hidden" : ""}>${he ? "הקודם" : "Previous"}</button><button type="button" class="secondary" data-guide="topics">${he ? "כל הנושאים" : "All topics"}</button></div></div>${figure}</article>`;
    }).join("")}
  </section>`).join("");
  return { tiles, panels, css: rules.join("") };
}

export const userGuideStyles = `
  .help-head{margin-bottom:22px}.eyebrow{display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:700;letter-spacing:.08em;color:var(--vscode-descriptionForeground);margin:0 0 8px}
  .topics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:12px;margin:0 0 26px}
  .topic{all:unset;box-sizing:border-box;cursor:pointer;display:grid;grid-template-columns:auto 1fr;gap:2px 12px;padding:14px 16px;border:1px solid var(--vscode-widget-border);border-radius:10px;color:var(--vscode-foreground)}
  .topic:hover,.topic[aria-pressed="true"]{border-color:var(--vscode-focusBorder);background:var(--vscode-list-hoverBackground)}
  .topic:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
  .topic .num{grid-row:span 3;display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;font-weight:700;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
  .topic small{color:var(--vscode-descriptionForeground);line-height:1.45}.topic .count{font-size:11.5px;color:var(--vscode-textLink-foreground)}
  .step{display:grid;gap:18px;max-width:980px}
  .step[hidden],.topic-panel[hidden]{display:none}
  .step-text{max-width:680px}
  .counter{font-size:12px;font-weight:600;letter-spacing:.04em;color:var(--vscode-descriptionForeground);margin:0}
  .step h3{font-size:22px;margin:4px 0 8px}
  .marks{list-style:none;padding:0;margin:14px 0;display:flex;flex-wrap:wrap;gap:10px 22px}.marks li{display:flex;gap:10px;align-items:flex-start}
  .pin{display:inline-grid;place-items:center;flex:none;width:22px;height:22px;border-radius:50%;font-size:12px;font-weight:700;color:#1b1d23;background:#f2a93b}
  .step-nav{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}.step-nav button.secondary{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
  .shot{position:relative;margin:0;border:1px solid var(--vscode-widget-border);border-radius:10px;overflow:hidden;box-shadow:0 12px 32px #0006}
  .shot img{display:block;width:100%;height:auto}
  .shot .box{position:absolute;border:2px solid #f2a93b;border-radius:8px;pointer-events:none}
  .shot .pin{position:absolute;transform:translate(-60%,-55%)}
  .topic-panel{margin-top:8px;padding-top:18px;border-top:1px solid var(--vscode-widget-border)}`;

/** Runs in the Help webview: shows one topic and moves between its steps. */
export const userGuideScript = `
  const tiles=[...document.querySelectorAll('[data-topic]')],panels=[...document.querySelectorAll('[data-panel]')];
  const directory=document.querySelector('[data-directory]');
  function showTopic(id,stepIndex=0,moveFocus=true){
    const panel=panels.find(item=>item.dataset.panel===id);
    const atIndex=directory && id==='topics';
    if(!atIndex&&!panel)return;
    if(directory)directory.hidden=!atIndex;
    for(const item of panels)item.hidden=item!==panel;
    for(const tile of tiles)tile.setAttribute('aria-pressed',String(tile.dataset.topic===id));
    const steps=panel?[...panel.querySelectorAll('.step')]:[];
    if(!steps[stepIndex])stepIndex=0;
    steps.forEach((step,i)=>step.hidden=i!==stepIndex);
    if(directory)api.setState({...api.getState(),topic:id,step:stepIndex});
    if(!moveFocus)return;
    const visible=atIndex?directory:(steps[stepIndex]||panel);
    const target=atIndex?tiles[0]:visible.querySelector('h2,h3');
    if(target){if(!atIndex)target.tabIndex=-1;target.focus({preventScroll:true});}
    if(directory)window.scrollTo(0,0);else visible.scrollIntoView({block:'start'});
  }
  if(directory)showTopic(api.getState()?.topic||'start',api.getState()?.step||0,false);
  for(const tile of tiles)tile.addEventListener('click',()=>showTopic(tile.dataset.topic));
  for(const jump of document.querySelectorAll('[data-jump]'))jump.addEventListener('click',()=>showTopic(jump.dataset.jump));
  for(const button of document.querySelectorAll('[data-guide]'))button.addEventListener('click',()=>{
    if(button.dataset.guide==='topics'){
      if(directory)showTopic('topics');
      else{showTopic('start');document.querySelector('.help-head').scrollIntoView({block:'start'});}
      return;
    }
    const step=button.closest('.step'),panel=button.closest('[data-panel]');
    const steps=[...panel.querySelectorAll('.step')],index=steps.indexOf(step)+(button.dataset.guide==='next'?1:-1);
    if(steps[index])showTopic(panel.dataset.panel,index);
  });`;
