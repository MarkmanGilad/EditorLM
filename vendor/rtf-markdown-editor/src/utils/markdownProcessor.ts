import MarkdownIt from 'markdown-it';
import { MermaidBlock } from '../types';
import { RTLService } from '../services/RTLService';
import { isSupportedLink } from './linkPolicy';
import { tableDirection, writingDirection } from './documentDirection';

const md = new MarkdownIt({
  html: true,
  breaks: true,
  linkify: true,
});
md.validateLink = isSupportedLink;

// Use visible labels, not link destinations, to choose each block's direction.
// The rendering attribute never changes the Markdown cell order.
for (const rule of ['table_open','heading_open','paragraph_open','td_open','th_open']) {
  md.renderer.rules[rule] = (tokens, index, options, _env, renderer) => {
    const text = (i: number) => (tokens[i]?.children || []).filter(part =>
      part.type === 'text' || part.type === 'code_inline').map(part => part.content).join(' ');
    if (rule === 'table_open') {
      let head = '', body = '', inHeader = true;
      for (let i = index + 1; i < tokens.length && tokens[i].type !== 'table_close'; i++) {
        if (tokens[i].type === 'thead_close') inHeader = false;
        if (tokens[i].type === 'inline') {
          if (inHeader) head += text(i); else body += text(i);
        }
      }
      tokens[index].attrSet('dir', tableDirection(head, body));
    } else {
      const dir = writingDirection(text(index + 1));
      if (dir) tokens[index].attrSet('dir', dir);
    }
    return renderer.renderToken(tokens, index, options);
  };
}

// Earlier imports wrote raw attachment names containing spaces. Only repair
// that specific inline form. Code fences, links and ordinary prose stay intact.
md.inline.ruler.before('image', 'editorlm_attachment', (state, silent) => {
  if (state.src[state.pos] !== '!') return false;
  const match = /^!\[([^\]\n]*)\]\((\.attachments\/[^<>"\n]*?\.(?:png|jpe?g|gif|svg|webp|avif|bmp|tiff?))\)/i
    .exec(state.src.slice(state.pos, state.posMax));
  if (!match || !match[2].includes(' ')) return false;
  const url = state.md.normalizeLink(match[2]);
  if (!state.md.validateLink(url)) return false;
  if (!silent) {
    const token = state.push('image', 'img', 0);
    token.attrs = [['src', url], ['alt', '']];
    token.content = match[1];
    token.children = [];
    state.md.inline.parse(match[1], state.md, state.env, token.children);
  }
  state.pos += match[0].length;
  return true;
});

// Configure markdown-it to not escape HTML
function preserveComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, comment =>
    `<span data-editorlm-comment="${encodeURIComponent(comment)}" style="display:none"></span>`);
}
md.renderer.rules.html_block = (tokens, idx) => preserveComments(tokens[idx].content);
md.renderer.rules.html_inline = (tokens, idx) => preserveComments(tokens[idx].content);

// Add a custom rule for math expressions to preserve them with special markup
// This allows them to be styled and potentially rendered by KaTeX later
md.inline.ruler.before('text', 'math', (state, silent) => {
  let pos = state.pos;
  const maximum = state.posMax;

  // Check for display math $$...$$
  if (pos + 1 < maximum && state.src[pos] === '$' && state.src[pos + 1] === '$') {
    let searchPos = pos + 2;
    while (searchPos < maximum) {
      if (state.src[searchPos] === '$' && state.src[searchPos + 1] === '$' && 
          (searchPos === pos + 2 || state.src[searchPos - 1] !== '\\')) {
        // Found closing $$
        const content = state.src.slice(pos + 2, searchPos);
        if (content && !silent) {
          const token = state.push('math_block', 'div', 0);
          token.content = content;
          token.markup = '$$';
          token.meta = { display: true };
        }
        state.pos = searchPos + 2;
        return true;
      }
      searchPos++;
    }
  }

  // Check for inline math $...$
  if (state.src[pos] === '$' && (pos === 0 || state.src[pos - 1] !== '\\')) {
    let searchPos = pos + 1;
    while (searchPos < maximum) {
      if (state.src[searchPos] === '$' && state.src[searchPos - 1] !== '\\') {
        // Found closing $
        const content = state.src.slice(pos + 1, searchPos);
        if (content && !silent) {
          const token = state.push('math_inline', 'span', 0);
          token.content = content;
          token.markup = '$';
          token.meta = { display: false };
        }
        state.pos = searchPos + 1;
        return true;
      }
      searchPos++;
    }
  }

  return false;
});

