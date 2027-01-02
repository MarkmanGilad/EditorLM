import { guideImages } from "./guideMarkers.js";
import { escapeHelp } from "./helpMessages.js";
import { guideCopy, helpTopicMessages, type GuideLabel } from "./helpTopicMessages.js";
import { message, type InterfaceLocale } from "./interfaceLocale.js";

/** Where the guide screenshots are served from inside the Help webview. */
export interface GuideImageSource { base: string; csp: string }

interface GuideStep { image?: string; title: GuideLabel; text: GuideLabel; marks?: Array<[string, string]> }
interface GuideTopic { id: string; title: GuideLabel; summary: GuideLabel; steps: GuideStep[] }

// Marker letters match scripts/guide-images. The extra desktop steps are text-only.
function guideTopics(platform: NodeJS.Platform, desktop: boolean): GuideTopic[] {
  const desktopSteps = (...steps: GuideStep[]) => desktop ? steps : [];
  return [
    { id: "workspace", title: "workspace", summary: "workspaceSummary", steps: [
      { image: "workspace", title: "areas", text: "areasText", marks: [["Explorer: the sources and work folders", "סייר הקבצים: התיקיות sources ו־work"], ["The open document", "המסמך הפתוח"], ["Your assistant’s chat", "חלון השיחה של הסוכן"], ["The EditorLM icon opens the panel", "הסמל של EditorLM פותח את הפאנל"]] },
      { image: "panel", title: "panel", text: "panelText", marks: [["Ask the assistant how to continue", "שאל את הסוכן כיצד להמשיך"], ["Sources available for search", "מקורות זמינים לחיפוש"], ["Your account and balance", "החשבון והיתרה"], ["Settings, account and Help", "הגדרות, חשבון ועזרה"]] },
    ] },
    { id: "sources", title: "sources", summary: desktop ? "sourcesDesktopSummary" : "sourcesSummary", steps: [
      { image: "sources", title: "copy", text: "copyText", marks: [["sources: your original documents", "sources: המסמכים המקוריים"], ["work: plans, drafts and finished documents", "work: תוכניות, טיוטות ומסמכים מוכנים"], ["Status bar: sources available for search", "שורת המצב: מקורות זמינים לחיפוש"]] },
      { image: "panel", title: "processing", text: "processingText", marks: [["", ""], ["How many sources are ready, and what is still in progress", "כמה מקורות מוכנים, ומה עדיין בעבודה"]] },
      ...desktopSteps(
        { title: "readiness", text: "readinessText" },
        { title: "scans", text: "scansText" },
        { title: "scanPermission", text: "scanPermissionText" },
        { title: "scanProblem", text: "scanProblemText" },
        { title: "tagDocuments", text: "tagDocumentsText" },
        { title: "tagPassage", text: "tagPassageText" },
        { title: "tagReturn", text: "tagReturnText" },
        { title: "tagNotes", text: "tagNotesText" },
      ),
    ] },
    { id: "agent", title: "agent", summary: desktop ? "writingSummary" : "agentSummary", steps: [
      { image: "agent", title: "ask", text: "askText", marks: [["Write here", "כותבים כאן"], ["The reply names the file and its folder", "התשובה מציינת את הקובץ ואת התיקייה"], ["Switch between assistant tabs", "מעבר בין לשוניות הסוכנים"]] },
      ...desktopSteps({ title: "firstDocument", text: "firstDocumentText" }, { title: "citation", text: "citationText" }),
      { title: "control", text: "controlText" },
    ] },
    { id: "word", title: "word", summary: "wordSummary", steps: [
      platform === "win32"
        ? { image: "office-menu", title: "wordOpen", text: "wordOpenText", marks: [["Open in Word", "פתח ב־Word"]] }
        : { title: "wordPrepare", text: "wordPrepareText" },
      { title: "review", text: platform === "win32" ? "reviewWindows" : "reviewViewer" },
    ] },
    { id: "template", title: "template", summary: "templateSummary", steps: [
      { image: "office-new", title: "templateCreate", text: "templateCreateText", marks: [["New Office document", "מסמך Office חדש"], ["Choose a template", "בחירת תבנית"]] },
    ] },
    { id: "account", title: "account", summary: desktop ? "accountDesktopSummary" : "accountSummary", steps: [
      { image: "account", title: "credits", text: "creditsText", marks: [["Available and used credits, and your plan", "קרדיטים זמינים ושנוצלו, והמנוי"], ["Account actions", "פעולות בחשבון"], ["Activity measured in this project", "פעילות שנמדדה בפרויקט הזה"]] },
      { image: "settings", title: "settings", text: desktop ? "languagesText" : "settingsText", marks: [["Languages", "שפות"], ["Assistants: installed; sign in from the assistant", "סוכנים: מותקנים; ההתחברות מתוך הסוכן"], ["Office settings", "הגדרות Office"]] },
      ...desktopSteps({ title: "browser", text: "browserText" }, { title: "browserProblem", text: "browserProblemText" }),
    ] },
  ];
}

