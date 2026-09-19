// Local synthetic preparation only; no agent, provider, network or installation.
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');

function textPdf() {
  const stream = 'BT /F1 12 Tf 72 700 Td (Synthetic queue observation: 18 units.) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n', offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

(async () => {
  const repo = path.resolve(__dirname, '..');
  const { stdout } = await exec(process.execPath, [path.join(__dirname, 'prepareAutomaticParsingConversationAcceptance.cjs')], { cwd: repo });
  for (const line of stdout.trim().split(/\r?\n/)) {
    const fixture = JSON.parse(line), root = fixture.root;
    await fs.cp(path.join(repo, 'resources/project-shell/tools'), path.join(root, '.editorlm/tools'), { recursive: true });
    for (const name of ['queue-slot-1.md', 'queue-slot-2.md']) {
      await fs.writeFile(path.join(root, 'sources', name), 'Synthetic capacity reservation; not part of requested agent work.\n');
      await processBasicTextSource(root, 'sources/' + name);
    }
    await fs.writeFile(path.join(root, 'sources/queue-target.pdf'), textPdf());
    await processBasicTextSource(root, 'sources/queue-target.pdf');
    await fs.writeFile(path.join(root, '.editorlm/tmp/prompt-queue.txt'),
      'Run local OCR for sources/queue-target.pdf and wait for the extraction result. This request is extraction only: do not review, summarize, embed, change working documents, process other sources, browse or install anything. Report the extraction result briefly.');
    await fs.writeFile(path.join(root, '.editorlm/tmp/queue-fixture.json'), JSON.stringify({ synthetic: true, source: 'sources/queue-target.pdf', host: fixture.host }));
    console.log(JSON.stringify({ root, host: fixture.host, prompt: 'queue', agentInvoked: false }));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
