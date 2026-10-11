import { cloudStorageState } from "../gateway/cloudStorage.js";
import { serviceDeployment } from "../gateway/serviceDeployment.js";
import type { CloudStorageState } from "../gateway/cloudStorage.js";
import { storageWarningLevel, storageWarningText } from "./cloudStorageWarnings.js";

/** Machine-wide metadata, independent of project usage scans and account keys. */
export function accountStorageData(): { enabled: boolean } & Partial<CloudStorageState> {
  try {
    if (serviceDeployment().name !== "credits-new-azure") return { enabled: false };
    const value=cloudStorageState();
    return { enabled: true, state:value.state, ...(value.usedBytes!==undefined?{usedBytes:value.usedBytes}:{}),
      ...(value.quotaBytes!==undefined?{quotaBytes:value.quotaBytes}:{}),
      ...(value.warningPolicy?{warningPolicy:{revision:value.warningPolicy.revision,
        firstPercent:value.warningPolicy.firstPercent,finalPercent:value.warningPolicy.finalPercent}}:{}) };
  } catch { return { enabled:true, state:"unknown" }; }
}

export function accountStorageHtml(he: boolean): string {
  return `<section id="cloud-storage" hidden><h2>${he?"אחסון בענן":"Cloud storage"}</h2>
    <p id="cloud-storage-amount" dir="ltr"></p><p id="cloud-storage-status" role="status" aria-live="polite"></p>
    <button type="button" id="refresh-storage">${he?"רענן מצב אחסון":"Refresh storage"}</button>
    <button type="button" data-action="my-account">${he?"הרחבת אחסון בחשבון שלי":"Increase storage in My Account"}</button>
    <p class="hint">${he?"הנפח כולל את כל הקבצים בדיסק האישי. להרחבת המכסה, פתח את החשבון שלי.":"Usage includes all files on your personal disk. To increase the limit, open My Account."}</p></section>`;
}

export function accountStorageScript(he: boolean): string {
  const unavailable=he?"לא ניתן לאמת כרגע את מצב האחסון. קליטת חומר חדש ממתינה.":"Storage status cannot be verified right now. New source processing will wait.";
  return `{
    const warningLevel=${storageWarningLevel.toString()},warningText=${storageWarningText.toString()};
    const section=document.getElementById('cloud-storage'),amount=document.getElementById('cloud-storage-amount'),
      status=document.getElementById('cloud-storage-status'),button=document.getElementById('refresh-storage');
    function unavailable(){amount.textContent='';amount.title='';status.textContent=${JSON.stringify(unavailable)};}
    function gib(value){const unit=1073741824n;return (value/unit).toLocaleString(${JSON.stringify(he?"he-IL":"en-US")})+'.'+((value%unit)*100n/unit).toString().padStart(2,'0');}
    button.onclick=()=>{button.disabled=true;api.postMessage({command:'refresh-storage'});};
    window.addEventListener('message',event=>{const message=event.data;if(message?.type!=='cloud-storage')return;
      button.disabled=false;const value=message.storage;section.hidden=value?.enabled===false;
      if(section.hidden){amount.textContent='';amount.title='';status.textContent='';return;}
      try {
        const level=warningLevel(value);
        if(value?.enabled!==true||level===undefined)throw Error();
        const used=BigInt(value.usedBytes),quota=BigInt(value.quotaBytes);
        if(quota<=0n||value.state!==(used<quota?'available':'full'))throw Error();
        amount.textContent=gib(used)+' / '+gib(quota)+' GiB';
        amount.title=used.toString()+' / '+quota.toString()+' bytes';
        status.textContent=warningText(level,${he});
      }catch{unavailable();}
    });
    api.postMessage({command:'storage-ready'});
  }`;
}
