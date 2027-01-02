// Also bundled into the Office viewer. Keep this entry self-contained.
// The host receives only explicit tag actions, never a stream of text selections.
const labels = {
  actions: { ar: 'إجراءات الوسوم', en: 'Tag actions', es: 'Acciones de etiquetado', fr: 'Actions de marquage', he: 'פעולות תיוג' },
  hint: { ar: 'حدّد مقطعًا لإضافة وسم إليه', en: 'Select a passage to tag it', es: 'Seleccione un pasaje para etiquetarlo', fr: 'Sélectionnez un passage pour lui attribuer une étiquette', he: 'סמנו קטע כדי לתייג אותו' },
  open: { ar: 'فتح النص لإضافة وسوم', en: 'Open text for tagging', es: 'Abrir texto para etiquetar', fr: 'Ouvrir le texte à étiqueter', he: 'פתח טקסט לתיוג' },
  show: { ar: 'إظهار التظليل', en: 'Show highlights', es: 'Mostrar resaltados', fr: 'Afficher les surlignages', he: 'הצג הדגשות' },
  hide: { ar: 'إخفاء التظليل', en: 'Hide highlights', es: 'Ocultar resaltados', fr: 'Masquer les surlignages', he: 'הסתר הדגשות' },
  passage: { ar: 'إضافة وسم إلى المقطع…', en: 'Tag passage…', es: 'Etiquetar pasaje…', fr: 'Étiqueter le passage…', he: 'תייג קטע…' },
  pending: { ar: 'نص مستخرج بالتعرّف الضوئي على الحروف بانتظار المراجعة', en: 'OCR text awaiting review', es: 'Texto OCR pendiente de revisión', fr: 'Texte issu de la reconnaissance optique en attente de vérification', he: 'טקסט מזיהוי סריקה שממתין לבדיקה' },
  detail: { ar: 'تفاصيل المقطع', en: 'Passage details', es: 'Detalles del pasaje', fr: 'Détails du passage', he: 'פרטי הקטע' },
};

