// Keep the viewer at 100%. A narrow split pane initially exposes the left
// edge of the page, which can leave its entire Hebrew body off-screen.
interface WebviewState {
  getState(): unknown;
  setState(state: unknown): void;
}

function startsOffscreen(page: HTMLElement, pane: HTMLElement) {
  const bounds = pane.getBoundingClientRect();
  const lines = new Map<string, { text: string; left: number }>();
  for (const run of page.querySelectorAll<HTMLElement>('[data-source-story="body"][data-source-path]')) {
    const key = run.dataset.sourcePath!;
    if (!/^\[\d+\]$/.test(key) || !run.textContent?.trim()) continue; // skip cells
    const box = run.getBoundingClientRect();
    if (!box.width || box.top >= bounds.bottom || box.bottom <= bounds.top) continue;
    if (!lines.has(key) && lines.size === 2) break;
    const row = lines.get(key) ?? { text:'', left:Infinity };
    row.text += run.textContent;
    row.left = Math.min(row.left, box.left);
    lines.set(key, row);
  }
  const [first, second] = lines.values();
  const hebrew = (text: string) => (text.match(/[א-ת]/g)?.length ?? 0) > (text.match(/[a-z]/ig)?.length ?? 0);
  if (!first || !hebrew(first.text)) return false;
  const hidden = (left: number) => left >= bounds.left + pane.clientWidth;
  // A short Hebrew title can be left-aligned above the first RTL paragraph.
  return hidden(first.left) || !!second && first.text.trim().split(/\s+/).length <= 2 &&
    hebrew(second.text) && hidden(second.left);
}

export function openWordViewport(root: HTMLElement, api: WebviewState, session: number, digest: Promise<string>) {
  const controller = new AbortController();
  const { signal } = controller;
  let pending = true, manual = false;
  const cancel = () => { pending = false; manual = true; };
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
    window.addEventListener(type, cancel, { signal, capture:true, passive:true });
  }
  window.addEventListener('message', ({ data }) => {
    if (data?.type === 'show-find' ||
        (data?.type === 'editorlm-reading-tags/v1' && data.selectionSession === session && data.packet?.action === 'go')) {
      pending = false;
      manual = false;
    }
  }, { signal });

  let frame = 0;
  const observer = new MutationObserver(schedule);
  function schedule() {
    if (!frame) frame = requestAnimationFrame(reveal);
  }
  function stopWatching() {
    observer.disconnect();
    clearTimeout(deadline);
    cancelAnimationFrame(frame);
  }
  async function reveal() {
    frame = 0;
    const page = root.querySelector<HTMLElement>('[data-ooxml-selection-surface="docx"][data-page-index="0"]');
    if (!page?.querySelector('[data-source-story="body"]')) return;
    let pane = page.parentElement;
    while (pane && pane !== root && getComputedStyle(pane).overflowX !== 'auto') pane = pane.parentElement;
    if (!pane || pane === root || !pane.clientWidth) return;
    stopWatching();
    const id = await digest;
    if (signal.aborted || !id || !root.contains(pane)) return;
    const state = api.getState() as { editorlmWordPan?: { id: string; left: number } } | null;
    if (state != null && !state.editorlmWordPan) return; // respect external restoration, including zero
    const saved = state?.editorlmWordPan;
    if (pending && !pane.scrollTop && !pane.scrollLeft && pane.scrollWidth > pane.clientWidth) {
      if (saved?.id === id && Number.isFinite(saved.left)) pane.scrollLeft = saved.left;
      else if (startsOffscreen(page, pane)) pane.scrollLeft = pane.scrollWidth;
    }
    let prior = pane.scrollLeft;
    const host = pane;
    host.addEventListener('scroll', () => {
      if (prior === host.scrollLeft) return;
      prior = host.scrollLeft;
      if (manual) api.setState({ ...api.getState() as object, editorlmWordPan: { id, left: prior } });
    }, { signal });
  }
  const deadline = setTimeout(stopWatching, 5000);
  observer.observe(root, { childList:true, subtree:true });
  schedule();
  window.addEventListener('pagehide', () => { stopWatching(); controller.abort(); }, { once:true });
}
