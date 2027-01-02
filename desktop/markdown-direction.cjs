'use strict';

// Match the rich editor's documentDirection.ts. Decide using the visible
// header, falling back to the body only when the labels have no letters.
// The native preview's dir=auto on row groups hides their text from the table.
function direction(current, token) {
  if (current === 'rtl') return current;
  for (const part of token.children || []) {
    if (part.type !== 'text' && part.type !== 'code_inline') continue;
    // A date in Arabic-Indic digits or a punctuation mark is not an RTL label.
    if (/(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}]/u.test(part.content)) return 'rtl';
    if (/\p{L}/u.test(part.content)) current = 'ltr';
  }
  return current;
}

module.exports = function directMarkdownTables(tokens) {
  let start = -1, heading, body, inHeader;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'table_open') {
      const dir = token.attrGet('dir');
      start = !dir || dir === 'auto' ? i : -1;
      heading = body = undefined;
      inHeader = true;
    } else if (start >= 0) {
      if (token.type === 'thead_close') inHeader = false;
      if (token.type === 'inline') {
        if (inHeader) heading = direction(heading, token);
        else if (!heading) body = direction(body, token);
      }
      if (token.type !== 'table_close') continue;
      const dir = heading || body || 'ltr';
      for (let j = start; j < i; j++) {
        const part = tokens[j];
        if (['table_open','thead_open','tbody_open','tr_open'].includes(part.type)) {
          part.attrSet('dir', dir);
        } else if (dir === 'rtl' && (part.type === 'th_open' || part.type === 'td_open')) {
          if (!part.attrGet('dir')) part.attrSet('dir','auto');
          if (!part.attrGet('style')) part.attrSet('style','text-align:right');
        }
      }
      if (dir === 'rtl' && !tokens[start].attrGet('style'))
        tokens[start].attrSet('style','margin-left:auto;margin-right:0');
      start = -1;
    }
  }
};
