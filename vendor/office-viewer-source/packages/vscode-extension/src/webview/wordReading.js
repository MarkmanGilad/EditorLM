// No independent Word editor. Read the existing Silurus selection layer and
// reattach exact logical fragments after virtualization, scrolling or zoom.
export function enableWordReading(viewer, doc, root, digest, api, selectionSession, install) {
  let layout;
  let closed = false;
  const groups = new Map();
  const physical = new Map();
  const keyFor = source => {
    if (!Array.isArray(source?.path) || !source.path.length || source.path.length > 25 ||
        !source.path.every(n => Number.isInteger(n) && n >= 0 && n <= 9999999)) return;
    const story = source.story + ':' + source.storyInstance;
    if (!/^(body:body|(?:header|footer):(?:default|first|even)|(?:footnote|endnote):\d+)$/.test(story)) return;
    return story + ':' + source.path.join('.');
  };

  function logicalOrder(runs) {
    // Run indices in the XML are logical. The glyph fragments that share the
    // same XML run are laid out left-to-right on each visual line, even in Hebrew.
    const ordered = runs.slice().sort((a, b) =>
      a.sourceIndex - b.sourceIndex || a.page - b.page || a.y - b.y || a.index - b.index);
    for (let first = 0; first < ordered.length;) {
      const left = ordered[first];
      let last = first + 1;
      if (left.direction === 'rtl') {
        while (last < ordered.length && ordered[last].sourceIndex === left.sourceIndex &&
          ordered[last].page === left.page && Math.abs(ordered[last].y - left.y) < 0.5 &&
          (ordered[last].direction === 'rtl' || !ordered[last].text.trim())) last++;
        if (last - first > 1) {
          for (let i = first, j = last - 1; i < j; i++, j--) [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
        }
      }
      first = last;
    }
    return ordered;
  }

  async function readLayout() {
    if (!doc.layoutComplete) await doc.waitUntilLayoutComplete();
    if (closed || !Number.isSafeInteger(doc.pageCount) || doc.pageCount > 5000) return [];
    let total = 0;
    for (let p = 0; p < doc.pageCount; p++) {
      const page = p + 1, all = await doc.collectPageRuns(p);
      if (closed || !Array.isArray(all) || (total += all.length) > 400000) {
        physical.clear();
        groups.clear();
        return [];
      }
      const byKey = new Map();
      physical.set(page, byKey);
      for (let index = 0; index < all.length; index++) {
        const raw = all[index], key = keyFor(raw.source);
        if (!key || !raw.text || !Number.isSafeInteger(raw.sourceRunIndex)) continue;
        const run = { page, index, text: raw.text, y: raw.y, direction: raw.direction, sourceIndex: raw.sourceRunIndex };
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(run);
      }
      for (const [key, runs] of byKey) {
        if (!runs.some(r => r.text.trim())) { byKey.delete(key); continue; }
        if (!groups.has(key)) groups.set(key, { key, order: [], pages: [] });
        const group = groups.get(key);
        group.pages.push(page);
        const repeated = /^(header|footer):/.test(key);
        if (repeated) {
          // Deliberately project every repeated occurrence against the same
          // canonical header, not a concatenation of the physical copies.
          const sorted = logicalOrder(runs);
          let text = '';
          for (const r of sorted) { r.start = text.length; text += r.text; r.end = text.length; }
          byKey.set(key, { order: sorted, text });
        } else {
          for (const run of runs) group.order.push(run);
        }
      }
      if (p % 8 === 7) await new Promise(resolve => setTimeout(resolve, 0));
    }
    const positions = [];
    for (const [key, group] of groups) {
      positions.push({ key, page: group.pages[0] });
      if (!group.order.length) continue;
      group.order = logicalOrder(group.order);
      group.text = '';
      for (const run of group.order) {
        run.start = group.text.length;
        group.text += run.text;
        run.end = group.text.length;
      }
      for (const number of group.pages) {
        const local = physical.get(number);
        local.set(key, { order: local.get(key).sort((a, b) => a.start - b.start), text: group.text });
      }
    }
    return positions;
  }

  return install({
    root,
    async identity() {
      const sha256 = await digest;
      if (!sha256) return { sha256: '' };
      layout ??= readLayout();
      return { sha256, positions: await layout };
    },
    current: () => viewer.topVisiblePage + 1,
    visible() {
      const rect = root.getBoundingClientRect();
      const pages = [];
      for (const surface of root.querySelectorAll('[data-ooxml-selection-surface="docx"][data-page-index]')) {
        const number = Number(surface.dataset.pageIndex) + 1;
        const box = surface.getBoundingClientRect();
        if (box.height <= 0 || !box.width || box.bottom <= rect.top || box.top >= rect.bottom) continue;
        const stamp = [viewer.getScale(), box.width, box.height, surface.childElementCount].join('/');
        pages.push({ number, surface, parent: surface.parentElement, stamp });
      }
      return pages;
    },
    read({ number, surface }) {
      const local = physical.get(number);
      const result = [];
      if (!local) return result;
      // The renderer can split one source run into adjacent text boxes after
      // a zoom or print layout. Keep their DOM order inside the logical run.
      const nodes = new Map();
      for (const el of surface.querySelectorAll('[data-ooxml-selection-run="docx"]')) {
        const index = Number(el.dataset.runIndex);
        if (!nodes.has(index)) nodes.set(index, []);
        nodes.get(index).push(el);
      }
      for (const [key, { order, text }] of local) {
        const runs = [];
        for (const run of order) {
          let start = run.start;
          for (const box of nodes.get(run.index) ?? []) {
            const node = box.firstChild;
            if (box.childNodes.length !== 1 || node.nodeType !== Node.TEXT_NODE || !node.length ||
              start + node.length > run.end || !run.text.startsWith(node.data, start - run.start) ||
              keyFor({ story: box.dataset.sourceStory, storyInstance: box.dataset.sourceStoryInstance,
                path: JSON.parse(box.dataset.sourcePath || 'null') }) !== key) {
              start = -1;
              break;
            }
            const end = start + node.length;
            runs.push({ start, end, node });
            start = end;
          }
          // Never paint a partial, stale or duplicated source run.
          if (start !== run.end) {
            runs.length = 0;
            break;
          }
        }
        if (runs.length) result.push({ key, text, runs });
      }
      return result;
    },
    next: (key, page) => groups.get(key)?.pages.find(n => n > page),
    go(page) {
      if (page < 1 || page > doc.pageCount) throw new Error('Invalid Word page');
      return viewer.scrollToPage(page - 1);
    },
    dispose() {
      closed = true;
      groups.clear();
      physical.clear();
    }
  }, api, selectionSession);
}
