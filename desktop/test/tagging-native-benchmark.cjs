// Run with node desktop/test/tagging-native-benchmark.cjs <VSCodium-zip> <assets-dir> [staged-extensions]
// Windows. Use the current checked-out build with synthetic documents in a disposable
// VSCodium profile. Measure a real native tag click through the updated Explorer row.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const p = require('node:path');
const {run,until,findFrame,digest} = require('./slide-citation-click.cjs');
const {suite} = require('./tagging-click.cjs');
const {fixture} = require('../../test/taggingScale.benchmark.cjs');
const {readTags} = require('../../out/src/tagging/store.js');
const {initializeTestProject} = require('../../out/test/projectFixture.js');
const count = 24, tag = 'תגית 499';

async function chord(page,key,alt=false) {
  await page.keyboard.down('Control');
  if (alt) await page.keyboard.down('Alt');
  try { await page.keyboard.press(key); }
  finally {
    if (alt) await page.keyboard.up('Alt');
    await page.keyboard.up('Control');
  }
}

const bench = {
  async fixture(root) {
    await initializeTestProject(root,{conversation:'Hebrew',artifact:'Hebrew'});
    const {selections,tags} = await fixture(root);
    assert.equal(selections.length,count);
    const doc = p.join(root,selections[0].source);
    assert.equal(tags.at(-1).name,tag);
    const hash = digest(doc);
    return {root,doc,selections,hash,tagId:tags.at(-1).id,checked:{[selections[0].source]:{hash,count}}};
  },
  extension(base,repo,prepared) {
    const folder = suite.extension(base,repo,prepared);
    const file = p.join(base,'profile/User/keybindings.json');
    const keys = JSON.parse(fs.readFileSync(file,'utf8'));
    fs.writeFileSync(file,JSON.stringify([...keys,{key:'ctrl+f11',command:'test.nextSample'}]));
    return folder;
  },
  open(doc) {
    return [
      'const uri = api.Uri.file('+JSON.stringify(doc)+');',
      'await api.commands.executeCommand("vscode.openWith",uri,"default",{preview:false});',
      'let next = 0;',
      'context.subscriptions.push(api.commands.registerCommand("test.nextSample",async () => {',
      '  const editor = await api.window.showTextDocument(uri,{preview:false});',
      '  const line = editor.document.lineAt(next++);',
      '  editor.selection = new api.Selection(line.range.start,line.range.end);',
      '  editor.revealRange(line.range);',
      '  log({selected:next});',
      '}));',
    ];
  },
  async verify(page,test,report) {
    const started = Date.now();
    await chord(page,'F8');
    const panel = await until('all ten thousand passages',() => findFrame(page,async f => {
      if (await f.evaluate(() => document.querySelector('[data-key="tab:passages"]')?.textContent.includes('10000') &&
        !!document.querySelector('article.passage button.read'))) return f;
    }),24000);
    const opened = Date.now() - started;
    const input = '.quick-input-widget .quick-input-box input';
    await page.evaluate(() => {
      document.addEventListener('mousedown', e => {
        if (e.target.closest('.quick-input-widget .monaco-list-row')) window.pickedAt = Date.now();
      },true);
    });
    await panel.evaluate(name => {
      window.samples = [];
      const check = () => {
        const label = [...document.querySelectorAll('article.passage .label')].find(el => el.textContent.includes(name));
        if (!label || label.closest('article').querySelector('[data-row]').dataset.row !== window.expected) return;
        const id = window.expected;
        if (window.recorded === id) return;
        window.recorded = id;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const saved = [...document.querySelectorAll('article.passage .label')].find(el => el.textContent.includes(name));
          if (!saved || saved.closest('article').querySelector('[data-row]').dataset.row !== id) return;
          const r = saved.getBoundingClientRect();
          window.samples.push({id,at:Date.now(),height:r.height,top:r.top,bottom:r.bottom,screen:innerHeight,
            consistent:document.querySelector('[data-key="tab:passages"]').textContent.includes('10000')});
        }));
      };
      new MutationObserver(check).observe(document.getElementById('panel'),{childList:true,subtree:true});
    },tag);
    const samples = [], ids = [];
    for (let i=0; i<count; i++) {
      const id = await panel.evaluate(index => {
        const row = n => document.querySelectorAll('article.passage')[n];
        const expand = n => row(n).querySelector('button[data-key^="expand:"]');
        if (index && expand(index-1).getAttribute('aria-expanded') === 'true') expand(index-1).click();
        expand(index).click();
        const labels = row(index).querySelector('.labels');
        if (!labels || labels.children.length !== 1) throw Error('Missing initial tag '+index);
        labels.scrollIntoView({block:'center',behavior:'instant'});
        window.expected = row(index).querySelector('[data-row]').dataset.row;
        return window.expected;
      },i);
      ids.push(id);
      await chord(page,'F11');
      await until('selection '+i,() => fs.readFileSync(p.join(report,'tabs.jsonl'),'utf8').includes(JSON.stringify({selected:i+1})));
      await until('focused selection',() => page.evaluate(() => !!document.querySelector('.monaco-editor.focused .selected-text')));
      const before = Date.now();
      await chord(page,'k');
      await chord(page,'t',true);
      await page.waitForSelector(input,{visible:true,timeout:8000});
      const picker = Date.now() - before;
      await page.keyboard.sendCharacter(tag);
      // The native list replaces DOM rows while applying the typed filter.
      // Wait for the single hit to settle and click its actual on-screen position.
      const option = await until('existing tag',() => page.evaluate(async name => {
        const hit = () => {
          const matches = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].filter(node =>
            node.getClientRects().length && node.textContent.includes(name) && !/צור|Create/.test(node.textContent));
          if (matches.length !== 1) return;
          const {left,top,width,height} = matches[0].getBoundingClientRect();
          const x = left + width/2, y = top + height/2;
          if (matches[0].contains(document.elementFromPoint(x,y))) return {x,y};
        };
        const first = hit();
        if (!first) return;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const next = hit();
        if (first.x === next?.x && first.y === next.y) return next;
      },tag),5000);
      const prior = Date.now();
      await page.mouse.click(option.x,option.y);
      const clicked = await page.evaluate(() => window.pickedAt);
      assert.ok(clicked >= prior);
      const saved = await until('painted assignment '+i,() => panel.evaluate(n => window.samples[n],i),8000);
      assert.equal(saved.id,id);
      assert.ok(saved.height > 0 && saved.consistent && saved.at >= clicked);
      const visible = saved.top < saved.screen && saved.bottom > 0;
      const elapsed = saved.at - clicked;
      samples.push({picker,elapsed,visible});
      fs.appendFileSync(p.join(report,'response.jsonl'),JSON.stringify(samples.at(-1))+'\n');
      if (!i || i === count - 1) await page.screenshot({path:p.join(report,'tagged-'+i+'.png')});
      if (!(samples.length % 6)) console.log('Measured native picks',samples.length,samples.at(-1));
    }
    const db = readTags(test.root);
    assert.equal(db.passages.size,10000);
    assert.equal(db.documents.size,100);
    assert.equal(db.tags.size,500);
    assert.equal([...db.passages.values()].filter(x => x.links.length === 2).length,count);
    for (const [i,id] of ids.entries()) {
      const row = db.passages.get(id), {source,start,end} = test.selections[i];
      assert.equal(db.documents.get(row.documentId).path,source);
      assert.deepEqual([row.anchor.start,row.anchor.end],[start,end]);
      assert.equal(row.links.filter(x => x.tagId===test.tagId).length,1);
    }
    assert.equal(digest(test.doc),test.hash);
    const times = samples.map(s => s.elapsed).sort((a,b)=>a-b);
    const stats = {opened,n:times.length,median:(times[11]+times[12])/2,p95:times[Math.ceil(.95*count)-1],
      max:times.at(-1),visible:samples.filter(s => s.visible).length};
    fs.writeFileSync(p.join(report,'response.json'),JSON.stringify({stats,samples},null,2));
    console.log('Verified native picks and Explorer results (ms)',JSON.stringify(stats));
    assert.equal(stats.visible,count,'Every saved tag should remain in the visible part of the panel');
    // Keep a real native picker open across a fixture identity replacement.
    // Leave the original SQLite file intact: the temporary owner must never
    // be given the previous owner's tags, even though the path did not move.
    const marker = p.join(test.root,'.editorlm','project-identity.json');
    const original = fs.readFileSync(marker,'utf8');
    const dbPath = p.join(test.root,'.editorlm','tagging.sqlite');
    const initialDigest = digest(dbPath);
    await chord(page,'F11');
    await until('uncommitted selection',() => fs.readFileSync(p.join(report,'tabs.jsonl'),'utf8').includes(JSON.stringify({selected:count+1})));
    await chord(page,'k');
    await chord(page,'t',true);
    await page.waitForSelector(input,{visible:true,timeout:8000});
    await page.keyboard.sendCharacter(tag);
    await page.waitForFunction(name => [...document.querySelectorAll('.quick-input-widget .monaco-list-row')]
      .some(row => row.getClientRects().length && row.textContent.includes(name)),{timeout:7000},tag);
    const screen = async () => {
      const rows = [];
      for (const f of page.frames()) {
        if (f === page.mainFrame() || f.parentFrame() === page.mainFrame()) continue;
        const state = await f.evaluate(() => {
          const main = document.getElementById('panel');
          if (!main) return;
          return {ready:main.getAttribute('aria-busy') === 'false', rows:main.querySelectorAll('article.passage').length,
            count:main.querySelector('[data-key="tab:passages"]')?.textContent || '',labels:main.querySelectorAll('.option').length,
            text:main.textContent.includes('שורת מחקר') || main.textContent.includes('תגית 499')};
        }).catch(() => undefined);
        if (state) rows.push(state);
      }
      return rows;
    };
    assert.ok((await screen()).some(s => s.rows && s.text && s.count.includes('10000')));
    try {
      fs.writeFileSync(marker,JSON.stringify({...JSON.parse(original),id:require('node:crypto').randomUUID()})+'\n');
      await page.waitForSelector(input,{hidden:true,timeout:8000});
      await until('cleared previous Explorer contents',async () =>
        (await screen()).every(s => !s.rows && !s.labels && !s.text),7000);
      await page.screenshot({path:p.join(report,'changed-owner.png')});
      assert.equal(digest(dbPath),initialDigest);
      const exposed = (await screen()).some(s => s.rows || s.labels || s.text);
      assert.equal(exposed,false);
    } finally {
      fs.writeFileSync(marker,original);
    }
    await chord(page,'F8');
    await until('authorized restored project',async () =>
      (await screen()).some(s => s.ready && s.rows && s.count.includes('10000')),12500);
    assert.equal(digest(dbPath),initialDigest);
    assert.equal(digest(test.doc),test.hash);
    assert.equal(readTags(test.root).token,db.token);
    await page.screenshot({path:p.join(report,'restored-owner.png')});
    console.log('PASS identity replacement closed the picker and cleared Explorer. Restoring the owner brought back the verified rows.');
  },
};

assert.doesNotMatch(fs.realpathSync.native(os.tmpdir()),/dropbox/i);
require('../../scripts/test-report.cjs').superviseEntry('tagging-native-benchmark');
const [archive,assets,preparedViewers] = process.argv.slice(2);
const puppeteer = require(require.resolve('puppeteer-core',{paths:[p.resolve(__dirname,'../../vendor/rtf-markdown-editor')]}));
run({archive:p.resolve(archive),assets:p.resolve(assets),puppeteer,
  preparedViewers:preparedViewers && p.resolve(preparedViewers),suite:bench})
  .catch(e => { console.error(e);process.exitCode=1; });
