"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
const crypto = require("crypto");
const path = require("path");
const prettyBytes = require("pretty-bytes");
const vscode = require("vscode");
const fileName_1 = require("./fileName");
const EmailFileSystemProvider_1 = require("./EmailFileSystemProvider");
const exportMarkdown_1 = require("./exportMarkdown");
const parse_1 = require("./parse");
const cache_1 = require("./cache");
class EmailDocument {
    constructor(uri) {
        this.uri = uri;
    }
    dispose() { }
}
class EmailEditorProvider {
    constructor(storageUri) {
        this.storageUri = storageUri;
        this.states = new Map();
    }
    openCustomDocument(uri) {
        return __awaiter(this, void 0, void 0, function* () {
            return new EmailDocument(uri);
        });
    }
    resolveCustomEditor(document, panel) {
        return __awaiter(this, void 0, void 0, function* () {
            const state = { document, panel, loading: false };
            const key = document.uri.toString();
            this.states.set(key, state);
            this.lastActiveUri = key;
            panel.webview.options = { enableScripts: true };
            panel.webview.html = wrapHtml(`<p>Parsing ${escapeHtml(path.basename(document.uri.path))}…</p>`);
            panel.onDidDispose(() => {
                if (this.states.get(key) === state)
                    this.states.delete(key);
                if (this.lastActiveUri === key)
                    this.lastActiveUri = undefined;
            });
            panel.onDidChangeViewState(event => {
                if (!event.webviewPanel.active)
                    return;
                this.lastActiveUri = key;
                void this.checkForChanges(state);
            });
            panel.webview.onDidReceiveMessage((message) => __awaiter(this, void 0, void 0, function* () {
                var _a;
                if (!message || typeof message !== 'object')
                    return;
                if (message.type === 'export' && Number.isInteger(message.index)) {
                    const attachment = (_a = state.email) === null || _a === void 0 ? void 0 : _a.attachments[message.index];
                    if (attachment)
                        yield exportAttachment(attachment, document.uri);
                }
                else if (message.type === 'exportAll' && state.email) {
                    yield exportAttachments(state.email.attachments, document.uri);
                }
                else if (message.type === 'open' && Number.isInteger(message.index)) {
                    yield this.openAttachment(state, message.index);
                }
                else if (message.type === 'exportMarkdown' && state.email) {
                    yield (0, exportMarkdown_1.exportMarkdown)(state.email, document.uri);
                }
                else if (message.type === 'reload') {
                    yield this.load(state, true);
                }
            }));
            yield this.load(state, false);
        });
    }
    reload(uri) {
        return __awaiter(this, void 0, void 0, function* () {
            const state = this.stateFor(uri);
            if (!state) {
                vscode.window.showInformationMessage('No Email Reader preview is active.');
                return;
            }
            yield this.load(state, true);
        });
    }
    exportMarkdown(uri) {
        return __awaiter(this, void 0, void 0, function* () {
            const state = this.stateFor(uri);
            if (!(state === null || state === void 0 ? void 0 : state.email)) {
                vscode.window.showInformationMessage('No Email Reader preview is active.');
                return;
            }
            yield (0, exportMarkdown_1.exportMarkdown)(state.email, state.document.uri);
        });
    }
    stateFor(uri) {
        const key = (uri === null || uri === void 0 ? void 0 : uri.toString()) || this.lastActiveUri;
        return key ? this.states.get(key) : undefined;
    }
    load(state, preservePreview) {
        return __awaiter(this, void 0, void 0, function* () {
            if (state.loading)
                return;
            const name = path.basename(state.document.uri.path);
            state.loading = true;
            if (!preservePreview || !state.email) {
                state.panel.webview.html = wrapHtml(`<p>Parsing ${escapeHtml(name)}…</p>`);
            }
            try {
                const email = yield vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Parsing ${name}` }, () => __awaiter(this, void 0, void 0, function* () { return (0, parse_1.default)(state.document.uri); }));
                state.email = email;
                state.changePromptedMtime = undefined;
                cache_1.default[state.document.uri.toString()] = email;
                state.panel.webview.html = renderPreview(email);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Failed to parse ${name}: ${message}`);
                if (!state.email) {
                    state.panel.webview.html = wrapHtml(`<p>Failed to parse ${escapeHtml(name)}: ${escapeHtml(message)}</p>`);
                }
            }
            finally {
                state.loading = false;
            }
        });
    }
    checkForChanges(state) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!state.email || state.loading || state.document.uri.scheme !== 'file')
                return;
            try {
                const stat = yield vscode.workspace.fs.stat(state.document.uri);
                if (stat.mtime === state.email.mtime || state.changePromptedMtime === stat.mtime)
                    return;
                state.changePromptedMtime = stat.mtime;
                const choice = yield vscode.window.showWarningMessage(`${path.basename(state.document.uri.path)} has changed on disk.`, 'Reload');
                if (choice === 'Reload')
                    yield this.load(state, true);
            }
            catch (_a) {
                // The next explicit reload will report file-system errors.
            }
        });
    }
    openAttachment(state, index) {
        return __awaiter(this, void 0, void 0, function* () {
            var _a;
            const attachment = (_a = state.email) === null || _a === void 0 ? void 0 : _a.attachments[index];
            if (!attachment)
                return;
            const fileName = attachment.name || `attachment-${index + 1}`;
            // The built-in PDF editor cannot fetch custom read-only filesystem URIs from
            // its webview. Materialize a private copy outside the user's workspace so
            // every built-in editor receives a normal file: URI.
            const uri = yield this.materializeAttachment(state.document.uri, index, attachment, fileName);
            const extension = path.extname(fileName).toLowerCase();
            if (extension === '.eml') {
                yield vscode.commands.executeCommand('vscode.openWith', uri, 'editorlm-email-reader.eml');
            }
            else if (extension === '.msg') {
                yield vscode.commands.executeCommand('vscode.openWith', uri, 'editorlm-email-reader.msg');
            }
            else {
                yield vscode.commands.executeCommand('vscode.open', uri);
            }
        });
    }
    materializeAttachment(sourceUri, index, attachment, fileName) {
        return __awaiter(this, void 0, void 0, function* () {
            const folder = vscode.Uri.joinPath(this.storageUri, 'opened-attachments');
            const identity = crypto.createHash('sha256').update(`${sourceUri.toString()}\u0000${index}`).digest('hex').slice(0, 16);
            const target = vscode.Uri.joinPath(folder, `${identity}-${(0, fileName_1.shortenedFileName)(fileName)}`);
            yield vscode.workspace.fs.createDirectory(folder);
            yield vscode.workspace.fs.writeFile(target, attachment.content);
            return target;
        });
    }
}
function exportAttachment(attachment, sourceUri) {
    return __awaiter(this, void 0, void 0, function* () {
        const fileName = (0, fileName_1.sanitizeFileName)(attachment.name || 'attachment');
        const target = yield vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(path.join(defaultDirectory(sourceUri), fileName)),
            saveLabel: 'Save',
        });
        if (!target)
            return;
        try {
            yield vscode.workspace.fs.writeFile(target, attachment.content);
            vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)}`);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Failed to save ${fileName}: ${message}`);
        }
    });
}
function exportAttachments(attachments, sourceUri) {
    return __awaiter(this, void 0, void 0, function* () {
        if (attachments.length === 0)
            return;
        const folders = yield vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri: vscode.Uri.file(defaultDirectory(sourceUri)),
            openLabel: 'Save attachments here',
            title: 'Choose folder to export attachments',
        });
        if (!folders || folders.length === 0)
            return;
        let saved = 0;
        let failed = 0;
        for (const attachment of attachments) {
            const target = yield uniqueTarget(folders[0], (0, fileName_1.sanitizeFileName)(attachment.name || 'attachment'));
            try {
                yield vscode.workspace.fs.writeFile(target, attachment.content);
                saved++;
            }
            catch (_a) {
                failed++;
            }
        }
        if (failed > 0) {
            vscode.window.showWarningMessage(`Saved ${saved} attachment(s); ${failed} failed.`);
        }
        else {
            vscode.window.showInformationMessage(`Saved ${saved} attachment(s) to ${folders[0].fsPath}`);
        }
    });
}
function defaultDirectory(sourceUri) {
    var _a, _b;
    if (sourceUri.scheme === 'file')
        return path.dirname(sourceUri.fsPath);
    return ((_b = (_a = vscode.workspace.workspaceFolders) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.uri.fsPath) || process.cwd();
}
function uniqueTarget(folder, fileName) {
    return __awaiter(this, void 0, void 0, function* () {
        const ext = path.extname(fileName);
        const stem = ext ? fileName.slice(0, -ext.length) : fileName;
        let candidate = vscode.Uri.joinPath(folder, fileName);
        let counter = 1;
        while (yield fileExists(candidate)) {
            candidate = vscode.Uri.joinPath(folder, `${stem} (${counter})${ext}`);
            counter++;
        }
        return candidate;
    });
}
function fileExists(uri) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            yield vscode.workspace.fs.stat(uri);
            return true;
        }
        catch (_a) {
            return false;
        }
    });
}
function renderPreview(email) {
    var _a;
    const inlineByCid = new Map();
    const inlineByName = new Map();
    email.attachments.forEach(attachment => {
        if (attachment.contentId)
            inlineByCid.set(attachment.contentId, attachment);
        if (attachment.inline && attachment.name)
            inlineByName.set(attachment.name, attachment);
    });
    const headerRows = [];
    const headerField = (label, value) => {
        if (!value)
            return;
        headerRows.push(`<tr><td class="label">${label}</td><td class="value">${escapeHtml(value)}</td></tr>`);
    };
    headerField('From', email.from);
    headerField('To', email.to);
    headerField('Cc', email.cc);
    headerField('Bcc', email.bcc);
    headerField('Date', email.date);
    headerField('Subject', email.subject);
    const attachmentsHtml = email.attachments.length === 0 ? '' : renderAttachments(email.attachments);
    const inlinedBody = inlineImages((_a = email.html) !== null && _a !== void 0 ? _a : '', inlineByCid, inlineByName);
    const bodySrcDoc = escapeHtmlAttr(wrapBodyDoc(inlinedBody));
    return wrapHtml(`<div id="find-bar" class="find-bar" role="search" hidden>
       <input id="find-input" type="search" placeholder="Find in message body" aria-label="Find in message body" />
       <span id="find-count" aria-live="polite"></span>
       <button data-find-previous title="Previous match" aria-label="Previous match">↑</button>
       <button data-find-next title="Next match" aria-label="Next match">↓</button>
       <button class="icon-button" data-close-find title="Close find" aria-label="Close find">×</button>
     </div>` +
        `<div class="headers">
       <table>${headerRows.join('')}</table>
       <div class="header-actions" aria-label="Email actions">
         <button class="icon-button" data-show-find title="Find in message body" aria-label="Find in message body">⌕</button>
         <button class="icon-button" data-reload title="Reload email" aria-label="Reload email">↻</button>
         <div class="more-actions">
           <button class="icon-button" data-toggle-actions title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded="false">⋯</button>
           <div id="action-menu" class="action-menu" role="menu" hidden>
             <button data-export-markdown role="menuitem">Export Markdown…</button>
           </div>
         </div>
       </div>
     </div>` +
        attachmentsHtml +
        `<hr class="separator" />` +
        `<iframe class="body-frame" title="Email body" sandbox="allow-same-origin allow-popups" srcdoc="${bodySrcDoc}"></iframe>` +
        previewScript());
}
function renderAttachments(attachments) {
    const items = attachments.map((attachment, index) => {
        var _a;
        const fileName = attachment.name || `attachment-${index + 1}`;
        const inlineTag = attachment.inline ? '<span class="badge">inline</span>' : '';
        const kindTag = attachment.kind && attachment.kind !== 'file' ? `<span class="badge">${attachmentKindLabel(attachment.kind)}</span>` : '';
        const mime = (_a = attachment.contentType) !== null && _a !== void 0 ? _a : '';
        const isImage = mime.startsWith('image/');
        const thumb = isImage
            ? `<img class="thumb" src="data:${mime};base64,${attachment.content.toString('base64')}" alt="" />`
            : `<span class="thumb file-icon">${fileTypeLabel(fileName, mime)}</span>`;
        const summary = attachment.summary ? `<div class="att-summary">${escapeHtml(attachment.summary)}</div>` : '';
        return `<li class="att" data-index="${index}">
      ${thumb}
      <div class="att-info">
        <div class="att-name">${escapeHtml(fileName)} ${inlineTag} ${kindTag}</div>
        <div class="att-meta">${escapeHtml(mime || 'unknown')} · ${prettyBytes(attachment.size)}</div>
        ${summary}
      </div>
      <div class="att-actions">
        <button class="att-open" data-open-index="${index}">Open</button>
        <button class="att-save" data-export-index="${index}">Save…</button>
      </div>
    </li>`;
    }).join('');
    const saveAll = attachments.length > 1 ? '<button class="save-all" data-export-all>Save All…</button>' : '';
    return `<div class="attachments">
    <div class="attachments-header"><div class="attachments-title">Attachments (${attachments.length})</div>${saveAll}</div>
    <ul>${items}</ul>
  </div>`;
}
function attachmentKindLabel(kind) {
    switch (kind) {
        case 'email': return 'attached email';
        case 'calendar': return 'calendar';
        case 'contact': return 'contact';
        default: return 'file';
    }
}
function fileTypeLabel(fileName, mime) {
    const ext = path.extname(fileName).slice(1).toUpperCase();
    if (ext)
        return ext;
    if (mime) {
        const slash = mime.indexOf('/');
        return slash >= 0 ? mime.slice(slash + 1).toUpperCase() : mime.toUpperCase();
    }
    return 'FILE';
}
function wrapBodyDoc(body) {
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8" /><base target="_blank" />
<style>
  html, body { margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #202124; background: #ffffff; padding: 12px 16px; line-height: 1.45; word-wrap: break-word; }
  img { max-width: 100%; height: auto; } table { max-width: 100%; } pre { white-space: pre-wrap; word-wrap: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  blockquote { border-left: 3px solid #c0c4cc; margin: 0 0 0 4px; padding-left: 10px; color: #5f6368; }
  mark.email-reader-find { background: #ffd33d; color: #1f1f1f; } mark.email-reader-find.active { outline: 2px solid #e38b00; }
</style></head><body>${body}</body></html>`;
}
function inlineImages(html, byCid, byName) {
    if (!html)
        return '';
    const replaceCid = (raw) => {
        const cid = raw.replace(/^cid:/i, '').trim();
        const attachment = byCid.get(cid) || byCid.get(decodeURIComponent(cid));
        if (!attachment)
            return raw;
        return `data:${attachment.contentType || 'application/octet-stream'};base64,${attachment.content.toString('base64')}`;
    };
    let result = html.replace(/(["'])cid:([^"']+)\1/gi, (_match, quote, cid) => {
        const attachment = byCid.get(cid.trim()) || byCid.get(decodeURIComponent(cid.trim()));
        if (!attachment)
            return `${quote}cid:${cid}${quote}`;
        return `${quote}data:${attachment.contentType || 'application/octet-stream'};base64,${attachment.content.toString('base64')}${quote}`;
    });
    result = result.replace(/(<img\b[^>]*\bsrc\s*=\s*["'])([^"']+)(["'][^>]*>)/gi, (full, before, src, after) => {
        if (/^cid:/i.test(src))
            return before + replaceCid(src) + after;
        if (/^https?:\/\//i.test(src) || /^data:/i.test(src))
            return full;
        const cleaned = src.replace(/^\.?\//, '');
        const attachment = byName.get(cleaned) || byName.get(decodeURIComponent(cleaned));
        return attachment ? `${before}data:${attachment.contentType || 'application/octet-stream'};base64,${attachment.content.toString('base64')}${after}` : full;
    });
    return result;
}
function previewScript() {
    return `<script>(function(){
    var vscode = acquireVsCodeApi();
    var frame = document.querySelector('iframe.body-frame');
    var input = document.getElementById('find-input');
    var count = document.getElementById('find-count');
    var findBar = document.getElementById('find-bar');
    var actionMenu = document.getElementById('action-menu');
    var actionToggle = document.querySelector('[data-toggle-actions]');
    var matches = []; var activeIndex = -1;
    function showFind(){ findBar.hidden = false; input.focus(); input.select(); }
    function hideFind(){ findBar.hidden = true; input.value = ''; clear(); updateCount(); }
    function fit(){ try { var doc = frame.contentDocument; frame.style.height = '0px'; var height = Math.max(doc.body.scrollHeight, doc.body.offsetHeight, doc.documentElement.scrollHeight, doc.documentElement.offsetHeight) + 16; var maxHeight = Math.max(320, Math.floor(window.innerHeight * 0.72)); frame.style.height = Math.min(height, maxHeight) + 'px'; } catch(e){} }
    function clear(){ try { var marks = frame.contentDocument.querySelectorAll('mark.email-reader-find'); for(var i = marks.length - 1; i >= 0; i--){ var mark = marks[i]; mark.parentNode.replaceChild(frame.contentDocument.createTextNode(mark.textContent), mark); } frame.contentDocument.body.normalize(); } catch(e){} matches = []; activeIndex = -1; }
    function escapeRegExp(value){ return value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\\\$&'); }
    function updateCount(){ count.textContent = matches.length ? (activeIndex + 1) + ' / ' + matches.length : (input.value ? 'No matches' : ''); }
    function select(index){ if(!matches.length) return; activeIndex = (index + matches.length) % matches.length; for(var i = 0; i < matches.length; i++) matches[i].classList.toggle('active', i === activeIndex); scrollMatchIntoFrame(matches[activeIndex]); updateCount(); }
    function scrollMatchIntoFrame(match){ try { var view = frame.contentWindow; var rect = match.getBoundingClientRect(); var inset = 24; if(rect.top < inset || rect.bottom > view.innerHeight - inset) view.scrollTo({ top: Math.max(0, view.scrollY + rect.top - (view.innerHeight / 2)), behavior: 'smooth' }); } catch(e){} }
    function find(){ clear(); var needle = input.value; if(!needle) { updateCount(); return; } try { var doc = frame.contentDocument; var walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, { acceptNode: function(node){ var parent = node.parentElement; return parent && !/^(SCRIPT|STYLE)$/i.test(parent.tagName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; }}); var nodes = []; while(walker.nextNode()) nodes.push(walker.currentNode); var expression = new RegExp(escapeRegExp(needle), 'gi'); for(var i = 0; i < nodes.length; i++){ var node = nodes[i]; var text = node.nodeValue; expression.lastIndex = 0; if(!expression.test(text)) continue; expression.lastIndex = 0; var fragment = doc.createDocumentFragment(); var last = 0; var match; while((match = expression.exec(text)) !== null){ fragment.appendChild(doc.createTextNode(text.slice(last, match.index))); var mark = doc.createElement('mark'); mark.className = 'email-reader-find'; mark.setAttribute('data-email-reader-find', ''); mark.textContent = match[0]; fragment.appendChild(mark); matches.push(mark); last = match.index + match[0].length; if(match[0].length === 0) expression.lastIndex++; } fragment.appendChild(doc.createTextNode(text.slice(last))); node.parentNode.replaceChild(fragment, node); } if(matches.length) select(0); else updateCount(); fit(); } catch(e){} }
    if(frame){ frame.addEventListener('load', function(){ fit(); try { frame.contentDocument.addEventListener('keydown', function(event){ if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f'){ event.preventDefault(); showFind(); } if(event.key === 'F3'){ event.preventDefault(); select(activeIndex + (event.shiftKey ? -1 : 1)); } if(event.key === 'Escape' && !findBar.hidden){ event.preventDefault(); hideFind(); } }); var images = frame.contentDocument.images; for(var i = 0; i < images.length; i++) images[i].addEventListener('load', fit); } catch(e){} }); window.addEventListener('resize', fit); }
    input.addEventListener('input', find); input.addEventListener('keydown', function(event){ if(event.key === 'Enter'){ event.preventDefault(); select(activeIndex + (event.shiftKey ? -1 : 1)); } if(event.key === 'Escape'){ event.preventDefault(); hideFind(); }});
    document.addEventListener('keydown', function(event){ if((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f'){ event.preventDefault(); showFind(); } if(event.key === 'F3'){ event.preventDefault(); select(activeIndex + (event.shiftKey ? -1 : 1)); } if(event.key === 'Escape' && !findBar.hidden){ hideFind(); }});
    document.addEventListener('click', function(event){ var target = event.target; if(!(target instanceof HTMLElement)) return; if(!target.closest('.more-actions')) { actionMenu.hidden = true; actionToggle.setAttribute('aria-expanded', 'false'); } if(target.hasAttribute('data-toggle-actions')) { var showMenu = actionMenu.hidden; actionMenu.hidden = !showMenu; actionToggle.setAttribute('aria-expanded', String(showMenu)); return; } var index = target.getAttribute('data-export-index'); if(index !== null) vscode.postMessage({ type: 'export', index: parseInt(index, 10) }); index = target.getAttribute('data-open-index'); if(index !== null) vscode.postMessage({ type: 'open', index: parseInt(index, 10) }); if(target.hasAttribute('data-export-all')) vscode.postMessage({ type: 'exportAll' }); if(target.hasAttribute('data-export-markdown')) { actionMenu.hidden = true; vscode.postMessage({ type: 'exportMarkdown' }); } if(target.hasAttribute('data-reload')) vscode.postMessage({ type: 'reload' }); if(target.hasAttribute('data-show-find')) showFind(); if(target.hasAttribute('data-close-find')) hideFind(); if(target.hasAttribute('data-find-next')) select(activeIndex + 1); if(target.hasAttribute('data-find-previous')) select(activeIndex - 1); });
  })();</script>`;
}
function wrapHtml(body) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>
  body { font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); padding: 16px 20px; line-height: 1.5; }
  button, input { font: inherit; } button { border-radius: 3px; border: 1px solid var(--vscode-button-border, transparent); cursor: pointer; padding: 3px 10px; } button:hover { background: var(--vscode-button-hoverBackground); }
  .find-bar { display: flex; align-items: center; gap: 6px; margin: 0 0 12px; padding: 6px 8px; background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border)); border-radius: 4px; } .find-bar[hidden] { display: none; } .find-bar input { flex: 1 1 190px; min-width: 0; padding: 3px 7px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; } #find-count { min-width: 70px; color: var(--vscode-descriptionForeground); font-size: .85em; }
  .headers { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; } .headers table { border-collapse: collapse; } .headers td { padding: 2px 8px 2px 0; vertical-align: top; } .headers td.label { color: var(--vscode-descriptionForeground); font-weight: 600; white-space: nowrap; } .headers td.value { word-break: break-word; } .header-actions, .att-actions { display: flex; align-items: center; gap: 4px; } .icon-button { min-width: 28px; padding: 2px 6px; font-size: 1.1em; line-height: 1.2; background: transparent; color: var(--vscode-icon-foreground, var(--vscode-foreground)); } .icon-button:hover { background: var(--vscode-toolbar-hoverBackground); } .more-actions { position: relative; } .action-menu { position: absolute; z-index: 2; right: 0; top: calc(100% + 4px); min-width: 170px; padding: 4px; background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-menu-border, var(--vscode-panel-border)); box-shadow: 0 2px 8px rgba(0, 0, 0, .25); } .action-menu button { width: 100%; text-align: left; background: transparent; color: var(--vscode-menu-foreground, var(--vscode-foreground)); } .action-menu button:hover { background: var(--vscode-menu-selectionBackground); color: var(--vscode-menu-selectionForeground); }
  .attachments { margin: 8px 0 12px; padding: 10px 12px; background: var(--vscode-textBlockQuote-background, rgba(127,127,127,0.08)); border-left: 3px solid var(--vscode-textBlockQuote-border, #888); border-radius: 2px; } .attachments-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; } .attachments-title { font-weight: 600; } .attachments ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 6px; }
  .att { display: flex; align-items: center; gap: 8px; padding: 6px 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.25)); border-radius: 4px; min-width: 0; } .thumb { flex: 0 0 auto; width: 36px; height: 36px; object-fit: cover; border-radius: 3px; background: var(--vscode-input-background, rgba(127,127,127,0.1)); display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; color: var(--vscode-descriptionForeground); overflow: hidden; } .file-icon { letter-spacing: .5px; } .att-info { flex: 1 1 auto; min-width: 0; } .att-name, .att-meta, .att-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .att-name { font-weight: 600; } .att-meta, .att-summary { font-size: .85em; color: var(--vscode-descriptionForeground); } .badge { display: inline-block; margin-left: 4px; padding: 0 5px; font-size: .75em; font-weight: 600; border-radius: 3px; background: var(--vscode-badge-background, rgba(127,127,127,0.25)); color: var(--vscode-badge-foreground, inherit); vertical-align: middle; } .att-save, .att-open { background: var(--vscode-button-secondaryBackground, var(--vscode-button-background)); color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground)); } .separator { border: none; border-top: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.3)); margin: 12px 0; } .body-frame { width: 100%; border: none; background: #ffffff; color-scheme: light; border-radius: 4px; min-height: 200px; display: block; }
  @media (max-width: 560px) { .headers { gap: 6px; } .find-bar { flex-wrap: wrap; } .find-bar input { flex-basis: 100%; } }
</style></head><body>${body}</body></html>`;
}
function escapeHtml(value) {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeHtmlAttr(value) {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function activate(context) {
    return __awaiter(this, void 0, void 0, function* () {
        const emailFileSystemProvider = new EmailFileSystemProvider_1.default();
        context.subscriptions.push(vscode.workspace.registerFileSystemProvider('editorlm-eml', emailFileSystemProvider, { isCaseSensitive: true, isReadonly: true }));
        context.subscriptions.push(vscode.workspace.registerFileSystemProvider('editorlm-msg', emailFileSystemProvider, { isCaseSensitive: true, isReadonly: true }));
        const provider = new EmailEditorProvider(context.globalStorageUri);
        const options = { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false };
        context.subscriptions.push(vscode.window.registerCustomEditorProvider('editorlm-email-reader.eml', provider, options));
        context.subscriptions.push(vscode.window.registerCustomEditorProvider('editorlm-email-reader.msg', provider, options));
        context.subscriptions.push(vscode.commands.registerCommand('editorlm-email-reader.reload', (uri) => provider.reload(uri)));
        context.subscriptions.push(vscode.commands.registerCommand('editorlm-email-reader.exportMarkdown', (uri) => provider.exportMarkdown(uri)));
    });
}
