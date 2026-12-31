import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';
import { enableWordReading } from './wordReading.js';

async function sample() {
  const dom = new JSDOM('<div id="text"></div>');
  vi.stubGlobal('Node', dom.window.Node);
  const surface = dom.window.document.getElementById('text')!;
  const doc = {
    layoutComplete: true,
    pageCount: 1,
    collectPageRuns: async () => [{
      source: { story: 'body', storyInstance: 'body', path: [1] }, sourceRunIndex: 0,
      text: 'חוזר חוזר', y: 1, direction: 'rtl',
    }],
  };
  const mapping = enableWordReading({}, doc, surface, 'fixture', {}, 1, (model: unknown) => model);
  await mapping.identity();
  for (const text of ['חוזר', ' ', 'חו', 'זר']) {
    const span = dom.window.document.createElement('span');
    Object.assign(span.dataset, {
      ooxmlSelectionRun: 'docx', runIndex: '0', sourceStory: 'body',
      sourceStoryInstance: 'body', sourcePath: '[1]',
    });
    span.textContent = text;
    surface.append(span);
  }
  return {
    surface,
    read: () => mapping.read({ number: 1, surface }),
    close: () => { mapping.dispose(); dom.window.close(); },
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps distinct logical offsets when one Word run is split between HTML boxes', async () => {
  const { read, close } = await sample();
  try {
    const [group] = read();
    expect(group.text).toBe('חוזר חוזר');
    expect(group.runs.map((r: { start: number; end: number; node: Text }) =>
      [r.start, r.end, r.node.data])).toEqual([[0, 4, 'חוזר'], [4, 5, ' '], [5, 7, 'חו'], [7, 9, 'זר']]);
  } finally { close(); }
});

it.each(['stale', 'duplicate', 'missing', 'wrong paragraph'])('rejects a %s Word fragment', async reason => {
  const { surface, read, close } = await sample();
  try {
    const last = surface.lastElementChild as HTMLElement;
    if (reason === 'stale') last.textContent = 'זז';
    if (reason === 'duplicate') surface.append(last.cloneNode(true));
    if (reason === 'missing') last.remove();
    if (reason === 'wrong paragraph') last.dataset.sourcePath = '[2]';
    expect(read()).toEqual([]);
  } finally { close(); }
});
