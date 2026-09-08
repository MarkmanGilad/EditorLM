/** Physical CR/LF lines. A terminal newline ends a line; it adds no phantom line. */
export function textLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
