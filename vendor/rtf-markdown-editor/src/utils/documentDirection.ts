// Column order is a property of the table, never of the prose around it.
// A Hebrew header keeps the first logical column on the right even when the
// first label is a number or an identifier. Only fall back to the body for
// headings without letters. URLs and formatting must not affect the choice.
export function writingDirection(text: string): 'rtl' | 'ltr' | undefined {
  if (/[\u0590-\u077f]/.test(text)) return 'rtl';
  if (/\p{L}/u.test(text)) return 'ltr';
  return undefined;
}

export function tableDirection(heading: string, body: string): 'rtl' | 'ltr' {
  return writingDirection(heading) || writingDirection(body) || 'ltr';
}

// The marked print stylesheet and the outer Hebrew wrapper belong to the
// file, not the editable TipTap body. Preserve them byte for byte on save.
export function splitHebrewPreview(markdown: string) {
  const plain = {prefix:'', body:markdown, suffix:''};
  if (!markdown.includes('<!-- editorlm-hebrew-html-start -->')) return plain;
  const prefix = /^\s*<!-- editorlm-hebrew-html-start -->\s*<style\b[^>]*>[\s\S]*?<\/style>\s*<!-- editorlm-hebrew-html-end -->\s*<div\b(?=[^>]*\bdir=["']rtl["'])[^>]*>\s*/i.exec(markdown)?.[0];
  const suffix = /(?:\r?\n)*<\/div>\s*$/i.exec(markdown)?.[0];
  if (!prefix || !suffix || prefix.length + suffix.length > markdown.length) return plain;
  return {prefix, body:markdown.slice(prefix.length, -suffix.length), suffix};
}
