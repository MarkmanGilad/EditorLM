// Non-interactive source conversion. Parsing and Markdown rendering are shared
// with the viewer; no VS Code, browser, network or account service is involved.
const fs = require('node:fs');
const path = require('node:path');
const { parseMsg } = require('./msgParser');
const { renderMarkdown, encodeMarkdownUrl } = require('./emailMarkdown');
const { sanitizeFileName } = require('./fileName');

const MAX_BYTES = 128 * 1024 * 1024;
function convertMsg(input, output, originalName) {
  const stat = fs.lstatSync(input);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 8 || stat.size > MAX_BYTES) throw Error('Invalid MSG source size or type.');
  const email = parseMsg(fs.readFileSync(input), { ctime: stat.birthtimeMs, mtime: stat.mtimeMs }, { strict: true });
  if (email.attachments.length > 256) throw Error('MSG attachment limit exceeded.');
  fs.mkdirSync(output); // Publication supplies a new private staging directory.
  fs.mkdirSync(path.join(output, 'attachments'));
  const links = new Map();
  let total = 0;
  for (const [index, attachment] of email.attachments.entries()) {
    total += attachment.content.length;
    if (total > MAX_BYTES) throw Error('MSG extracted attachment size limit exceeded.');
    // Index prefixes prevent case/Unicode collisions and Windows device names.
    const safe = sanitizeFileName(attachment.name).normalize('NFC').replace(/[. ]+$/, '');
    const extension = path.extname(safe).slice(0, 16);
    const stem = safe.slice(0, safe.length - extension.length).slice(0, 70) || 'attachment';
    const name = String(index + 1).padStart(4, '0') + '-' + stem + extension;
    fs.writeFileSync(path.join(output, 'attachments', name), attachment.content, { flag: 'wx' });
    links.set(attachment, 'attachments/' + encodeMarkdownUrl(name));
  }
  const markdown = renderMarkdown(email, { path: originalName }, links);
  if (Buffer.byteLength(markdown) + total > MAX_BYTES) throw Error('MSG output size limit exceeded.');
  fs.writeFileSync(path.join(output, 'email.md'), markdown, { flag: 'wx' });
}

module.exports = { convertMsg };
if (require.main === module) {
  try {
    if (process.argv.length !== 5) throw Error('Expected source, output directory and original name.');
    convertMsg(process.argv[2], process.argv[3], process.argv[4]);
  } catch (error) {
    console.error('msg_conversion_invalid: ' + (error instanceof Error ? error.message : 'Conversion failed.'));
    process.exitCode = 1;
  }
}
