"use strict";
const path = require("path");
function renderMarkdown(email, sourceUri, attachmentLinks) {
    const frontMatter = [
        '---',
        yamlField('from', email.from),
        yamlField('to', email.to),
        yamlField('cc', email.cc),
        yamlField('bcc', email.bcc),
        yamlField('date', email.date),
        yamlField('subject', email.subject),
        yamlField('source', path.basename(sourceUri.path)),
        '---',
    ].filter(Boolean).join('\n');
    const body = htmlToMarkdown(email.html || email.text || '', email.attachments, attachmentLinks).trim();
    const attachments = email.attachments.map((attachment, index) => {
        const link = attachmentLinks.get(attachment);
        if (!link)
            return `- ${attachment.name || `attachment-${index + 1}`} — inline image not exported`;
        return `- [${escapeMarkdownText(attachment.name || `attachment-${index + 1}`)}](${link}) — ${attachment.contentType || 'unknown'}, ${attachment.size} bytes`;
    });
    return `${frontMatter}\n\n# ${escapeMarkdownText(email.subject || path.basename(sourceUri.path))}\n\n${body || '_No message body._'}\n\n## Attachments\n${attachments.length ? attachments.join('\n') : '_None_'}\n`;
}
function yamlField(name, value) {
    if (!value)
        return undefined;
    return `${name}: ${JSON.stringify(value)}`;
}
function htmlToMarkdown(html, attachments, attachmentLinks) {
    const byCid = new Map();
    const byName = new Map();
    attachments.forEach(attachment => {
        if (attachment.contentId)
            byCid.set(attachment.contentId, attachment);
        if (attachment.name)
            byName.set(attachment.name, attachment);
    });
    let result = html
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
        .replace(/<img\b([^>]*)>/gi, (_match, attributes) => markdownImage(attributes, byCid, byName, attachmentLinks))
        .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_match, href, label) => `[${escapeMarkdownText(stripHtml(label))}](${href})`)
        .replace(/<h([1-6])\b[^>]*>/gi, (_match, level) => `\n\n${'#'.repeat(Number(level))} `)
        .replace(/<\/(h[1-6]|p|div|section|article|blockquote|pre|tr)>/gi, '\n\n')
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<br\s*\/?\s*>/gi, '\n')
        .replace(/<[^>]+>/g, '');
    result = decodeEntities(result).replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n');
    return result;
}
function markdownImage(attributes, byCid, byName, attachmentLinks) {
    const src = attribute(attributes, 'src');
    const alt = attribute(attributes, 'alt') || 'image';
    if (!src)
        return '';
    const cid = src.replace(/^cid:/i, '').trim();
    const attachment = /^cid:/i.test(src) ? byCid.get(cid) : byName.get(src.replace(/^\.?\//, ''));
    const link = attachment && attachmentLinks.get(attachment);
    return link ? `![${escapeMarkdownText(alt)}](${link})` : `_[${escapeMarkdownText(alt)} omitted]_`;
}
function attribute(attributes, name) {
    const match = attributes.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
    return match ? match[1] : undefined;
}
function stripHtml(value) {
    return decodeEntities(value.replace(/<[^>]+>/g, '')).trim();
}
function decodeEntities(value) {
    return value
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'");
}
function escapeMarkdownText(value) {
    return value.replace(/[\\`*_{}\[\]<>]/g, '\\$&');
}
function encodeMarkdownUrl(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase()).replace(/%2F/gi, '/');
}

module.exports = { renderMarkdown, encodeMarkdownUrl };
