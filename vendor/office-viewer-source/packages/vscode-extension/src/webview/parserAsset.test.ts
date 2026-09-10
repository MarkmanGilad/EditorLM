import { afterEach, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { loadParserAsset } from './parserAsset';

afterEach(() => vi.unstubAllGlobals());

it.each(['docx', 'xlsx', 'pptx'] as const)('passes %s parser bytes without a worker resource request', async format => {
  const window = new JSDOM('').window;
  vi.stubGlobal('Blob', window.Blob);
  vi.stubGlobal('FileReader', window.FileReader);
  const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const fetch = vi.fn().mockResolvedValue(new Response(bytes));
  vi.stubGlobal('fetch', fetch);
  const result = await loadParserAsset(format);
  expect(String(fetch.mock.calls[0][0])).toContain(`${format}_parser_bg.wasm`);
  expect(result).toBe('data:application/wasm;base64,AGFzbQEAAAA=');
  expect(await WebAssembly.compile(Buffer.from(result.split(',')[1], 'base64'))).toBeInstanceOf(WebAssembly.Module);
  window.close();
});

it('reports a failed component load before invoking the parser', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })));
  await expect(loadParserAsset('docx')).rejects.toThrow('Office viewer component could not load (HTTP 404)');
});
