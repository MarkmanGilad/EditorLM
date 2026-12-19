/** Shared by the webview and extension host. Never execute arbitrary command URIs. */
export function isSupportedLink(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u0020\u007f]/.test(value.trim().replace(/ /g, ''))) return false;
  const url = value.trim();
  if (/^[a-z]:[\\/]/i.test(url)) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();
  if (!scheme) return true; // Relative files and fragments are not websites.
  if (['http', 'https', 'mailto', 'tel', 'ftp', 'ftps', 'file'].includes(scheme)) return true;
  if (scheme === 'editorlm' || scheme === 'vscode' || scheme === 'vscode-insiders') {
    try {
      const target = new URL(url);
      return target.hostname === 'editorlm.editorlm' && ['/open-pdf', '/open-media', '/open-slide'].includes(target.pathname);
    } catch { return false; }
  }
  return false;
}
