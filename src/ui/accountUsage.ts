/** Static shell + text-only DOM updates. No credentials, URLs, prices or conversation content. */
export function accountUsageHtml(he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  return `<section id="project-usage"><h2>${t("Usage in the current project", "שימוש בפרויקט הנוכחי")}</h2>
    <p class="hint">${t("Local token records, across accounts. This is not your account balance. Updates every two minutes while EditorLM is open.", "רישום טוקנים מקומי בפרויקט, גם לאחר החלפת חשבון. זו אינה יתרת החשבון. מתעדכן מדי שתי דקות כש־EditorLM פתוח.")}</p>
    <button type="button" id="refresh-usage" class="secondary">${t("Refresh usage", "רענן שימוש")}</button>
    <p id="usage-status" role="status">${t("Loading local usage…", "טוען נתוני שימוש מקומיים…")}</p>
    <p id="usage-meta"></p><h3>${t("Project totals by agent and model", "סיכום הפרויקט לפי סוכן ומודל")}</h3><div id="usage-totals" class="usage-table"></div>
    <details><summary>${t("Daily breakdown", "פירוט לפי יום")}</summary><div id="usage-daily" class="usage-table"></div></details>
    <p class="hint">${t("Input excludes cache reads. Claude cache creation is also separate. Total counts each token once; reasoning is included in output. — means unavailable, not zero.", "קלט אינו כולל קריאה מהמטמון. ב־Claude גם יצירת מטמון מוצגת בנפרד. כל טוקן נספר פעם אחת בסך הכול; חשיבה כלולה בפלט. — פירושו לא זמין, ולא אפס.")}</p>
    <details><summary>${t("Measurement coverage (partial)", "כיסוי המדידה (חלקי)")}</summary><ul id="usage-warnings" dir="ltr"></ul></details></section>`;
}

export function accountUsageScript(he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  const labels = [t("Agent", "סוכן"), t("Model", "מודל"), t("Input", "קלט"), t("Output", "פלט"), t("Cache read", "קריאה ממטמון"), t("Cache creation", "יצירת מטמון"), t("Total", "סה״כ")];
  return `{
    const usageButton=document.getElementById('refresh-usage'),usageStatus=document.getElementById('usage-status');
    const number=new Intl.NumberFormat(${JSON.stringify(he ? "he-IL" : "en-US")});
    function usageTable(id,rows,daily){
      const container=document.getElementById(id);container.replaceChildren();
      if(!rows.length){container.textContent=${JSON.stringify(t("No measured records available (not zero).", "אין רשומות מדידה זמינות (אין פירוש הדבר אפס)."))};return;}
      const table=document.createElement('table'),head=document.createElement('thead'),body=document.createElement('tbody'),hr=document.createElement('tr');
      const labels=${JSON.stringify(labels)};if(daily)labels.unshift(${JSON.stringify(t("Date", "תאריך"))});
      for(const label of labels){const th=document.createElement('th');th.scope='col';th.textContent=label;hr.appendChild(th);}head.appendChild(hr);table.appendChild(head);
      for(const row of rows){const tr=document.createElement('tr'),values=[row.agent,row.model,...['input','output','cacheRead','cacheWrite','total'].map(k=>row[k]===null?'—':number.format(row[k]))];if(daily)values.unshift(row.day);
        for(const value of values){const td=document.createElement('td');td.dir='auto';td.textContent=value;tr.appendChild(td);}body.appendChild(tr);}
      table.appendChild(body);container.appendChild(table);
    }
    usageButton.onclick=()=>{usageButton.disabled=true;usageStatus.textContent=${JSON.stringify(t("Refreshing local usage…", "מרענן נתוני שימוש מקומיים…"))};api.postMessage({command:'refresh-usage'});};
    window.addEventListener('message',event=>{const data=event.data;if(data?.type!=='project-usage')return;usageButton.disabled=false;
      if(data.error){usageStatus.textContent=data.error;return;}const s=data.summary;if(!s)return;
      usageStatus.textContent=${JSON.stringify(t("Partial coverage — available local records", "כיסוי חלקי — הרשומות המקומיות הזמינות"))};
      const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:s.timeZone});
      document.getElementById('usage-meta').textContent=s.project+' · '+${JSON.stringify(t("Updated: ", "עודכן: "))}+new Date(s.updatedAt).toLocaleString()+ ' · '+s.timeZone+(s.first?' · '+dateFormat.format(new Date(s.first))+' – '+dateFormat.format(new Date(s.last)):'');
      const totals=s.agentTotals.flatMap(total=>{const models=s.totals.filter(row=>row.agent===total.agent);return models.length>1?[{...total,model:${JSON.stringify(t("All models", "כל המודלים"))}},...models]:models;});
      usageTable('usage-totals',totals,false);usageTable('usage-daily',s.daily,true);
      const list=document.getElementById('usage-warnings');list.replaceChildren();for(const warning of s.warnings){const li=document.createElement('li');li.textContent=warning;list.appendChild(li);}
    });
    api.postMessage({command:'usage-ready'});
  }`;
}