export function installReadingTags(adapter, api, selectionSession) {
  const type = 'editorlm-reading-tags/v1';
  const instance = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const printMedia = window.matchMedia('print');
  const pages = new Map();
  let language = 'en', generation = 0, serial = 0;
  let animation, resize, observer, timer, hoverTimer, previewTimer;
  let hidden = false, hasMarks = false, manual = false, selecting = false;
  let saved, goal, preview, pointed, wordDrag, fallback, enabled = false;
  const say = key => labels[key][language];
  const send = (action, fields = {}) => {
    if (!signal.aborted) api.postMessage({ type, selectionSession, packet: { action, instance, gen: generation, ...fields } });
  };
  const el = (kind, name, parent) => {
    const node = document.createElement(kind);
    node.className = name;
    parent.append(node);
    return node;
  };
  const css = el('style', '', document.head);
  css.textContent = [
    // Give the controls their own row outside both scrollports. A hit test
    // cannot distinguish images and links drawn into a single PDF canvas.
    '.elm-reading-ui{display:none;color-scheme:light dark;font:13px/1.35 system-ui,sans-serif}',
    '@media screen{',
    // A stable scrollport keeps the last visible line in reach even on the
    // first selection, before a document has any existing highlights.
    '.elm-reading-ui:not([hidden]){position:fixed;display:flex;align-items:center;gap:6px;padding:4px 8px;box-sizing:border-box;inset-inline:0;bottom:0;height:42px;background:var(--vscode-editorWidget-background,Canvas);border-top:1px solid var(--vscode-panel-border,#8885);user-select:none}',
    'body:has(>.elm-reading-ui:not([hidden]))>:is(#outerContainer,#viewer-root){height:calc(100% - 42px)}',
    '.elm-reading-ui:has(button:not([hidden])) .elm-reading-hint{display:none}',
    '.elm-reading-hint{margin-inline:4px;color:var(--vscode-descriptionForeground,CanvasText);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '}',
    '.elm-reading-ui [hidden]{display:none!important}',
    '.elm-reading-ui button{appearance:none;pointer-events:auto;border:1px solid var(--vscode-contrastBorder,#73829a);border-radius:6px;background:var(--vscode-button-background,#1758a2);color:var(--vscode-button-foreground,#fff);padding:5px 11px;cursor:pointer;font:inherit;max-width:calc(100vw - 16px);box-shadow:0 1px 4px #0002;text-align:start}',
    '.elm-reading-ui button:hover{background:var(--vscode-button-hoverBackground,#15437b)}',
    '.elm-reading-ui button:focus-visible{outline:2px solid var(--vscode-focusBorder,#397bd5);outline-offset:2px}',
    '.elm-reading-ui .elm-secondary{color:var(--vscode-editor-foreground,#1d3654);background:var(--vscode-editorWidget-background,#fff)}',
    '.elm-reading-ui .elm-secondary:hover{border-color:var(--vscode-focusBorder,#307acf)}',
    '.elm-reading-actions{display:contents}',
    '.elm-reading-ui button{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
    '.elm-reading-actions button:first-child{margin-inline-start:auto}',
    '@media (max-width:360px){.elm-reading-ui button{padding-inline:5px}}',
    '.elm-reading-layer,.elm-reading-overlay,.elm-scan-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}',
    '.elm-reading-layer,.elm-reading-overlay{user-select:none;z-index:4}',
    '.elm-reading-chip{position:absolute;box-sizing:border-box;border-radius:2px;pointer-events:none}',
    '.elm-reading-chip.elm-destination{outline:2px solid #046ac7;outline-offset:1px;box-shadow:0 0 0 3px #fff9}',
    '.elm-scan-layer{z-index:2;user-select:text}',
    '.elm-scan-layer>span{position:absolute;color:transparent;overflow:hidden;white-space:pre;pointer-events:auto;line-height:1;cursor:text;forced-color-adjust:none}',
    '.elm-scan-layer>span.elm-word-selected{background:#1680d95c;outline:1px solid #005bb6}',
    '@media print{.elm-reading-layer,.elm-reading-overlay,.elm-reading-ui,.elm-scan-layer{display:none!important}}',
    '@media (forced-colors:active){.elm-reading-chip{border-bottom:2px solid Highlight}.elm-reading-chip.elm-destination{outline-color:Highlight}}',
  ].join('\n');
  const ui = el('div', 'elm-reading-ui', document.body);
  ui.hidden = true;
  ui.setAttribute('role', 'group');
  const hint = el('span', 'elm-reading-hint', ui);
  const action = el('button', 'elm-reading-popup', ui);
  const detail = el('button', 'elm-reading-popup elm-secondary', ui);
  const tools = el('div', 'elm-reading-actions', ui);
  const toggle = el('button', 'elm-secondary', tools);
  const open = el('button', 'elm-secondary', tools);
  toggle.hidden = open.hidden = action.hidden = detail.hidden = true;
  for (const button of [toggle, open, action, detail]) {
    button.type = 'button';
    button.addEventListener('mousedown', e => e.preventDefault(), { signal });
  }

  function clearDetail() {
    clearTimeout(hoverTimer);
    pointed = undefined;
    detail.hidden = true;
  }

  function buttons() {
    ui.hidden = !enabled;
    ui.lang = language;
    ui.dir = language === 'he' || language === 'ar' ? 'rtl' : 'ltr';
    ui.setAttribute('aria-label', say('actions'));
    hint.textContent = say('hint');
    const page = pages.get(adapter.current());
    const incomplete = page && page.painted && (!page.groups.size || [...page.groups.values()].some(g => !g.valid));
    open.hidden = !fallback && !incomplete;
    open.title = open.textContent = say('open');
    toggle.hidden = !hasMarks;
    toggle.title = toggle.textContent = say(hidden ? 'show' : 'hide');
    toggle.setAttribute('aria-pressed', String(!hidden));
  }

  function drop(page, notify = true) {
    pages.delete(page.number);
    if (notify) send('unload', { page: page.number, request: page.request });
    page.layer.remove();
    page.scan?.remove();
    if (saved?.parts.some(p => p.page === page.number)) clearSelection();
    if (pointed?.page === page.number) clearDetail();
  }

  function clearSelection() {
    saved = undefined;
    manual = false;
    wordDrag = undefined;
    action.hidden = true;
    for (const page of pages.values()) {
      for (const node of page.scan?.querySelectorAll('.elm-word-selected') ?? []) node.classList.remove('elm-word-selected');
    }
  }

  function reset() {
    enabled = false;
    fallback = undefined;
    clearSelection();
    for (const page of pages.values()) drop(page, false);
    clearDetail();
    ui.hidden = true;
    observer?.disconnect();
    resize?.disconnect();
    clearTimeout(timer);
    cancelAnimationFrame(animation);
    animation = 0;
  }

  function schedule() {
    if (enabled && !printMedia.matches && !animation) animation = requestAnimationFrame(refresh);
  }

  function watch() {
    if (!observer) {
      observer = new MutationObserver(entries => {
        for (const e of entries) {
          const owner = e.target.nodeType === Node.TEXT_NODE ? e.target.parentElement : e.target;
          if (owner?.closest?.('.elm-reading-layer,.elm-scan-layer') && e.type !== 'characterData') continue;
          if (e.type === 'childList' && ![...e.addedNodes, ...e.removedNodes].some(n =>
            !n.matches?.('.elm-reading-layer,.elm-scan-layer'))) continue;
          // PDF.js moves an empty end-of-content helper during every drag.
          // It must not invalidate the selection or trigger a second mapping.
          const changedText = e.type === 'characterData' || (e.type === 'childList' &&
            [...e.addedNodes, ...e.removedNodes].some(n => n.textContent?.trim() && !n.matches?.('.endOfContent')));
          if (changedText) {
            // An invalid run can disappear from the next mapping. Re-read even
            // an empty group when the renderer restores its original text.
            for (const page of pages.values()) {
              if (page.surface.contains(e.target) || page.scan?.contains(e.target)) page.changed = true;
            }
          }
          schedule();
        }
      });
      resize = new ResizeObserver(schedule);
    }
    observer.observe(adapter.root, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style', 'data-page-index', 'data-page-number'] });
    resize.observe(adapter.root);
    schedule();
  }

  function sameText(page) {
    return !page.changed && page.layer.isConnected && page.layer.parentNode === page.parent &&
      adapter.root.contains(page.surface) && page.parent.contains(page.surface) &&
      [...page.groups.values()].every(g => g.runs.every(run =>
        run.node.isConnected && run.node.data === g.text.slice(run.start, run.end) &&
        (run.span ? page.scan?.parentNode === page.parent && run.span.parentNode === page.scan &&
          run.node.parentNode === run.span : page.surface.contains(run.node))));
  }

  // A click can precede both MutationObserver and the next drawing frame.
  function currentText(page) {
    if (pages.get(page.number) !== page) return false;
    if (sameText(page)) return true;
    drop(page);
    schedule();
    return false;
  }

  function refresh() {
    animation = 0;
    if (!enabled || printMedia.matches) return;
    const visible = adapter.visible().slice(0, 16);
    const keep = new Set(visible.map(v => v.number));
    for (const page of pages.values()) {
      if (!keep.has(page.number) && (!selecting || !page.surface.isConnected)) drop(page);
    }
    for (const v of visible) {
      const { number, surface, parent, stamp } = v;
      const prior = pages.get(number);
      if (prior && prior.surface === surface && prior.stamp === stamp && sameText(prior)) continue;
      if (prior) drop(prior);
      const layer = el('div', 'elm-reading-layer', parent);
      layer.setAttribute('aria-hidden', 'true');
      const request = ++serial;
      const state = { ...v, request, groups: new Map(), painted: false, layer, chips: [] };
      pages.set(number, state);
      const gen = generation;
      void Promise.resolve().then(() => adapter.read(v)).then(groups => {
        if (gen !== generation || pages.get(number) !== state) return;
        const seen = new Set();
        const blocks = [];
        for (const group of groups) {
          if (seen.has(group.key) || !group.text || group.text.length > 131072) continue;
          seen.add(group.key);
          state.groups.set(group.key, group);
          blocks.push({ key: group.key, text: group.text, joins: group.joins });
        }
        send('page', { page: number, request, groups: blocks,
          width: v.width, height: v.height });
      }).catch(() => {
        if (pages.get(number) === state) { state.painted = true; buttons(); }
      });
    }
    buttons();
  }

  function rectStyle(node, box, bounds) {
    node.style.left = (box.left - bounds.left) / bounds.width * 100 + '%';
    node.style.top = (box.top - bounds.top) / bounds.height * 100 + '%';
    node.style.width = box.width / bounds.width * 100 + '%';
    node.style.height = box.height / bounds.height * 100 + '%';
  }

  function scanGroup(page, words) {
    if (!page.toDisplay || !Array.isArray(words) || !words.length) return;
    const layer = page.scan = el('div', 'elm-scan-layer', page.parent);
    const runs = [];
    let text = '';
    for (const word of words) {
      if (text) text += ' ';
      const span = el('span', '', layer);
      const points = page.toDisplay(word.points);
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const left = Math.min(...xs), top = Math.min(...ys);
      const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
      if (width <= 0 || height <= 0) { layer.remove(); return; }
      span.style.left = left * 100 + '%';
      span.style.top = top * 100 + '%';
      span.style.width = width * 100 + '%';
      span.style.height = height * 100 + '%';
      span.style.clipPath = 'polygon(' + points.map(p =>
        (p[0] - left) / width * 100 + '% ' + (p[1] - top) / height * 100 + '%').join(',') + ')';
      span.style.fontSize = Math.max(1, height * page.height) + 'px';
      span.dir = 'auto';
      span.dataset.word = String(runs.length);
      span.dataset.physicalPage = String(page.number);
      span.textContent = word.text;
      runs.push({ node: span.firstChild, start: text.length, end: text.length + word.text.length, span, points: word.points });
      text += word.text;
    }
    return { key: 'scan', text, runs };
  }

  function runRects(run, selection) {
    if (run.start >= selection.end || run.end <= selection.start || !run.node.isConnected) return [];
    const start = Math.max(run.start, selection.start) - run.start;
    const end = Math.min(run.end, selection.end) - run.start;
    if (run.span) return [run.span.getBoundingClientRect()];
    if (end > run.node.length) return [];
    const range = document.createRange();
    range.setStart(run.node, start);
    range.setEnd(run.node, end);
    return range.getClientRects();
  }

  // Word can split an RTL phrase into text, space and text in separate runs.
  // Paint one outline for touching fragments of this mark on the same line.
  // Keep the original ranges for evidence and the polygons for scanned words.
  function highlightBoxes(runs, mark) {
    const boxes = [];
    for (const run of runs) {
      for (const rect of runRects(run, mark)) {
        if (rect.width < 0.1 || !rect.height) continue;
        const last = boxes.at(-1);
        if (!run.span && last && !last.scan &&
            Math.abs(last.top - rect.top) <= 0.25 && Math.abs(last.height - rect.height) <= 0.25 &&
            Math.max(last.left, rect.left) <= Math.min(last.right, rect.right) + 0.25) {
          last.left = Math.min(last.left, rect.left);
          last.right = Math.max(last.right, rect.right);
          last.width = last.right - last.left;
        } else {
          boxes.push({left:rect.left, right:rect.right, top:rect.top, width:rect.width,
            height:rect.height, scan:run.span});
        }
      }
    }
    return boxes;
  }

  function paint(page, packet) {
    if (!currentText(page)) return;
    // A pending reply can arrive after print CSS has hidden the overlay.
    // Remap on return using the current text and screen dimensions.
    if (printMedia.matches) { drop(page); return; }
    page.painted = true;
    if (packet.scan && !page.groups.size) {
      const g = scanGroup(page, packet.scan);
      if (g) page.groups.set(g.key, g);
    }
    page.pending = packet.pending;
    const bounds = page.layer.getBoundingClientRect();
    if (!bounds.width || !bounds.height) { drop(page); return; }
    const fragment = document.createDocumentFragment();
    for (const group of packet.groups) {
      const local = page.groups.get(group.key);
      if (!local) continue;
      local.valid = true;
      for (const mark of group.marks) {
        let first = mark.first;
        for (const box of highlightBoxes(local.runs, mark)) {
          const chip = el('span', 'elm-reading-chip', fragment);
          rectStyle(chip, box, bounds);
          if (box.scan) chip.style.clipPath = box.scan.style.clipPath;
          chip.style.backgroundColor = mark.color + '59';
          chip.style.borderBottom = '1px solid ' + mark.color + 'ba';
          page.chips.push({ mark, first, chip });
          first = false;
        }
      }
    }
    page.layer.replaceChildren(fragment);
    applyVisibility();
    buttons();
    if (manual && !saved && !selecting) selectionChanged();
    if (goal) tryTarget();
  }

  function applyVisibility() {
    for (const page of pages.values()) for (const { chip, mark } of page.chips) {
      const wanted = preview === mark.id;
      chip.hidden = hidden && !wanted;
      chip.classList.toggle('elm-destination', wanted);
      chip.style.backgroundColor = hidden ? 'transparent' : mark.color + '59';
      chip.style.borderBottomColor = hidden ? 'transparent' : mark.color + 'ba';
    }
  }

  function finishTarget(ok, page) {
    if (!goal) return;
    const { serial, id } = goal;
    goal = undefined;
    clearTimeout(timer);
    send('arrived', { id, serial, shown: ok, page: page?.number, request: page?.request });
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { preview = undefined; applyVisibility(); }, 4200);
  }

  function tryTarget() {
    if (!goal || goal.checking) return;
    const page = pages.get(goal.page);
    if (!page?.painted || !currentText(page)) return;
    const dest = page.chips.find(c => c.mark.id === goal.id && c.first);
    if (!dest) {
      const next = adapter.next?.(goal.key, page.number);
      if (!next || next <= page.number) return finishTarget(false, page);
      goal.page = next;
      void Promise.resolve(adapter.go(next)).then(schedule).catch(() => finishTarget(false, page));
      return;
    }
    const active = goal;
    active.checking = true;
    preview = goal.id;
    applyVisibility();
    dest.chip.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (goal !== active) return;
      active.checking = false;
      if (!dest.chip.isConnected || !currentText(page)) return schedule();
      const r = dest.chip.getBoundingClientRect(), b = adapter.root.getBoundingClientRect();
      finishTarget(!!r.width && !!r.height && r.bottom > Math.max(b.top, 0) && r.top < Math.min(innerHeight, b.bottom)
        && r.right > Math.max(0, b.left) && r.left < Math.min(innerWidth, b.right), page);
    }));
  }

  function selectionLabel(page) {
    action.textContent = say('passage');
    action.title = page?.pending ? say('pending') : action.textContent;
  }

  function detailLabel(label) {
    const text = say('detail');
    detail.title = label ? text + ' · ' + label : text;
    detail.textContent = label ? text + ' · ' : text;
    if (label) el('bdi', '', detail).textContent = label;
  }

  function showSelection(parts, page) {
    clearDetail();
    fallback = undefined;
    saved = { parts, page: page?.number ?? adapter.current() };
    selectionLabel(page);
    action.hidden = false;
  }

  function selectedPieces(range) {
    const parts = [];
    const seen = new Set();
    for (const page of pages.values()) {
      for (const group of page.groups.values()) {
        for (const run of group.runs) {
          const { node } = run;
          if (!node.isConnected || !range.intersectsNode(node)) continue;
          seen.add(node);
          const a = range.startContainer === node ? range.startOffset : 0;
          const b = range.endContainer === node ? range.endOffset : node.length;
          if (b <= a || !node.data.slice(a, b).trim()) continue;
          if (!group.valid || (run.span && (a > 0 || b !== node.length))) return;
          parts.push({ page: page.number, request: page.request, key: group.key, start: run.start + a, end: run.start + b });
        }
      }
    }
    if (!parts.length || parts.length > 4096 || !validSelection(parts)) return;
    // All selected characters must belong to known runs. Ignore only whitespace separators.
    const root = range.commonAncestorContainer;
    if (root.nodeType === Node.TEXT_NODE && !seen.has(root)) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (!seen.has(node) && node.data.trim() && range.intersectsNode(node) &&
        !node.parentElement.closest('[aria-hidden="true"],.elm-reading-layer')) return;
    }
    parts.sort((a, b) => a.page - b.page || a.key.localeCompare(b.key) || a.start - b.start);
    const groups = [];
    for (const part of parts) {
      const previous = groups.at(-1);
      if (previous && previous.page === part.page && previous.key === part.key) {
        const g = pages.get(part.page).groups.get(part.key);
        if (previous.end > part.start || g.text.slice(previous.end, part.start).trim()) return;
        previous.end = part.end;
      } else groups.push(part);
    }
    return groups;
  }

  function selectionChanged() {
    if (!enabled || selecting || !manual || wordDrag) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) {
      action.hidden = true;
      if (document.hasFocus()) saved = undefined;
      return;
    }
    const range = selection.getRangeAt(0);
    if (!adapter.root.contains(range.commonAncestorContainer)) return clearSelection();
    if (!range.getClientRects().length) return clearSelection();
    const parts = selectedPieces(range);
    if (parts?.length) {
      showSelection(parts, pages.get(parts[0].page));
    } else {
      saved = undefined;
      action.hidden = true;
      fallback = adapter.current();
      buttons();
    }
  }

  function validSelection(parts) {
    const checked = new Set();
    for (const part of parts) {
      const page = pages.get(part.page);
      if (!page || page.request !== part.request || !page.groups.get(part.key)?.valid) return false;
      if (!checked.has(page) && !currentText(page)) return false;
      checked.add(page);
    }
    return true;
  }

  function collect() {
    if (!saved || !validSelection(saved.parts)) {
      clearSelection();
      fallback = adapter.current();
      buttons();
      open.focus({ preventScroll: true });
      return;
    }
    // Measure only after the user's explicit action. A refreshed page invalidates
    // the selection above. The host still resolves all text and source identities.
    let count = 0;
    const parts = saved.parts.map(part => {
      const page = pages.get(part.page), group = page.groups.get(part.key);
      if (!group || !page.pdfQuad || count > 4096) return part;
      const bounds = page.layer.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return part;
      const quads = [];
      let { start, end } = part;
      while (start < end && /\s/u.test(group.text[start])) start++;
      while (start < end && /\s/u.test(group.text[end - 1])) end--;
      for (const run of group.runs) {
        for (const rect of runRects(run, { start, end })) {
          if (rect.width < 0.1 || !rect.height) continue;
          if (++count > 4096) return part;
          quads.push(run.points ? page.sourceQuad(run.points) : page.pdfQuad(rect, bounds));
        }
      }
      return quads.length ? { ...part, quads } : part;
    });
    send('tag', { ...saved, parts });
  }

  function onPointerDown(e) {
    if (!enabled || !e.isTrusted || ui.contains(e.target) || e.button !== 0) return;
    clearSelection();
    clearDetail();
    if (!adapter.root.contains(e.target)) return;
    manual = true;
    selecting = true;
    const span = e.target.closest?.('.elm-scan-layer > span');
    if (span && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const page = pages.get(Number(span.dataset.physicalPage));
      if (!page?.groups.get('scan')?.valid) return;
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      wordDrag = { page, index: Number(span.dataset.word), pointer: e.pointerId };
      extendScan(span);
    }
  }

  function extendScan(span) {
    if (!wordDrag) return;
    const { page, index } = wordDrag;
    if (!span || span.parentNode !== page.scan) return;
    const last = Number(span.dataset.word);
    const runs = page.groups.get('scan').runs;
    const a = Math.min(index, last), b = Math.max(index, last);
    for (let i = 0; i < runs.length; i++) runs[i].span.classList.toggle('elm-word-selected', i >= a && i <= b);
    saved = { parts: [{ page: page.number, request: page.request, key: 'scan', start: runs[a].start, end: runs[b].end }], page: page.number };
  }

  function onPointerUp(e) {
    if (!enabled || !selecting || !e.isTrusted) return;
    selecting = false;
    if (wordDrag && saved) {
      const { page } = wordDrag;
      extendScan(document.elementFromPoint(e.clientX, e.clientY));
      showSelection(saved.parts, page);
      return;
    }
    requestAnimationFrame(selectionChanged);
  }

  function hover(e) {
    if (!enabled || !e.isTrusted) return;
    if (selecting) {
      if (wordDrag?.pointer === e.pointerId) extendScan(document.elementFromPoint(e.clientX, e.clientY));
      return;
    }
    if (ui.contains(e.target)) { clearTimeout(hoverTimer); return; }
    if (hidden || !action.hidden || e.buttons) return;
    let found;
    for (const page of pages.values()) {
      const r = page.layer.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
      for (const c of page.chips) {
        const box = c.chip.getBoundingClientRect();
        if (box.left <= e.clientX && e.clientX <= box.right && box.top <= e.clientY && e.clientY <= box.bottom) {
          found = { page: page.number, id: c.mark.id, chip: c.chip, label: c.mark.label };
          break;
        }
      }
    }
    clearTimeout(hoverTimer);
    if (!found) {
      // Allow time to reach the dock without replacing its target in transit.
      if (!detail.hidden) hoverTimer = setTimeout(() => { if (document.activeElement !== detail) clearDetail(); }, 1500);
      return;
    }
    hoverTimer = setTimeout(() => {
      if (!action.hidden || !found.chip.isConnected || hidden || selecting) return;
      pointed = found;
      detailLabel(found.label);
      detail.hidden = false;
    }, 180);
  }

  async function receive(m) {
    if (!m || signal.aborted) return;
    if (m.action === 'discover') return send('ready');
    if (m.instance !== instance || !Number.isSafeInteger(m.gen) || m.gen < generation) return;
    if (m.gen > generation) {
      generation = m.gen;
      reset();
      goal = preview = undefined;
    }
    if (m.action === 'clear' || m.action === 'inactive') return reset();
    if (m.action === 'begin') {
      language = typeof m.language === 'string' && Object.hasOwn(labels.actions, m.language) ? m.language : 'en';
      // A second begin for this bound instance updates just the controls.
      // A changed generation already discarded the old selection in reset().
      if (enabled) {
        buttons();
        if (saved) selectionLabel(pages.get(saved.page));
        if (pointed) detailLabel(pointed.label);
        return;
      }
      const data = await adapter.identity();
      if (generation === m.gen) send('bound', data);
    } else if (m.action === 'render') {
      enabled = true;
      hasMarks = m.hasMarks;
      buttons();
      watch();
    } else if (enabled && m.action === 'paint') {
      const page = pages.get(m.page);
      if (page && page.request === m.request && !page.painted) paint(page, m);
    } else if (enabled && m.action === 'collect') {
      collect();
    } else if (enabled && m.action === 'unmapped') {
      saved = undefined;
      fallback = m.page || adapter.current();
      action.hidden = true;
      buttons();
      open.focus({ preventScroll: true });
    } else if (enabled && m.action === 'go') {
      goal = m;
      clearTimeout(previewTimer);
      clearTimeout(timer);
      timer = setTimeout(() => finishTarget(false), 11500);
      await adapter.go(m.page);
      schedule();
      if (goal === m) tryTarget();
    }
  }

  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    reset();
    clearTimeout(previewTimer);
    adapter.dispose?.();
    ui.remove();
    css.remove();
  }

  window.addEventListener('message', e => {
    if (e.data?.type !== type || e.data.selectionSession !== selectionSession) return;
    void receive(e.data.packet).catch(() => {
      if (goal) finishTarget(false);
      if (e.data.packet?.action === 'begin') send('bound', { sha256: '' });
    });
  }, { signal });
  window.addEventListener('pagehide', dispose, { signal, once: true });
  window.addEventListener('resize', schedule, { signal });
  // Print preview need not resize the document. Its media transition is
  // the only indication that a refresh requested during printing may run.
  printMedia.addEventListener('change', schedule, { signal });
  window.addEventListener('afterprint', schedule, { signal });
  window.addEventListener('scroll', () => {
    clearDetail();
    if (fallback !== adapter.current()) fallback = undefined;
    schedule();
  }, { signal, capture: true, passive: true });
  window.addEventListener('pointerdown', onPointerDown, { signal, capture: true });
  window.addEventListener('pointerup', onPointerUp, { signal, capture: true });
  window.addEventListener('pointermove', hover, { signal, capture: true, passive: true });
  window.addEventListener('pointercancel', () => { selecting = false; clearSelection(); }, { signal });
  window.addEventListener('keydown', e => {
    if (!enabled || !e.isTrusted) return;
    if (e.key === 'Escape') {
      clearDetail();
      clearSelection();
    } else if (e.shiftKey && /^(Arrow|Home|End|Page)/.test(e.key) ||
               (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      clearSelection();
      manual = true;
    }
  }, { signal, capture: true });
  document.addEventListener('selectionchange', selectionChanged, { signal });
  document.addEventListener('copy', e => {
    if (!wordDrag || !saved || !e.clipboardData || !e.isTrusted || !validSelection(saved.parts)) return;
    const { start, end } = saved.parts[0];
    e.clipboardData.setData('text/plain', wordDrag.page.groups.get('scan').text.slice(start, end));
    e.preventDefault();
  }, { signal });
  detail.addEventListener('click', () => {
    if (pointed?.chip.isConnected) send('details', { id: pointed.id, page: pointed.page });
  }, { signal });
  action.addEventListener('click', collect, { signal });
  open.addEventListener('click', () => send('text', { page: fallback ?? adapter.current() }), { signal });
  toggle.addEventListener('click', () => {
    hidden = !hidden;
    clearDetail();
    applyVisibility();
    buttons();
  }, { signal });
  adapter.watch?.(schedule);
  send('ready');
  return dispose;
}
