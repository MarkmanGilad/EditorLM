import { accountText } from "./accountMessages.js";
import { isLocale } from "./interfaceLocale.js";

/** Static shell + text-only DOM updates. No credentials, URLs, prices or conversation content. */
export function accountUsageHtml(locale: string): string {
  const t = accountText.bind(null, locale);
  return `<section id="project-usage"><h2>${t("activity")}</h2>
    <p class="hint">${t("activityHint")}</p>
    <div id="usage-chart" class="usage-chart" role="img" aria-label="${t("dailyTokens")}"></div>
    <button type="button" id="refresh-usage">${t("refreshUsage")}</button>
    <p id="usage-status" role="status">${t("loadingUsage")}</p>
    <p id="usage-meta"></p><h3>${t("totals")}</h3><div id="usage-totals" class="usage-table"></div>
    <details><summary>${t("daily")}</summary><div id="usage-daily" class="usage-table"></div></details>
    <p class="hint">${t("tokensHint")}</p>
    <details><summary>${t("coverage")}</summary><ul id="usage-warnings" lang="en" dir="ltr"></ul></details></section>`;
}

export function accountUsageScript(language: string | boolean): string {
  const locale = language === true ? "he" : isLocale(language) ? language : "en";
  const t = accountText.bind(null, locale);
  const labels = [t("agent"), t("model"), t("input"), t("output"), t("cacheRead"), t("cacheWrite"), t("total")];
  // Local usage collection returns two fixed English messages. Keep worker diagnostics unchanged.
  const errors = (["usageProjectRequired", "usageUnavailable"] as const).map(key => [accountText("en", key), t(key)]);
  return `{
    const usageButton=document.getElementById('refresh-usage'),usageStatus=document.getElementById('usage-status');
    const locale=${JSON.stringify(locale)}, number=new Intl.NumberFormat(locale);
    function usageTable(id,rows,daily){
      const container=document.getElementById(id);container.replaceChildren();
      if(!rows.length){container.textContent=${JSON.stringify(t("noRecords"))};return;}
      const table=document.createElement('table'),head=document.createElement('thead'),body=document.createElement('tbody'),hr=document.createElement('tr');
      const labels=${JSON.stringify(labels)};if(daily)labels.unshift(${JSON.stringify(t("date"))});
      for(const label of labels){const th=document.createElement('th');th.scope='col';th.textContent=label;hr.appendChild(th);}head.appendChild(hr);table.appendChild(head);
      for(const row of rows){const tr=document.createElement('tr'),values=[row.agent,row.model,...['input','output','cacheRead','cacheWrite','total'].map(k=>row[k]===null?'—':number.format(row[k]))];if(daily)values.unshift(row.day);
        for(const [index,value] of values.entries()){const td=document.createElement('td');const column=index-(daily?1:0);td.dir=column===0||column===1?'auto':'ltr';td.textContent=value;tr.appendChild(td);}body.appendChild(tr);}
      table.appendChild(body);container.appendChild(table);
    }
    usageButton.onclick=()=>{usageButton.disabled=true;usageStatus.textContent=${JSON.stringify(t("refreshing"))};api.postMessage({command:'refresh-usage'});};
    window.addEventListener('message',event=>{const data=event.data;if(data?.type!=='project-usage')return;usageButton.disabled=false;
      if(data.error){usageStatus.textContent=new Map(${JSON.stringify(errors)}).get(data.error) || data.error;return;}const s=data.summary;if(!s)return;
      usageStatus.textContent=${JSON.stringify(t("partial"))};
      const dateFormat=new Intl.DateTimeFormat(locale,{timeZone:s.timeZone});
      document.getElementById('usage-meta').textContent='\\u2068'+s.project+'\\u2069 · '+${JSON.stringify(t("updated"))}+new Date(s.updatedAt).toLocaleString(locale,{timeZone:s.timeZone})+ ' · \\u2066'+s.timeZone+'\\u2069'+(s.first?' · '+dateFormat.format(new Date(s.first))+' – '+dateFormat.format(new Date(s.last)):'');
      const totals=s.agentTotals.flatMap(total=>{const models=s.totals.filter(row=>row.agent===total.agent);return models.length>1?[{...total,model:${JSON.stringify(t("allModels"))}},...models]:models;});
      usageTable('usage-totals',totals,false);usageTable('usage-daily',s.daily,true);
      const chart=document.getElementById('usage-chart');
      if(chart){const days=new Map();for(const row of s.daily)if(row.total!==null)days.set(row.day,(days.get(row.day)||0)+row.total);
        const recent=[...days].sort((a,b)=>a[0]<b[0]?-1:1).slice(-14),peak=Math.max(1,...recent.map(d=>d[1]));chart.replaceChildren();
        for(const [day,total] of recent){const column=document.createElement('div');column.className='day';column.title=day+' · '+number.format(total);
          const bar=document.createElement('i');if(bar.style)bar.style.height=Math.max(3,Math.round(total*100/peak))+'%';
          const label=document.createElement('small');label.dir='ltr';label.textContent=day.slice(5);column.appendChild(bar);column.appendChild(label);chart.appendChild(column);}
        chart.hidden=!recent.length;}
      const list=document.getElementById('usage-warnings');list.replaceChildren();for(const warning of s.warnings){const li=document.createElement('li');li.textContent=warning;list.appendChild(li);}
    });
    api.postMessage({command:'usage-ready'});
  }`;
}
