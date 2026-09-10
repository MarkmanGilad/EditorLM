/** Workers cannot rely on the webview's local-resource request handling. */
export async function loadParserAsset(fileType: 'docx' | 'xlsx' | 'pptx'): Promise<string> {
  const url = new URL(`${fileType}_parser_bg.wasm`, import.meta.url);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Office viewer component could not load (HTTP ${response.status}). Reopen the viewer or reinstall EditorLM.`);
  }
  const blob = new Blob([await response.arrayBuffer()], { type: 'application/wasm' });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Office viewer component could not be read.'));
    reader.readAsDataURL(blob);
  });
}
