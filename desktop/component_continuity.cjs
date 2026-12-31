'use strict';
// Operator-side checks only. The installed updater consumes a complete snapshot
// relative to the base, even if the user skipped several component releases.
const {createHash} = require('node:crypto');
const {gunzipSync} = require('node:zlib');
const {compare, validateEnvelope, validComponentPath, validateAgents} = require('./access/updates.cjs');

function previousSnapshot(previous, keys, platform, version, minBase) {
  if (previous === null) return {files:[]}; // Explicit first snapshot on a base.
  if (!previous) throw Error('Specify the previous signed snapshot or explicitly start from the installed base');
  const {archive, envelope} = previous;
  const parent = validateEnvelope(envelope, keys, platform);
  if (parent.minBase !== minBase || compare(parent.version,version) >= 0)
    throw Error('Previous snapshot must be older and use the same base');
  if (!Buffer.isBuffer(archive) || archive.length !== parent.bytes ||
      createHash('sha256').update(archive).digest('hex') !== parent.sha256)
    throw Error('Previous component archive differs from its signed manifest');
  const data = JSON.parse(gunzipSync(archive,{maxOutputLength:384*1024**2}));
  if (data?.format !== 1 || !Array.isArray(data.files) || data.files.length > 25000 ||
      (!data.files.length && data.agents === undefined)) throw Error('Invalid previous snapshot');
  if (data.agents !== undefined) validateAgents(data.agents);
  return data;
}

