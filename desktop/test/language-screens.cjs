'use strict';
// Exercise the real renderers offline. Only the editor/preload bridges are fixtures.
// Run after compiling in an isolated working copy with Playwright available.
require('../../scripts/test-report.cjs').superviseEntry('language-screens');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync} = require('node:child_process');
const {chromium} = require('playwright');
const {withTestBrowser} = require('../../scripts/qa-browser.cjs');
const {locales, nativeNames, direction, projectNames} = require('../access/languages.js');
const {openingLanguage} = require('../access/entry-locale.cjs');
const {getWelcomeHtml} = require('../../out/src/ui/welcome.js');
const {getEditorLmPanelHtml, getPanelLoadErrorHtml} = require('../../out/src/ui/panel.js');
const {accountPageHtml} = require('../../out/src/ui/accountPage.js');
const {capabilitySetupHtml} = require('../../out/src/ui/capabilitySetup.js');
const {desktopHelpHtml} = require('../../out/src/ui/desktopHelp.js');
const {buildProjectSettingsMarkdown} = require('../../out/src/core/projectSettings.js');
const report = path.join(process.env.EDITORLM_TEST_REPORT, 'output', 'playwright');
const order = ['en','fr','es','ar','he'];
const hosts = ['codex','claude-code','github-copilot'];
const catalog = hosts.map(id=>({schemaVersion:1,keyId:'fixture',minimumClientVersion:'1.4.0',targets:[],dependencies:[],
  components:[],assets:[],id:'provider.'+id,category:'provider',version:'1.4.0',defaultLocale:'en',
  locales:{en:{title:id,description:'Assistant'}}}));
const mixed = 'تقرير ٢٠٢٧ — סעיף 3 (USD 1,234.50)';
const figures = {
  ar:['قراءات المحطّة','الموقع','القياس','التغيّر','المصدر','الساحل','الجبل'],
  en:['Station readings','Site','Reading','Change','Source','Coast','Mountain'],
  es:['Datos de las estaciones','Zona','Medición','Cambio','Fuente','Costa','Montaña'],
  fr:['Relevés des stations','Site','Mesure','Évolution','Source','Littoral','Montagne'],
  he:['מדידות בתחנות','אזור','מדידה','שינוי','מקור','חוף','הר'],
};
const lightBase = `:root{--vscode-foreground:#22252b;--vscode-editor-foreground:#22252b;--vscode-editor-background:#fff;
  --vscode-sideBar-background:#f8f8f8;--vscode-input-foreground:#19202d;--vscode-input-background:#f3f5f8;
  --vscode-dropdown-foreground:#202634;--vscode-dropdown-background:#fff;--vscode-dropdown-border:#aeb5c1;
  --vscode-font-family:"Segoe UI",Arial,sans-serif;--vscode-font-size:14px;--vscode-editor-font-family:Consolas,monospace;
  --vscode-button-background:#175fa6;--vscode-button-foreground:#fff;--vscode-button-hoverBackground:#125685;
  --vscode-button-secondaryBackground:#e9edf1;--vscode-button-secondaryForeground:#262d35;--vscode-focusBorder:#045fb7;
  --vscode-widget-border:#c4cbd3;--vscode-panel-border:#ccd1da;--vscode-descriptionForeground:#535e6e;
  --vscode-textLink-foreground:#135da6;--vscode-textBlockQuote-background:#f4f7fb;--vscode-errorForeground:#a42c1c}
  body{font-family:var(--vscode-font-family);font-size:14px}`;
const theme = lightBase + ':root{--vscode-list-inactiveSelectionBackground:#e4e6f1;--vscode-list-inactiveSelectionForeground:#242b3a}';
const darkBase = lightBase + `:root{--vscode-foreground:#ccc;--vscode-editor-foreground:#ddd;--vscode-editor-background:#1e1e1e;
  --vscode-sideBar-background:#252526;--vscode-descriptionForeground:#b6b6b6;--vscode-dropdown-background:#3c3c3c;
  --vscode-dropdown-foreground:#f0f0f0;--vscode-input-background:#343434;--vscode-input-foreground:#f0f0f0;
  --vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryForeground:#fff;--vscode-focusBorder:#82bfff;
  --vscode-widget-border:#606469;--vscode-panel-border:#454545;--vscode-dropdown-border:#666;--vscode-textLink-foreground:#75beff}`;
