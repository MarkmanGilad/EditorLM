import { describe, it, expect, vi } from 'vitest';
import { createDocumentLinkHandler } from './documentLinks';

describe('document link bridge', () => {
  it('forwards local and EditorLM targets unchanged', async () => {
    const send = vi.fn();
    const handler = createDocumentLinkHandler(send, async () => undefined, vi.fn(), vi.fn());
    for (const url of ['file:///C:/evidence/a.pdf#page=9', 'vscode://editorlm.editorlm/open-pdf?path=sources%2Fa.pdf&page=9']) {
      await handler.click({ kind: 'external', url });
      expect(send).toHaveBeenLastCalledWith(url);
    }
  });
  it('keeps internal bookmark navigation and ignores unknown bookmarks', async () => {
    const scroll = vi.fn();
    const handler = createDocumentLinkHandler(vi.fn(), async ref => ref === 'known' ? 4 : undefined, scroll, vi.fn());
    await handler.click({ kind: 'internal', ref: 'known' });
    expect(scroll).toHaveBeenCalledWith(4);
    await handler.click({ kind: 'internal', ref: 'missing' });
    expect(scroll).toHaveBeenCalledTimes(1);
  });
  it('does not navigate after disposal or after a newer click', async () => {
    let resolve!: (page: number) => void;
    const scroll = vi.fn();
    const handler = createDocumentLinkHandler(vi.fn(), () => new Promise(r => { resolve = r; }), scroll, vi.fn());
    const first = handler.click({ kind: 'internal', ref: 'a' });
    await handler.click({ kind: 'external', url: 'https://example.org' });
    resolve(3); await first;
    expect(scroll).not.toHaveBeenCalled();
    const second = handler.click({ kind: 'internal', ref: 'a' });
    handler.dispose(); resolve(5); await second;
    expect(scroll).not.toHaveBeenCalled();
  });
  it('reports asynchronous failures', async () => {
    const error = vi.fn();
    const handler = createDocumentLinkHandler(vi.fn(), async () => { throw new Error('layout failed'); }, vi.fn(), error);
    await handler.click({ kind: 'internal', ref: 'a' });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: 'layout failed' }));
  });
});