// Custom renderers for math
md.renderer.rules.math_block = (tokens, idx) => {
  const token = tokens[idx];
  const content = token.content;
  return `<div class="math-display">$$${content}$$</div>\n`;
};

md.renderer.rules.math_inline = (tokens, idx) => {
  const token = tokens[idx];
  const content = token.content;
  return `<span class="math-inline">$${content}$</span>`;
};

// Mermaid fence patterns - Support both standard backtick and Azure DevOps colon syntax
const MERMAID_BACKTICK_FENCE_PATTERN = /^```\s*mermaid\s*$/i;
const MERMAID_BACKTICK_CLOSE_PATTERN = /^```\s*$/;
const MERMAID_COLON_FENCE_PATTERN = /^:::+\s*mermaid\s*$/i;
const MERMAID_COLON_CLOSE_PATTERN = /^:::+\s*$/;

/**
 * Detects Hebrew/Arabic RTL characters in text
 * @deprecated Use RTLService.detectRTLCharacters() instead
 */
export function detectRTLCharacters(text: string): boolean {
  return RTLService.detectRTLCharacters(text);
}

/**
 * Extract Mermaid blocks from markdown
 * Replaces them with placeholders and stores mapping
 */
export function extractMermaidBlocks(markdown: string): {
  markdown: string;
  mermaidBlocks: MermaidBlock[];
  mermaidSources: Record<string, string>;
} {
  const lines = markdown.split('\n');
  const mermaidBlocks: MermaidBlock[] = [];
  const mermaidSources: Record<string, string> = {};
  const result: string[] = [];

  let i = 0;
  let mermaidCounter = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmedLine = line.trim();

    // Check for backtick fence
    if (MERMAID_BACKTICK_FENCE_PATTERN.test(trimmedLine)) {
      const startLine = i;
      const mermaidId = `MERMAID_${mermaidCounter++}`;
      const mermaidContent: string[] = [];

      i++;
      // Collect content until closing fence
      while (i < lines.length && !MERMAID_BACKTICK_CLOSE_PATTERN.test(lines[i].trim())) {
        mermaidContent.push(lines[i]);
        i++;
      }

      // Consume closing fence
      if (i < lines.length && MERMAID_BACKTICK_CLOSE_PATTERN.test(lines[i].trim())) {
        i++;
      }

      const source = mermaidContent.join('\n').trim();
      if (source) {
        mermaidBlocks.push({ id: mermaidId, source, startLine, endLine: i - 1, fenceType: 'backtick' });
        mermaidSources[mermaidId] = source;
        result.push(`<div data-mdwe="mermaid" data-id="${mermaidId}" data-fence-type="backtick"></div>`);
      }
    }
    // Check for colon fence (Azure DevOps syntax)
    else if (MERMAID_COLON_FENCE_PATTERN.test(trimmedLine)) {
      const startLine = i;
      const mermaidId = `MERMAID_${mermaidCounter++}`;
      const mermaidContent: string[] = [];

      i++;
      // Collect content until closing fence
      while (i < lines.length && !MERMAID_COLON_CLOSE_PATTERN.test(lines[i].trim())) {
        mermaidContent.push(lines[i]);
        i++;
      }

      // Consume closing fence
      if (i < lines.length && MERMAID_COLON_CLOSE_PATTERN.test(lines[i].trim())) {
        i++;
      }

      const source = mermaidContent.join('\n').trim();
      if (source) {
        mermaidBlocks.push({ id: mermaidId, source, startLine, endLine: i - 1, fenceType: 'colon' });
        mermaidSources[mermaidId] = source;
        result.push(`<div data-mdwe="mermaid" data-id="${mermaidId}" data-fence-type="colon"></div>`);
      }
    } else {
      result.push(line);
      i++;
    }
  }

  return {
    markdown: result.join('\n'),
    mermaidBlocks,
    mermaidSources,
  };
}

/**
 * Convert Markdown to HTML
 */
export function markdownToHtml(markdown: string): {
  html: string;
  mermaidSources: Record<string, string>;
} {
  const { markdown: cleanMarkdown, mermaidSources } = extractMermaidBlocks(markdown);
  const html = md.render(cleanMarkdown);
  return { html, mermaidSources };
}

/**
 * Re-inject Mermaid blocks back into markdown
 */
export function rejectMermaidBlocks(markdown: string, mermaidSources: Record<string, string>): string {
  let result = markdown;

  for (const [mermaidId, source] of Object.entries(mermaidSources)) {
    const placeholder = `<p><div data-mdwe="mermaid" data-id="${mermaidId}"></div></p>`;
    const mermaidBlock = `\`\`\`mermaid\n${source}\n\`\`\``;

    result = result.replace(placeholder, mermaidBlock);
  }

  return result;
}
