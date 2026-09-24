const assert = require('node:assert/strict');
const path = require('node:path');

// Runs in the real editor page supplied by test-rtf-editor.cjs.
module.exports = async function testDirection(page, output) {
  async function press(key) {
    await page.keyboard.press(key);
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  async function load(html) {
    await page.evaluate(html => window.postMessage({type: 'externalUpdate', html, mermaidSources: {}}, '*'), html);
    await page.waitForFunction(text => document.querySelector('.ProseMirror').textContent === text, {}, html.replace(/<[^>]*>/g, ''));
    // externalUpdate applies automatic direction after its 100 ms loading guard.
    await page.waitForFunction(() => document.querySelector('.ProseMirror p')?.hasAttribute('dir'));
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  async function position(offset) {
    await page.$eval('.ProseMirror p', (p, offset) => {
      p.closest('[contenteditable]').focus();
      const selection = window.getSelection();
      selection.collapse(p.firstChild, offset);
    }, offset);
    // Let ProseMirror consume the browser selectionchange before a key is sent.
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  async function selection() {
    return page.evaluate(() => {
      const s = window.getSelection();
      return {anchor: s.anchorOffset, focus: s.focusOffset, text: s.toString()};
    });
  }
  await load('<p>אבגדה וזחטי כלמנס</p>');
  await position(3);
  await press('ArrowRight');
  assert.equal((await selection()).focus, 2, 'Right moves visually right in Hebrew');
  await press('ArrowLeft');
  assert.equal((await selection()).focus, 3, 'Left moves visually left in Hebrew');
  await press('Home');
  assert.equal((await selection()).focus, 0, 'Home reaches the beginning');
  await page.screenshot({path: path.join(output, 'rtl-home.png')});
  await page.keyboard.type('חדש ');
  assert.ok((await page.$eval('.ProseMirror p', p => p.textContent)).startsWith('חדש אבגדה'));
  await press('End');
  assert.equal((await selection()).focus, 'חדש אבגדה וזחטי כלמנס'.length, 'End reaches the end');
  await page.screenshot({path: path.join(output, 'rtl-end.png')});

  await load('<ol><li><p>אבגדה וזחטי כלמנס</p></li></ol>');
  await position(3);
  await press('Home');
  assert.equal((await selection()).focus, 0, 'Home in a numbered Hebrew paragraph');
  await page.screenshot({path: path.join(output, 'rtl-list-home.png')});
  await page.keyboard.type('חדש ');
  assert.ok((await page.$eval('.ProseMirror li p', p => p.textContent)).startsWith('חדש אבגדה'));
  await press('End');
  assert.equal((await selection()).focus, 'חדש אבגדה וזחטי כלמנס'.length);
  await page.screenshot({path: path.join(output, 'rtl-list-end.png')});

  await load('<p>ABC אבגדה 123</p>');
  const mixed = await page.$eval('.ProseMirror p', p => {
    const r = document.createRange();
    const x = (start, end) => {r.setStart(p.firstChild, start); r.setEnd(p.firstChild, end); return r.getBoundingClientRect().x;};
    return {latin: x(0, 3), hebrew: x(4, 9), direction: p.dir};
  });
  assert.equal(mixed.direction, 'rtl');
  assert.ok(mixed.latin > mixed.hebrew, 'Detected RTL must control visual order even when the paragraph starts with Latin text');

  // Both surrounding document directions: English remains an LTR text block.
  for (const rtl of [true, false]) {
    await page.goto(new URL(`/editor.html?rtl=${rtl}`, page.url()).href);
    await page.waitForSelector('.ProseMirror p[dir]');
    await page.waitForFunction(dir => document.documentElement.dir === dir, {}, rtl ? 'rtl' : 'ltr');
    for (const list of [false, true]) {
      const text = 'English editing 123 and punctuation.';
      await load(list ? `<ol><li><p>${text}</p></li></ol>` : `<p>${text}</p>`);
      assert.equal(await page.$eval('.ProseMirror p', p => p.dir), 'ltr');
      await position(3);
      await press('ArrowRight');
      assert.equal((await selection()).focus, 4, 'English Right moves forward');
      await press('ArrowLeft');
      assert.equal((await selection()).focus, 3, 'English Left moves backward');
      await page.keyboard.down('Shift');
      await press('ArrowRight');
      await page.keyboard.up('Shift');
      assert.equal((await selection()).text, 'l', 'English Shift+Right selects the next letter');
      await press('Home');
      assert.equal((await selection()).focus, 0, 'English Home');
      await page.screenshot({path: path.join(output, `english-${rtl ? 'rtl' : 'ltr'}-${list ? 'list' : 'paragraph'}-home.png`)});
      await page.keyboard.type('New ');
      assert.equal(await page.$eval('.ProseMirror p', p => p.textContent), 'New ' + text);
      await press('End');
      assert.equal((await selection()).focus, text.length + 4, 'English End');
      await page.keyboard.type('!');
      assert.equal(await page.$eval('.ProseMirror p', p => p.textContent), 'New ' + text + '!');
      await press('Backspace');
      assert.equal(await page.$eval('.ProseMirror p', p => p.textContent), 'New ' + text);
      await page.screenshot({path: path.join(output, `english-${rtl ? 'rtl' : 'ltr'}-${list ? 'list' : 'paragraph'}.png`)});
    }
  }

  // A manual LTR override must also be honored in text containing Hebrew.
  await load('<p>אבגדה ABC 123</p>');
  await position(2);
  await page.click('#cursor-dir-btn'); // auto -> manual LTR
  assert.equal(await page.$eval('.ProseMirror p', p => p.dir), 'ltr');
  const manual = await page.$eval('.ProseMirror p', p => {
    const r = document.createRange();
    r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, 5);
    const hebrew = r.getBoundingClientRect().x;
    r.setStart(p.firstChild, 6); r.setEnd(p.firstChild, 9);
    return {hebrew, latin: r.getBoundingClientRect().x};
  });
  assert.ok(manual.hebrew < manual.latin, 'Manual LTR controls mixed text despite its first Hebrew character');
  await page.click('#cursor-dir-btn'); // manual LTR -> manual RTL
  assert.equal(await page.$eval('.ProseMirror p', p => p.dir), 'rtl');
  await page.click('#cursor-dir-btn'); // manual RTL -> auto
  assert.equal(await page.$eval('.ProseMirror p', p => p.getAttribute('data-dir-mode')), null);
  await page.screenshot({path: path.join(output, 'mixed-direction.png')});
  return {mixedDirection: true, manualDirection: true, arrows: true, homeEnd: true, insertAtStart: true, numberedHebrew: true, englishScenarios: 4};
};