const darkTheme = darkBase + ':root{--vscode-list-inactiveSelectionBackground:#37373d;--vscode-list-inactiveSelectionForeground:#f3f3f3}';
const reportRows = [];
const contrastRows = [];
const failures = [];
const fileUrl = file => pathToFileURL(file).href;

function firstDocument(root, locale) {
  for (const folder of ['.editorlm','work','sources']) fs.mkdirSync(path.join(root, folder), {recursive:true});
  const settings = {conversation:projectNames.es,artifact:projectNames[locale],layoutVersion:2,ocrLanguages:['auto']};
  fs.writeFileSync(path.join(root,'.editorlm','PROJECT_SETTINGS.md'),buildProjectSettingsMarkdown(settings));
  const [name,site,reading,change,source,a,b] = figures[locale];
  const target = 'تقرير – relevés ٢٠٢٧.txt';
  fs.writeFileSync(path.join(root,'sources',target),'\uFEFF' + mixed + '\nA1  21.7 °C  −12.5%\nA2  18.3 °C  +3.1%');
  const file = path.join(root,'work',name);
  const markdown = [
    '# ' + name, '', mixed, '',
    '| ' + [site,reading,change].join(' | ') + ' |','| --- | --- | --- |',
    '| ' + a + ' (A1) | 21.7 °C | −12.5% |',
    '| ' + b + ' (A2) | 18.3 °C | +3.1% |','',
    '[' + source + '](../sources/' + encodeURIComponent(target) + ')','',
  ].join('\n');
  fs.writeFileSync(file + '.md',markdown);
  const tool = path.resolve(__dirname,'../../resources/project-shell/tools/finalize-document.py');
  const rendered = spawnSync(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python',
    ['-B',tool,'--project-root',root,'--source','work/'+name+'.md','--format','html','--output','work/'+name+'.html'],
    {encoding:'utf8',windowsHide:true});
  assert.equal(rendered.status,0,rendered.stderr);
  assert.equal(fs.readFileSync(file + '.md','utf8'),markdown);
  return file + '.html';
}

async function inspect(page, locale, screen, screenshot = true) {
  await page.evaluate(() => document.fonts.ready);
  const result = await page.evaluate(() => {
    const root = document.documentElement;
    const visible = [...document.querySelectorAll('button,select,summary,input')].filter(item =>
      item.getClientRects().length && getComputedStyle(item).visibility !== 'hidden');
    const clipped = visible.filter(item => item.getBoundingClientRect().left < -1 ||
      item.getBoundingClientRect().right > innerWidth + 1 ||
      item.tagName === 'BUTTON' && item.scrollWidth > item.clientWidth + 2);
    const selector = document.querySelector('#language,#interface-language,#help-language,select#interface');
    const picker = selector && {selected:selector.value, codes:[...selector.options].map(x=>x.value),
      labels:[...selector.options].map(x=>x.textContent), directions:[...selector.options].map(x=>x.dir)};
    return {lang:root.lang, dir:getComputedStyle(root).direction, width:innerWidth, picker,
      overflow:Math.max(0,root.scrollWidth - innerWidth), controls:visible.length,
      clipped:clipped.map(item => item.id || item.textContent.trim().slice(0,48)),
      hebrew:/[\u0590-\u05ff]/.test(document.body.innerText.replaceAll('עברית',''))};
  });
  const row = {locale, screen, ...result};
  if (screenshot) {
    row.image = locale + '-' + screen + '.png';
    await page.screenshot({path:path.join(report,row.image),fullPage:true,animations:'disabled'});
  }
  reportRows.push(row);
  if (['opening','welcome','home','help','settings'].includes(screen) || result.picker) {
    assert.deepEqual(result.picker,{selected:locale,codes:order,labels:order.map(code=>nativeNames[code]),
      directions:order.map(direction)},locale+' '+screen+' rendered language choices');
  }
  if (result.lang !== locale || result.dir !== direction(locale) || result.overflow ||
      result.clipped.length || (locale !== 'he' && screen !== 'document' && result.hebrew)) failures.push(row);
}

async function webview(page, root, name, html, tokens = theme) {
  const file = path.join(root,name + '.html');
  const themed = html.replace(/<style nonce="[^"]+">/, open => open + tokens);
  fs.writeFileSync(file,themed);
  await page.goto(fileUrl(file));
}

