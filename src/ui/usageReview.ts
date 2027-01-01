// Both surfaces present the same terms and send the same explicit decision.
// Checkbox state belongs only to this document. Never persist or replay it.
export function usageReviewHtml(he: boolean): string {
  const t = (en: string, hebrew: string) => he ? hebrew : en;
  return `<section id="usage-review" aria-labelledby="usage-heading"><h2 id="usage-heading" tabindex="-1">${t("Before you continue", "לפני שממשיכים")}</h2>
  <p>${t("Please accept both conditions. You’ll choose your AI assistant later. This does not approve a purchase or an assistant download.", "יש לאשר את שני התנאים. בחירת סוכן ה־AI תיעשה בהמשך. אישור זה אינו מאשר רכישה או הורדת סוכן.")}</p>
  <label class="consent"><input id="local-tools-consent" type="checkbox" autocomplete="off"> ${t("Allow EditorLM's local tools, including embedding and semantic search, for my projects. Native agent trust controls still apply.", "אני מאשר שימוש בכלים המקומיים של EditorLM, כולל הטמעה וחיפוש סמנטי, בפרויקטים שלי. בקרות האמון של הסוכן עדיין חלות.")}</label>
  <label class="consent"><input id="editorlm-token-consent" type="checkbox" autocomplete="off"> ${t("Embedding and semantic search use my EditorLM token allowance. My trial allowance and expiry are shown on the EditorLM website; I can request an extension from support. Codex or Claude subscriptions are paid separately to their providers. Copilot usage follows your GitHub plan.", "הטמעה וחיפוש סמנטי משתמשים במכסת הטוקנים שלי ב־EditorLM. הקצאת הניסיון ותוקפה מוצגים באתר EditorLM; אפשר לבקש הארכה מהתמיכה. מנויי Codex או Claude משולמים בנפרד לספקים שלהם. השימוש ב־Copilot הוא לפי תוכנית GitHub שלך.")}</label>
  <div class="buttons"><button class="primary" data-command="accept-usage-consent" disabled>${t("Accept and Continue", "אשר והמשך")}</button></div></section>`;
}

export function usageReviewScript(documentId: number, home = false): string {
  return `{
    const local = document.getElementById('local-tools-consent');
    const costs = document.getElementById('editorlm-token-consent');
    const accept = document.querySelector('button[data-command="accept-usage-consent"]');
    const documentId = ${documentId};
    if (local && costs && accept) {
      const update = () => { accept.disabled = !(local.checked && costs.checked); };
      local.addEventListener('change', update);
      costs.addEventListener('change', update);
      accept.addEventListener('click', event => {
        if (!event.isTrusted || accept.disabled || !local.checked || !costs.checked) return;
        vscode.postMessage({command: 'accept-usage-consent', documentId,
          localToolsAccepted: local.checked === true, editorLmTokenCostsAccepted: costs.checked === true});
      });
      ${home ? homePresentationScript(documentId, false) : ""}
    }
  }`;
}

export function homePresentationScript(documentId: number, retry: boolean): string {
  return `{
    // The native view can resolve before its frame is attached. A panel-ready
    // message alone cannot confirm either the terms or the account warning.
    const heading = document.getElementById('${retry ? "account-retry" : "usage-heading"}');
    const controls = ${retry ? "[heading, heading?.querySelector('button[data-command=refresh-account]')]" : "[heading, local, costs, accept]"};
    let reported = false;
    const visible = () => {
      if (reported) return;
      const root = document.documentElement;
      const shown = element => {
        if (!element${retry ? " || element.disabled" : ""}) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth
          && rect.bottom <= root.scrollHeight + 1 && getComputedStyle(element).visibility === 'visible';
      };
      if (document.visibilityState !== 'visible' || innerHeight <= 0 || !heading ||
          !controls.every(shown) || root.scrollWidth > innerWidth + 1) return;
      if (document.activeElement === document.body) heading.focus();
      const rect = heading.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= innerHeight) return;
      ${retry ? `const button = controls[1];
      const bounds = button.getBoundingClientRect();
      const x = (bounds.left + bounds.right) / 2, y = (bounds.top + bounds.bottom) / 2;
      if (bounds.top < 0 || bounds.bottom > innerHeight || [heading, button].some(node => getComputedStyle(node).opacity === '0') ||
          !button.contains(document.elementFromPoint(x, y))) return;
      window.removeEventListener('scroll', visible, true);` : ""}
      reported = true;
      window.removeEventListener('resize', visible);
      document.removeEventListener('visibilitychange', visible);
      vscode.postMessage({command: '${retry ? "account-retry-visible" : "usage-review-visible"}', documentId: ${documentId}});
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('resize', visible);
    ${retry ? "window.addEventListener('scroll', visible, true);" : ""}
    requestAnimationFrame(visible);
  }`;
}