function groupExtensions(files) {
  const groups = new Map(), seen = new Set();
  for (const row of files) {
    if (!validComponentPath(row?.path) || seen.has(row.path.toLowerCase()) || typeof row.data !== 'string' ||
        (row.executable !== undefined && typeof row.executable !== 'boolean'))
      throw Error('Invalid or duplicate component file');
    seen.add(row.path.toLowerCase());
    const [id,...parts] = row.path.split('/');
    if (!groups.has(id)) groups.set(id,{files:new Map()});
    groups.get(id).files.set(parts.join('/'),row);
  }
  for (const [id,group] of groups) {
    const pkg = group.files.get('package.json');
    if (!pkg) throw Error('Missing manifest for '+id);
    const manifest = JSON.parse(Buffer.from(pkg.data,'base64'));
    if (manifest.publisher+'.'+manifest.name !== id) throw Error('Invalid manifest identity for '+id);
    compare(manifest.version,manifest.version);
    group.manifest = manifest;
    const content = name => typeof name === 'string' && group.files.get(name.replace(/^\.\//,''))?.data;
    if (!content(manifest.main)) throw Error('Missing extension entry point for '+id);
    for (const icon of [manifest.icon, ...(manifest.contributes?.viewsContainers?.activitybar ?? []).map(v=>v.icon)]) {
      if (icon !== undefined && !content(icon)) throw Error('Missing extension icon for '+id);
    }
  }
  return groups;
}

function sameFiles(a,b) {
  return a.size === b.size && [...a].every(([file,row]) => {
    const old = b.get(file);
    return old && old.data === row.data && !!old.executable === !!row.executable;
  });
}

// An intentional move or replacement must update this list alongside its tests.
// Other obsolete files (e.g. a vendor worker with a new content hash) stay deleted.
const coreAdaptations = {
  'desktop-ocr.json':['schemaVersion','deploymentId'],
  'desktop-service.json':['accountDeployment'],
  // The active bundle and the individual modules can be stale independently.
  'out/src/extension.js':['editorlm.openSlideAt','editorlm.openSlideEvidenceLink','editorlm.openPdfAtPage','editorlm.openPdfEvidenceLink',
    'componentRestart','show-desktop-update','_editorlm.waitForAssistantView','workspace-chat',
    'EDITORLM_DESKTOP_SELECTED_AGENTS','desktop_agent_selection_unavailable','agentProgress','agentInstallPercent','assistantProgressText',
    'registerTagging','editorlm.tagsReady','registerTagViewers','trackPdfView','readTagQuery','find_tagged',
    'nestedProjectFolder','locationMapSha256','checkTagReader','pinTagProject'],
  'out/src/core/agentHosts.js':['desktopStarterHosts','EDITORLM_DESKTOP_SELECTED_AGENTS','invalid_desktop_assistant_selection'],
  'out/src/gateway/desktopSession.js':['componentReady','componentRestart','addDesktopAgent','desktop_agent_selection_unavailable',
    'Codex Audio','agentInstallPercent','retry-download'],
  'out/src/integrations/desktopStartup.js':['EDITORLM_DESKTOP_WAIT_CHAT','_editorlm.waitForAssistantView','workspace-chat'],
  'out/src/integrations/capabilityIntegration.js':['addSelectedDesktopAgent','desktopAgentVerified','agentProgress','assistantProgressText'],
  'out/src/ui/capabilityMessages.js':['assistantProgressText','retry-download','"audio"'],
  'out/src/ui/panel.js':['show-desktop-update','componentRestart'],
  'out/src/integrations/desktopMcpStartup.js':['prepareDesktopMcp'],
  'out/src/integrations/claudeMcpRegistration.js':['persistClaudeMcpRegistration'],
  'out/src/integrations/claudeGuidanceRegistration.js':['registerClaudeGuidance'],
  'out/src/integrations/codexMcpRegistration.js':['applyInstallationMcpRegistration'],
  'out/src/integrations/codexQueuePatch.js':['codexQueuePatchVersionFamily'],
  'out/src/integrations/copilotMcpProvider.js':['registerCopilotMcpProvider'],
  'out/src/integrations/externalPdf.js':['openSystemPdf'],
  'out/src/integrations/pdfPageNavigation.js':['resolvePdfPageTarget'],
  'out/src/integrations/schoolMcp.js':['checkSchoolAccess','verifySchoolRelease'],
  'out/src/sources/slideEvidenceLink.js':['buildSlideLink','resolveSlideLink'],
  'out/src/sources/azureOcrWork.js':['recoverAzureOcr','hasRecoverableAzureOcr'],
  'out/src/sources/sourceRegistry.js':['RegistryBusyError','withRegistryLock'],
  'out/src/gateway/ocrGatewayClient.js':['OcrGatewayClient'],
  'out/src/ui/desktopAgents.js':['prepareDesktopAgents','onDesktopAgentAdded','desktopAgentVerified','trustGranted'],
  'out/src/mcp/issueApproval.js':['IssueApproval'],
  'out/src/shared/projectBoundary.js':['ProjectBoundary','nestedProjectFolder','projectDataPath'],
  'out/src/shared/issueReport.js':['buildIssueReport','redactIssueText'],
  'out/src/integrations/editorLmBridge.js':['readTagQuery','find_tagged','checkTagReader','pinTagProject'],
  'out/src/integrations/pdfViewer.js':['trackPdfView'],
  'out/src/integrations/codexMcpConfig.js':['editorlm_list_tags','editorlm_find_tagged'],
  'out/src/mcp/server.js':['editorlm_list_tags','editorlm_find_tagged'],
  'out/src/tagging/registration.js':['registerTagging','editorlm.tagsReady','isTrusted','recoverTagPublication'],
  'out/src/tagging/host.js':['createTagView','registerTagViewers','TagTextEditors','pendingTagWrite','CancellationTokenSource'],
  'out/src/tagging/assignments.js':['undoBatchFor','promptToken'],
  'out/src/tagging/editorState.js':['sameProject','projectOwner','pinTagProject'],
  'out/src/tagging/presentation.js':['selectionKey','disk_full'],
  'out/src/tagging/tagView.js':['registerWebviewViewProvider','enableCommandUris','editorlm.tags','passageUpdate','resync'],
  'out/src/tagging/actions.js':['saveCapture','saveDocuments'],
  'out/src/tagging/store.js':['readTags','writeTags','backupTags','restoreTags','pendingTagWrite','settleScratch','disk_full'],
  'out/src/tagging/publication.js':['reserveScratch','checkScratch','finishScratch','settleScratch'],
  'out/src/tagging/query.js':['readTagQuery','tag_selection_changed'],
  'out/src/tagging/viewerPorts.js':['editorlm-reading-tags/v1','trackPdfView'],
  'out/src/tagging/viewerBridge.js':['registerTagViewers','ooxmlViewer.docxEditor','editorlm.pdfView'],
  'out/src/tagging/readingSession.js':['ReadingSession','matchSelection','retainedWords'],
  'out/src/tagging/viewerMapping.js':['matchSelection','physicalPage','wordLocations','pdf-user-space','locationMapSha256'],
  'out/src/tagging/viewerScan.js':['retainedWords','projectWords'],
  'resources/tagging/panel.css':['--vscode-sideBar-background'],
  'resources/tagging/panel.js':['acquireVsCodeApi','postMessage','perform','passageUpdate','resync','syncBatchUndo','pruneChecks'],
  'resources/tagging/results.js':['TagResults','tagDifference'],
  'resources/tagging/toolbar.js':['dictionary','searchBox'],
  'resources/tagging/rows.js':['function isolated','Tag passage'],
  'resources/pdf-viewer/assets/main.mjs':['initialPage','goToPage','attachPdfTags','bytes=0-','evidenceLink','printPdf'],
  'resources/pdf-viewer/assets/pdf.js/build/pdf.mjs':['data.editorlmEvidence','dataset.editorlmEvidence'],
  'resources/pdf-viewer/assets/pdf.js/build/pdf.worker.mjs':['resultObj.editorlmEvidence','open-(?:pdf|media|slide)'],
  'resources/pdf-viewer/assets/pdf.js/web/viewer.mjs':['PDFViewerApplicationOptions'],
  'resources/pdf-viewer/assets/pdfReadingTags.mjs':['attachPdfTags','installReadingTags','convertToPdfPoint','pdfQuad'],
  'resources/pdf-viewer/assets/readingTags.mjs':['installReadingTags','editorlm-reading-tags/v1','elm-reading-chip','@media print','afterprint','sameText','currentText']
};

// Check executable paths and their calling sites, not only the vendor version.
// Markers detect missing adaptations at packaging. Native tests cover behavior.
function checkAdaptations(id, group) {
  function requireText(name, ...markers) {
    const body = Buffer.from(group.get(name)?.data || '', 'base64').toString('utf8');
    if (!body || markers.some(marker => !body.includes(marker)))
      throw Error('Missing EditorLM adaptation in '+id+'/'+name);
    return body;
  }
  if (id === 'editorlm.editorlm') {
    const manifest = JSON.parse(requireText('package.json'));
    const main = manifest.main.replace(/^\.\//,'');
    if (main !== 'out/src/extension.js') throw Error('Review the active EditorLM entry point');
    for (const [name,markers] of Object.entries(coreAdaptations)) requireText(name,...markers);
    // Older signed cores use PDF.js 4. Keep that path intact. PDF.js 6 owns
    // the local-link service and must share the webview API with EditorLM.
    const assets = 'resources/pdf-viewer/assets/';
    const pdf = assets+'pdf.js/';
    const controller = requireText(assets+'main.mjs');
    if (group.has(pdf+'build/pdf.renderer.mjs') || controller.includes('editorlmHost')) {
      const viewer = requireText(pdf+'web/viewer.mjs','editorlmHost = acquireVsCodeApi()','VSCodeLinkService');
      requireText(assets+'main.mjs','editorlmHost as vscode','workerSrc','wasmUrl','standardFontDataUrl');
      requireText(assets+'pdfReadingTags.mjs','eventBus.on(','eventBus.off(');
      requireText('out/src/integrations/pdfViewer.js','resourceRoot','wasm-unsafe-eval');
      if ((viewer+controller).match(/\bacquireVsCodeApi\s*\(/g)?.length !== 1)
        throw Error('Review PDF webview API initialization');
      for (const part of ['build/pdf.mjs','build/pdf.worker.mjs','build/pdf.renderer.mjs','build/pdf.sandbox.mjs','web/viewer.mjs'])
        requireText(pdf+part,'pdfjsVersion = 6.5.438');
      for (const wasm of ['jbig2','openjpeg','qcms_bg','quickjs-eval']) {
        const content = group.get(pdf+'web/wasm/'+wasm+'.wasm')?.data;
        if (!content || Buffer.from(content,'base64').subarray(0,8).toString('hex') !== '0061736d01000000')
          throw Error('Missing or invalid PDF decoder '+wasm);
      }
    }
    if (compare(manifest.version, '2.7.60') >= 0) {
      const commands = new Set(manifest.contributes?.commands?.map(item => item.command));
      const explorer = manifest.contributes?.views?.explorer?.find(view => view.id === 'editorlm.tags');
      if (explorer?.type !== 'webview' || !explorer.when?.includes('editorlm.tagsReady') ||
          !explorer.when.includes('isWorkspaceTrusted') ||
          ['show','open','passage','text','documents'].some(action =>
            ['', 'He'].some(suffix => !commands.has('editorlm.tags.'+action+suffix))))
        throw Error('Review the Desktop tagging activation manifest');
    }
    return;
  }
  const host = 'dist/extension.js';
  requireText('dist/editorlm-preview-refresh.cjs','watchLocalFile','closedOfficePackage','markdownSnapshot');
  requireText(host,'editorlm-preview-refresh.cjs');
  if (id === 'editorlm.email-reader') {
    requireText(host,'dir="auto"','decode:');
    return;
  }
  requireText(host,'editorlm.openSlideAt','editorlm.openSlideEvidenceLink','editorlm.openPdfEvidenceLink','editorlm.openPdfAtPage');
  if (id === 'editorlm.rtf-markdown-editor') {
    requireText(host,'editorlm_attachment');
    requireText('media/editor.bundle.js','/open-slide','/open-pdf','/open-media');
    return;
  }
  if (id !== 'editorlm.office-open-xml-viewer') throw Error('Review unrecognized viewer '+id);
  const pkg = JSON.parse(requireText('package.json'));
  if (!pkg.activationEvents?.includes('onCommand:ooxmlViewer.openSlide') ||
      pkg.contributes?.configuration?.properties?.['ooxmlViewer.mcpServer.enabled']?.default !== 'never')
    throw Error('Review Office slide activation and MCP settings');
  const controller = requireText(host);
  const inline = !controller.includes('editorlm-slide-navigation.cjs');
  requireText(inline ? host : 'dist/editorlm-slide-navigation.cjs','registerSlideNavigation','ooxmlViewer.openSlide','editorlm-slide-result');
  if (compare(pkg.version,'0.86.6') < 0) throw Error('Review the Office viewer version for reading tags');
  if (!inline) requireText(host,'editorlm-word-reading.cjs','trackWord','wordReadingApi');
  requireText(inline ? host : 'dist/editorlm-word-reading.cjs','editorlm-reading-tags/v1','trackWord','wordReadingApi','selectionSession');
  const spacing = 'function sharesParagraphSpacing';
  const webview = requireText('dist/webview.js','editorlm-slides-ready','editorlm-show-slide','editorlm-slide-result','scrollToSlide','bytes=0-',spacing,
    'editorlm-reading-tags/v1','elm-reading-chip','data-ooxml-selection-surface','@media print','afterprint');
  // Word, slides and spreadsheets share the render-worker filename prefix.
  // Inspect only workers actually selected by this webview, including the DOCX renderer.
  const workers = new Set(webview.match(/assets\/render-worker-[\w-]+\.js/g));
  let wordWorker = false;
  for (const name of workers) {
    const body = requireText('dist/'+name);
    if (body.includes('word/document.xml') && body.includes('flowBounds')) {
      if (!body.includes(spacing)) throw Error('Review Office worker paragraph spacing');
      wordWorker = true;
    }
  }
  if (!wordWorker) throw Error('Missing Office Word worker');
}

function completeSnapshot(options, files) {
  const {previous,keys,platform,version,minBase} = options;
  const parent = previousSnapshot(previous,keys,platform,version,minBase);
  const before = groupExtensions(parent.files), changed = groupExtensions(files);
  for (const [id,group] of changed) {
    const old = before.get(id);
    if (old) {
      const order = compare(group.manifest.version,old.manifest.version);
      if (order < 0 || (order === 0 && !sameFiles(group.files,old.files)))
        throw Error('A changed extension needs a newer version: '+id);
    }
    // Always replace a whole extension. Never merge deleted vendor files back in.
    before.set(id,group);
  }
  const result = [];
  for (const [id,group] of before) {
    // An omitted, previously signed core is copied byte-for-byte. Only
    // require the current code contract for cores supplied by this build.
    if (changed.has(id) || id !== 'editorlm.editorlm') checkAdaptations(id,group.files);
    for (const row of group.files.values()) result.push(row);
  }
  // These older bases predate the Word port. A new core must bring the viewer
  // even when no previous component package contained an Office override.
  const core = before.get('editorlm.editorlm');
  if (core && compare(core.manifest.version, '2.7.60') >= 0 && compare(minBase,'2.7.60') < 0 &&
      !before.has('editorlm.office-open-xml-viewer'))
    throw Error('Desktop tagging requires the matching Word viewer on this base');
  const agents = options.agents === undefined ? parent.agents : options.agents;
  if (agents !== undefined) validateAgents(agents);
  for (const prior of parent.agents ?? []) {
    const next = agents.find(a=>a.id === prior.id);
    // The installed updater treats the same id/version as already installed.
    if (prior.windowsEngineSha256 && !next.windowsEngineSha256) throw Error('Missing approved Windows engine checksum');
    if (next.version === prior.version && (next.windows !== prior.windows || next.macos !== prior.macos ||
        (prior.windowsEngineSha256 && prior.windowsEngineSha256 !== next.windowsEngineSha256)))
      throw Error('Agent checksums changed without a new version: '+next.id);
  }
  return {format:1,files:result,agents};
}

function checkStagedExtensions(files, markdown) {
  const groups = groupExtensions(files);
  for (const id of ['editorlm.editorlm','editorlm.email-reader','editorlm.rtf-markdown-editor','editorlm.office-open-xml-viewer']) {
    if (!groups.has(id)) throw Error('Missing staged extension: '+id);
    checkAdaptations(id,groups.get(id).files);
  }
  const required = {
    'extension.js':['editorlm-markdown-direction.cjs','editorlm-preview-refresh.cjs','markdownSnapshot',
      'editorlm.openSlideAt','editorlm.openPdfEvidenceLink','editorlm-evidence','pdf|media|slide'],
    'editorlm-markdown-direction.cjs':['rtl','direction'],
    'editorlm-preview-refresh.cjs':['markdownSnapshot','watchLocalFile']
  };
  for (const [name,markers] of Object.entries(required))
    if (!markers.every(marker=>markdown[name]?.includes(marker))) throw Error('Missing Markdown adaptation in '+name);
}

module.exports = {completeSnapshot,checkStagedExtensions,coreAdaptations};