async function checkCardContrast(page, locale, mode) {
  const values = await page.evaluate(() => {
    const color = text => text.match(/[\d.]+/g).map(Number);
    const luminance = rgb => rgb.slice(0,3).reduce((total,c,i)=>{
      const s = c / 255;
      return total + [0.2126,0.7152,0.0722][i] * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
    },0);
    return [...document.querySelectorAll('.card strong,.card small')].filter(el=>el.getClientRects().length).map(el=>{
      const card = el.closest('.card');
      const foreground = color(getComputedStyle(el).color);
      const overlay = color(getComputedStyle(card).backgroundColor);
      const canvas = color(getComputedStyle(document.body).backgroundColor);
      const opacity = overlay[3] ?? 1;
      const background = overlay.slice(0,3).map((c,i)=>c * opacity + canvas[i] * (1-opacity));
      const a = luminance(foreground), b = luminance(background);
      return {field:el.localName, provider:card.querySelector('input').value, selected:!!card.querySelector('input:checked'),
        foreground,background,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    });
  });
  assert.ok(values.some(v=>v.selected && v.field==='strong' && v.provider==='provider.codex'));
  assert.ok(values.some(v=>v.selected && v.field==='small'));
  for (const field of values) {
    contrastRows.push({locale,mode,...field});
    if (field.ratio < 4.5) failures.push({locale,mode,...field});
  }
}

async function inspectSettings(page, project, locale, html) {
  for (const [screen,tokens,dark] of [
    ['settings-dark',darkTheme,true],['settings-light-fallback',lightBase,false],
    ['settings-dark-fallback',darkBase,true],['settings-standalone','',true],['settings',theme,false],
  ]) {
    await page.emulateMedia({colorScheme:dark?'dark':'light'});
    await webview(page,project,screen,html,tokens);
    await inspect(page,locale,screen);
    await checkCardContrast(page,locale,screen);
    await page.locator('#assistants .cards').screenshot({path:path.join(report,locale+'-'+screen+'-agents.png')});
    assert.deepEqual(await page.locator('#office-settings code').allTextContents(), ['work/','.docx, .xlsx, .pptx','viewer','office']);
    await page.locator('#office-settings-button').click();
    assert.deepEqual(await page.evaluate(()=>window.events.at(-1)),{action:'officeSettings',documentId:locale+'-1'});
    if (screen!=='settings') {
      await page.locator('input[value="provider.claude-code"]').check();
      await checkCardContrast(page,locale,screen+'-multiple');
    }
  }
}

async function verifyOpening(browser, root, access, system, chosen) {
  const profile = path.join(root,'opening-'+system);
  const account = fileUrl(path.join(access,'account.html'));
  const host = {getPath:()=>profile, getPreferredSystemLanguages:()=>[system], getLocale:()=>system};
  const context = await browser.newContext({offline:true,locale:system,viewport:{width:760,height:480}});
  try {
    await context.route('**/*', route => route.request().url().startsWith(fileUrl(access)+'/') ? route.continue() : route.abort());
    await context.addInitScript(() => {
      window.events=[];
      window.editorlmAccount={act:value=>window.events.push(value),status:callback=>{window.showAccount=callback;},locking(){}};
    });
    const page = await context.newPage();
    page.on('pageerror', error=>failures.push(error.message));
    for (const fresh of [true,false]) {
      const selection = openingLanguage(host,fs);
      assert.equal(selection.current,fresh?'en':chosen);
      await page.goto(account);
      assert.equal(await page.evaluate(()=>navigator.language),system);
      await page.evaluate(code=>window.showAccount(window.EditorLmAccountText.format(code,'welcome'),'initial',[],true,code),
        selection.current);
      await inspect(page,selection.current,(fresh?'default-':'reopen-')+system);
      if (!fresh) break;
      assert.ok(!fs.existsSync(profile),'a default must not save a selection');
      await page.locator('#language').focus();
      for (let i=0; i<order.indexOf(chosen); ++i) await page.keyboard.press('ArrowDown');
      const message = await page.evaluate(()=>window.events.at(-1));
      assert.equal(message,'locale:'+chosen);
      assert.equal(selection.choose(message.slice('locale:'.length)),true);
      await page.goto('about:blank');
    }
    console.log(system,'fresh opening English, restored explicit '+chosen+' after reload');
  } finally { await context.close(); }
}

async function run(browser) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'screens-'));
  const access = path.join(root,'access');
  fs.mkdirSync(access);
  for (const file of ['account.html','account.js','account.css','languages.js','account-text.js',
    'update.html','update.js','update.css','update-text.js'])
    fs.copyFileSync(path.resolve(__dirname,'../access',file),path.join(access,file));
  fs.copyFileSync(path.resolve(__dirname,'../../media/editorlm.png'),path.join(access,'account-mark.png'));
  const context = await browser.newContext({offline:true,locale:'en-US',colorScheme:'light',reducedMotion:'reduce'});
  await context.route('**/*', route => {
    if (route.request().url().startsWith(fileUrl(root) + '/')) return route.continue();
    failures.push('unexpected non-fixture resource');
    return route.abort();
  });
  await context.addInitScript(() => {
    window.events = [];
    const key = location.pathname;
    window.acquireVsCodeApi = () => ({getState:()=>JSON.parse(sessionStorage.getItem(key)||'null'),
      setState:value=>sessionStorage.setItem(key, JSON.stringify(value)),postMessage:msg=>window.events.push(msg)});
    window.editorlmAccount = {act:value=>window.events.push(value),status:callback=>{window.showAccount=callback;},locking(){}};
    window.editorlmUpdate = {status:callback=>{window.showUpdate=callback;},restart:()=>window.events.push('restart'),
      close:()=>window.events.push('cancel'),showFile:()=>window.events.push('reveal')};
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror', error => failures.push(path.basename(page.url())+': '+error.message));
  page.on('console', msg => { if (msg.type()==='error') failures.push(path.basename(page.url())+': '+msg.text()); });
  const originalSession = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  const originalCopilot = process.env.EDITORLM_DESKTOP_COPILOT_VERSION;
  process.env.EDITORLM_DESKTOP_SESSION_FILE = path.join(root,'fixture-only');
  process.env.EDITORLM_DESKTOP_COPILOT_VERSION = 'fixture';
  console.log('Local Chromium', browser.version(), 'isolated profile, offline, simulated preload and host');
  try {
    assert.deepEqual(locales,order);
    await verifyOpening(browser,root,access,'he-IL','ar');
    await verifyOpening(browser,root,access,'ar-EG','fr');
    for (const locale of locales) {
      const switchKey = direction(locale) === 'rtl' ? 'Home' : 'End';
      const next = switchKey === 'Home' ? 'en' : 'he';
      const project = path.join(root,locale);
      const document = firstDocument(project,locale);
      await page.setViewportSize({width:760,height:480});
      await page.goto(fileUrl(path.join(access,'account.html')));
      assert.equal(await page.locator('body').isVisible(),false);
      await page.evaluate(code => window.showAccount(window.EditorLmAccountText.format(code,'welcome'),
        'initial',[],true,code),locale);
      await inspect(page,locale,'opening');
      assert.deepEqual(await page.locator('#language option').evaluateAll(options=>options.map(x=>x.value)),locales);
      await page.locator('#agent-options input').nth(1).check();
      await page.locator('#language').focus();
      await page.keyboard.press(switchKey);
      assert.equal(await page.evaluate(() => window.events.at(-1)), 'locale:'+next);
      await page.evaluate(code => window.showAccount(window.EditorLmAccountText.format(code,'welcome'),
        'initial',undefined,true,code),next);
      assert.equal(await page.locator('#agent-options input:checked').count(),2);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'language');
      await page.evaluate(code => window.showAccount(window.EditorLmAccountText.format(code,'offline'),
        'unavailable',[],true,code),locale);
      await inspect(page,locale,'error');
      assert.deepEqual(await page.evaluate(()=>window.events.filter(x=>!x.startsWith('agents:')&&!x.startsWith('locale:'))),[]);
      await page.setViewportSize({width:520,height:350});
      await page.goto(fileUrl(path.join(access,'update.html')));
      await page.evaluate(locale=>window.showUpdate({locale,version:'1.2.3',phase:'downloading',windows:true,
        bytes:2293760,total:5242880}),locale);
      await inspect(page,locale,'update');
      assert.equal(await page.locator('#version').innerText(),'1.2.3');
      assert.equal(await page.locator('#progress').getAttribute('value'),'43');
      await page.locator('#close').click();
      assert.deepEqual(await page.evaluate(()=>window.events),['cancel']);
      await page.setViewportSize({width:880,height:540});
      await webview(page,project,'help',desktopHelpHtml(locale,hosts));
      await inspect(page,locale,'help');
      for (const host of hosts) {
        await page.locator('#choose-'+host).click();
        assert.equal(await page.locator('#instructions-'+host).isVisible(),true);
        assert.deepEqual(await page.evaluate(()=>window.events.at(-1)),{command:'focus-agent',host});
      }
      await page.locator('#topic-start [data-guide=topics]').click();
      await page.locator('[data-topic=sources]').click();
      await page.locator('button[data-page=scans]').click();
      assert.equal(await page.locator('article[data-page=scans]').isVisible(),true);
      await inspect(page,locale,'scans');
      await page.locator('#help-language').focus();
      await page.keyboard.press(switchKey);
      assert.deepEqual(await page.evaluate(()=>window.events.at(-1)),{command:'help-language',locale:next});
      await webview(page,project,'help',desktopHelpHtml(next,hosts));
      assert.equal(await page.locator('article[data-page=scans]').isVisible(),true);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'help-language');
      await webview(page,project,'welcome',getWelcomeHtml({initialized:false,workspaceOpen:false,
        usageConsentAccepted:false,accountState:'active',interfaceLocale:locale},18));
      await inspect(page,locale,'welcome');
      for (const id of ['local-tools-consent','editorlm-token-consent']) {
        assert.equal(await page.locator('#'+id).evaluate(x=>x.closest('[lang]').lang),'en');
        assert.equal(await page.locator('#'+id).evaluate(x=>getComputedStyle(x).direction),'ltr');
      }
      assert.equal(await page.locator('input:checked').count(),0);
      await page.locator('#local-tools-consent').check();
      await page.locator('#interface-language').focus();
      await page.keyboard.press(switchKey);
      assert.deepEqual(await page.evaluate(()=>window.events.at(-1)),{command:'interface-language',language:next,documentId:18});
      assert.equal(await page.locator('input:checked').count(),0);
      await webview(page,project,'welcome',getWelcomeHtml({initialized:false,workspaceOpen:false,
        usageConsentAccepted:false,accountState:'active',interfaceLocale:next},19));
      assert.equal(await page.locator('input:checked').count(),0);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'interface-language');
      await webview(page,project,'account',accountPageHtml(locale));
      await page.evaluate(()=>window.postMessage({type:'account-email',email:'demo@example.invalid'},'*'));
      await page.locator('#account-email').getByText('demo@example.invalid').waitFor();
      await inspect(page,locale,'account');
      const defaults = {maintenance:true,documentId:locale+'-1',ids:['provider.codex'],revision:'fixture',conversation:'Arabic',
        artifact:'French',ocrLanguages:['ara']};
      await inspectSettings(page,project,locale,capabilitySetupHtml(catalog,'',locale,defaults,'win32'));
      await page.locator('#conversation').selectOption('Spanish');
      await page.locator('input[value="provider.claude-code"]').check();
      await page.locator('#interface').focus();
      await page.keyboard.press(switchKey);
      const choice = await page.evaluate(()=>window.events.at(-1));
      assert.equal(choice.action,'locale');
      assert.equal(choice.documentId,locale+'-1');
      assert.equal(choice.locale,next);
      assert.equal(await page.locator('#conversation').inputValue(),'Spanish');
      assert.equal(await page.locator('#artifact').inputValue(),'French');
      assert.equal(await page.locator('#ocr-options').count(),0);
      await webview(page,project,'settings',capabilitySetupHtml(catalog,'',next,{...defaults,documentId:next+'-2'},'win32'));
      assert.equal(await page.locator('#interface').inputValue(),next);
      assert.equal(await page.locator('#conversation').inputValue(),'Spanish');
      assert.equal(await page.locator('#artifact').inputValue(),'French');
      assert.equal(await page.locator('input[value="provider.claude-code"]').isChecked(),true);
      assert.equal(await page.locator('input[value="provider.codex"]').isChecked(),true);
      await page.setViewportSize({width:360,height:660});
      await webview(page,project,'narrow-settings',capabilitySetupHtml(catalog,'',locale,defaults,'win32'));
      await inspect(page,locale,'settings-narrow');
      await page.evaluate(()=>window.postMessage({confirmationId:'preview',summary:'EditorLM\nProceed with the selected assistants.',englishApprovalFrom:9},'*'));
      await page.locator('#summary div[lang="en"][dir="ltr"]').waitFor();
      assert.equal(await page.locator('#summary div').textContent(),'Proceed with the selected assistants.');
      await page.locator('#cancel').click();
      assert.deepEqual(await page.evaluate(()=>window.events.at(-1)),{action:'confirmSetup',confirmationId:'preview',accepted:false,documentId:locale+'-1'});
      await webview(page,project,'narrow-help',desktopHelpHtml(locale,hosts));
      await inspect(page,locale,'help-narrow');
      await webview(page,project,'narrow-welcome',getWelcomeHtml({initialized:false,workspaceOpen:false,
        usageConsentAccepted:false,accountState:'active',interfaceLocale:locale},22));
      await inspect(page,locale,'welcome-narrow');
      await webview(page,project,'narrow-account',accountPageHtml(locale));
      await inspect(page,locale,'account-narrow');
      const home = {initialized:true, usageConsentAccepted:true,accountState:'active',interfaceLocale:locale,
        sourceFeedback:{total:8,textAvailable:7,embedded:6,processing:1,visualReview:2,failed:0,
          ocrPages:3,visualItems:1,unknownReviews:0,otherChecks:1}};
      await page.setViewportSize({width:324,height:760});
      await webview(page,project,'home',getEditorLmPanelHtml(home,20));
      await inspect(page,locale,'home');
      await page.locator('#interface-language').focus();
      await page.keyboard.press(switchKey);
      assert.deepEqual(await page.evaluate(()=>window.events.at(-1)),{command:'interface-language',language:next,documentId:20});
      await webview(page,project,'home',getEditorLmPanelHtml({...home,interfaceLocale:next},21));
      assert.equal(await page.evaluate(()=>document.activeElement.id),'interface-language');
      await webview(page,project,'recover',getPanelLoadErrorHtml(locale));
      await inspect(page,locale,'recovery');
      await page.setViewportSize({width:880,height:540});
      await page.goto(fileUrl(document));
      await inspect(page,locale,'document');
      assert.ok((await page.locator('body').innerText()).includes(mixed));
      const columns = await page.locator('thead th').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().x));
      assert.equal(columns.length,3);
      assert.equal(columns[0] > columns[2], direction(locale)==='rtl');
      const sourceLink = await page.getByRole('link').boundingBox();
      assert.equal(sourceLink.x > 440, direction(locale)==='rtl','The source link should start on the writing side.');
      assert.deepEqual(await page.locator('tbody tr:first-child td').allTextContents(),
        [figures[locale][5]+' (A1)','21.7 °C','−12.5%']);
      await page.getByRole('link').click();
      await page.waitForURL('**/*.txt');
      assert.ok((await page.locator('body').innerText()).includes(mixed));
      await page.goBack();
      assert.equal(page.url(),fileUrl(document));
      console.log(locale,'rendered, changed language by keyboard, retained choices, checked columns and followed the source and back');
    }
  } finally {
    if (originalCopilot === undefined) delete process.env.EDITORLM_DESKTOP_COPILOT_VERSION;
    else process.env.EDITORLM_DESKTOP_COPILOT_VERSION = originalCopilot;
    if (originalSession === undefined) delete process.env.EDITORLM_DESKTOP_SESSION_FILE;
    else process.env.EDITORLM_DESKTOP_SESSION_FILE = originalSession;
    await context.close();
    fs.writeFileSync(path.join(report,'contrast.json'),JSON.stringify(contrastRows,null,2));
    if (contrastRows.length) console.log('Card text checks',contrastRows.length,'minimum ratio',
      Math.min(...contrastRows.map(row=>row.ratio)).toFixed(2));
    fs.writeFileSync(path.join(report,'observations.json'),JSON.stringify({version:require('../../package.json').version,
      platform:process.platform,browser:browser.version(),fixture:true,reportRows,failures},null,2));
  }
  assert.deepEqual(failures,[]);
}

fs.mkdirSync(report,{recursive:true});
withTestBrowser(chromium,run).catch(error=>{console.error(error);process.exitCode=1;});
