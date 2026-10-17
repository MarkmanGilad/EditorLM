const p=require('./vendor/rtf-markdown-editor/node_modules/puppeteer-core');
const launch=p.launch.bind(p);
p.launch=o=>launch({...o,executablePath:'C:/Users/Gilad/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe'});
