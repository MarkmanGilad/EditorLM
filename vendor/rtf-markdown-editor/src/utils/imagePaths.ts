// Local images use three different representations. Decode Markdown URLs once for
// disk access, keep file names exact on disk and escape only when writing Markdown.
import * as fs from 'fs';
import * as path from 'path';

export function markdownImageName(name: string): string {
  return name.replace(/\\/g, '/').replace(/[%\s()<>"'#?&]/gu, c =>
    c === '(' ? '%28' : c === ')' ? '%29' : c === "'" ? '%27' : encodeURIComponent(c));
}

export function localImageName(value: string, directory?: string): string | undefined {
  const src = value.replace(/&amp;/gi, '&');
  if (!src || /^(?:[\\/]{2}|[a-z][a-z\d+.-]*:)/i.test(src) && !/^[A-Za-z]:[\\/]/.test(src)) return;
  // Only decode path segments. Escapes must never introduce a drive, parent or share.
  let name = src.split(/([\\/])/).map(segment => {
    try {
      const decoded = decodeURIComponent(segment);
      return decoded === '..' || decoded === '.' || /[\\/\0:]/.test(decoded) ? segment : decoded;
    } catch { return segment; }
  }).join('');
  if (directory && name !== src && !fs.existsSync(path.resolve(directory, name)) &&
      fs.existsSync(path.resolve(directory, src))) name = src;
  return name;
}
