// Synthetic account transport only. Production activation, account change
// detection, subscriptions, maintenance, bridge and SQLite publication run normally.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

exports.prepare = async (root, vscode) => {
  // VS Code loads its extension entry through a lower-case drive letter; use
  // that same module identity rather than a second CommonJS copy on Windows.
  const product = name => require(path.resolve(__dirname, '../out/src', name).replace(/^[A-Z]:/, drive => drive.toLowerCase()));
  const { EditorLmAccountService } = product('gateway/accountService.js');
  const { EditorLmEmbeddingGatewayClient } = product('gateway/embeddingGatewayClient.js');
  const { acceptUsageConsent } = require('../out/src/core/usageConsent.js');
  const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
  const { readSourceRegistry, updateSourceNavigation, currentSourceVersion } = require('../out/src/sources/sourceRegistry.js');
  await acceptUsageConsent(); // Child's isolated application-data directory only.
  const source = 'sources/account-maintenance.md';
  await fs.writeFile(path.join(root, source), 'A synthetic measurement of 18 units.\n');
  await processBasicTextSource(root, source);
  const record = (await readSourceRegistry(root)).sources[source];
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
    approval: { id: 'host-maintenance', domains: ['embedding'], scope: { kind: 'whole_source' },
      contexts: [], maintainOnUpdate: true, requestQuote: 'Maintain this synthetic source embedding.' },
  });
  let allowance = 0, account, accountReads = 0, embeddingCalls = 0;
  const originalListen = EditorLmAccountService.prototype.onDidChangeAccount;
  EditorLmAccountService.prototype.onDidChangeAccount = function(listener) {
    account = this;
    return originalListen.call(this, listener);
  };
  // No real credentials are loaded or written. Account snapshot parsing and
  // change notification are the real product methods.
  EditorLmAccountService.prototype.readSession = async function() {
    account = this; // Activation may already be awaiting its other startup work.
    return { accessToken: 'synthetic-token', refreshToken: 'synthetic-refresh', expiresAt: Date.now() + 3600000 };
  };
  globalThis.fetch = async input => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== 'https://kggaqypblwbpttlovtns.supabase.co/rest/v1/rpc/get_current_editorlm_billing_v2') {
      throw Error('Host acceptance blocked external request: ' + new URL(url).pathname);
    }
    accountReads++;
    return new Response(JSON.stringify({ account: { status: 'active', allowance_tokens: allowance, used_tokens: 0,
      reserved_tokens: 0, model: 'text-embedding-3-large', pricing_version: 'synthetic', input_microusd_per_million_tokens: 130000 }, plan_active: true, next_change_at: null,
      plan: { assignment: null, legacy_fallback: true, service_allowed: true, as_of: new Date().toISOString() } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  EditorLmEmbeddingGatewayClient.prototype.embed = async function(request) {
    assert.ok(allowance > 0, 'No embedding while allowance is empty');
    embeddingCalls++;
    return { model: 'text-embedding-3-large', embeddings: request.chunks.map(() => [1, 0]),
      usage: { totalTokens: request.chunks.length * 10, chargedTokens: request.chunks.length * 10, basis: 'measured' } };
  };
  return { verify: async awaitRecord => {
    await awaitRecord(source, item => item.versions[item.currentVersion].domains.embedding.note === 'Waiting for budget.');
    assert.equal(embeddingCalls, 0);
    assert.ok(account, 'Activation must register its account listener');
    allowance = 100000;
    await account.getAllowanceSnapshot(); // Real account-change detector wakes activation's subscription.
    await awaitRecord(source, item => item.versions[item.currentVersion].domains.embedding.status === 'finished' && !item.activeOperations?.embedding);
    assert.equal(embeddingCalls, 1);
    await account.getAllowanceSnapshot(); // An unchanged balance is not new work.
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal(embeddingCalls, 1);
    const current = (await readSourceRegistry(root)).sources[source];
    assert.equal(current.sourceId, record.sourceId);
    assert.equal(current.currentVersion, record.currentVersion);
    await fs.writeFile(path.join(root, '.editorlm/tmp/native-account-proof.json'), JSON.stringify({
      checkedAt: new Date().toISOString(), trusted: vscode.workspace.isTrusted,
      syntheticAccountAndProvider: true, realActivationAndAccountEvents: true,
      waitedForBudget: true, resumedAfterAccountChange: true, unchangedAccountDidNotRepeat: true,
      embeddingCalls, accountReads, sourceId: current.sourceId, versionId: current.currentVersion,
    }, null, 2));
  } };
};