/** Topic tiles plus one hidden panel per topic, each a short sequence of steps.
 *  Marker positions are returned as CSS because the webview policy blocks inline styles. */
export function userGuideTopicsHtml(locale: InterfaceLocale, images?: GuideImageSource, platform = process.platform, topicActions: Readonly<Record<string, string>> = {}, desktop = false): { tiles: string; panels: string; css: string } {
  const topics = guideTopics(platform, desktop);
  const he = locale === "he";
  const t = (key: GuideLabel) => guideCopy(locale, key);
  const number = new Intl.NumberFormat(locale);
  const rules: string[] = [];
  const tiles = topics.map((topic, index) => `<button type="button" class="topic" data-topic="${topic.id}" aria-controls="topic-${topic.id}"><span class="num">${number.format(index + 2)}</span><strong>${t(topic.title)}</strong><small>${t(topic.summary)}</small><span class="count">${escapeHelp(message(helpTopicMessages, locale, "steps", {total: number.format(topic.steps.length)}))}</span></button>`).join("");
  const panels = topics.map(topic => `<section class="topic-panel" id="topic-${topic.id}" data-panel="${topic.id}" hidden aria-label="${t(topic.title)}">
    ${topic.steps.map((step, index) => {
      const shot = step.image && images ? guideImages[step.image] : undefined;
      const label = (i: number) => he ? shot?.marks[i]?.label ?? "אבגד"[i] : "ABCD"[i];
      const marks = shot ? (step.marks ?? []).map(([en, hebrew], i) => ({ i, text: he ? hebrew : en })).filter(mark => mark.text && shot.marks[mark.i]) : [];
      if (shot) rules.push(`.fig-${step.image}{max-width:${shot.width}px}`);
      const figure = shot ? `<figure class="shot fig-${step.image}"><img src="${escapeHelp(images!.base)}/${step.image}.png" width="${shot.width}" height="${shot.height}" alt="${t(step.title)}">${marks.map(({ i }) => {
        const box = shot.marks[i], id = `m-${topic.id}-${index}-${i}`;
        rules.push(`.${id}.box{left:${box.x}%;top:${box.y}%;width:${box.w}%;height:${box.h}%}.${id}.pin{left:${Math.min(97, box.x + box.w)}%;top:${box.y}%}`);
        return `<span class="box ${id}"></span><span class="pin ${id}">${label(i)}</span>`;
      }).join("")}</figure>` : "";
      return `<article class="step" data-step="${index}" data-page="${step.title}"${index ? " hidden" : ""}><div class="step-text"><p class="counter">${escapeHelp(message(helpTopicMessages, locale, "step", {step: number.format(index + 1), total: number.format(topic.steps.length)}))}</p><h3>${t(step.title)}</h3><p>${t(step.text)}</p>
        ${marks.length ? `<ol class="marks">${marks.map(mark => `<li><span class="pin">${label(mark.i)}</span>${escapeHelp(mark.text)}</li>`).join("")}</ol>` : ""}
        ${index === 0 ? topicActions[topic.id] ?? "" : ""}<div class="step-nav"><button type="button" data-guide="next"${index === topic.steps.length - 1 ? " hidden" : ""}>${t("next")}</button><button type="button" class="secondary" data-guide="previous"${index === 0 ? " hidden" : ""}>${t("previous")}</button><button type="button" class="secondary" data-guide="topics">${t("all")}</button></div></div>${figure}</article>`;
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
  for(const jump of document.querySelectorAll('[data-jump]'))jump.addEventListener('click',()=>{
    const panel=panels.find(item=>item.dataset.panel===jump.dataset.jump);
    const page=jump.dataset.page;
    const step=page&&panel?[...panel.querySelectorAll('.step')].findIndex(item=>item.dataset.page===page):0;
    showTopic(jump.dataset.jump,step);
  });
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
