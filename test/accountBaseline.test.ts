import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fs from "node:fs/promises";
import test from "node:test";

const { prepareBaseline, writeBaseline, checkBaseline, MODULES, RELEASES } =
  createRequire(resolve("package.json"))("./scripts/prepare-accounts-baseline.cjs");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const { prepareBetaReset, writeBetaReset, checkBetaReset, OLD_TABLES, OLD_FUNCTIONS } =
  createRequire(resolve("package.json"))("./scripts/prepare-accounts-beta-reset.cjs");
const { writeBillingSchema, checkBillingSchema, prepareBillingSchema } =
  createRequire(resolve("package.json"))("./scripts/prepare-billing-schema.cjs");
const { writeAdministratorAccess, checkAdministratorAccess } =
  createRequire(resolve("package.json"))("./scripts/prepare-administrator-access.cjs");
const { writeAdminUserDashboard, checkAdminUserDashboard } =
  createRequire(resolve("package.json"))("./scripts/prepare-admin-user-dashboard.cjs");

async function fixture(action: (root: string) => Promise<void>): Promise<void> {
  // The historical SQL still publishes five packages. The assembler also checks
  // the separately pinned Copilot envelope as retained inventory, never reset SQL.
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-baseline-"));
  try {
    for (const item of ["gateway/supabase/baseline", "gateway/supabase/credit-baseline-modules", "gateway/supabase/credit-baseline.sql", "gateway/supabase/credit-transcription.sql", "gateway/supabase/credit-ocr.sql", "gateway/supabase/credit-ocr-policy.sql", "gateway/supabase/credit-ocr-consent.sql", "gateway/supabase/credit-payments.sql", "gateway/supabase/credit-paid-funding.sql", "gateway/supabase/credit-sales-catalog.sql", "gateway/supabase/credit-purchases.sql", "gateway/supabase/credit-payment-settlement.sql", "gateway/supabase/credit-subscription-lifecycle.sql", "gateway/supabase/credit-admin-dashboard.sql", "gateway/supabase/credit-account-closure.sql", "gateway/supabase/credit-paddle-checkout.sql", "resources/capability-trust.json", ...[...RELEASES, "provider.github-copilot"].map((id: string) => `gateway/skill-service/capability-releases/${id}`)]) {
      await fs.cp(item, join(root, item), { recursive: true });
    }
    await fs.copyFile("gateway/supabase/credit-paddle-worker.sql", join(root, "gateway/supabase/credit-paddle-worker.sql"));
    await fs.copyFile("gateway/supabase/credit-payment-monitor.sql", join(root, "gateway/supabase/credit-payment-monitor.sql"));
    await fs.copyFile("gateway/supabase/credit-subscription-changes.sql", join(root, "gateway/supabase/credit-subscription-changes.sql"));
    await fs.copyFile("gateway/supabase/credit-refunds.sql", join(root, "gateway/supabase/credit-refunds.sql"));
    await fs.copyFile("gateway/supabase/credit-payment-disputes.sql", join(root, "gateway/supabase/credit-payment-disputes.sql"));
    await fs.copyFile("gateway/supabase/credit-refund-reversals.sql", join(root, "gateway/supabase/credit-refund-reversals.sql"));
    await fs.copyFile("gateway/supabase/credit-dispute-resolution.sql", join(root, "gateway/supabase/credit-dispute-resolution.sql"));
    await fs.copyFile("gateway/supabase/credit-refund-lifecycle.sql", join(root, "gateway/supabase/credit-refund-lifecycle.sql"));
    await fs.copyFile("gateway/supabase/credit-adjustment-reconciliation.sql", join(root, "gateway/supabase/credit-adjustment-reconciliation.sql"));
    await fs.copyFile("gateway/supabase/credit-adjustment-evidence.sql", join(root, "gateway/supabase/credit-adjustment-evidence.sql"));
    await fs.copyFile("gateway/supabase/credit-refund-corrections.sql", join(root, "gateway/supabase/credit-refund-corrections.sql"));
    await fs.copyFile("gateway/supabase/credit-renewal-changes.sql", join(root, "gateway/supabase/credit-renewal-changes.sql"));
    await fs.copyFile("gateway/supabase/credit-renewal-replacements.sql", join(root, "gateway/supabase/credit-renewal-replacements.sql"));
    await fs.copyFile("gateway/supabase/credit-renewal-payment-resolution.sql", join(root, "gateway/supabase/credit-renewal-payment-resolution.sql"));
    await fs.copyFile("gateway/supabase/credit-renewal-terminal.sql", join(root, "gateway/supabase/credit-renewal-terminal.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-changes.sql", join(root, "gateway/supabase/credit-addon-changes.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-payments.sql", join(root, "gateway/supabase/credit-addon-payments.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-contracts.sql", join(root, "gateway/supabase/credit-addon-contracts.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-worker.sql", join(root, "gateway/supabase/credit-addon-worker.sql"));
    await fs.copyFile("gateway/supabase/credit-recurring-invoices.sql", join(root, "gateway/supabase/credit-recurring-invoices.sql"));
    await fs.copyFile("gateway/supabase/credit-invoice-refunds.sql", join(root, "gateway/supabase/credit-invoice-refunds.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-purchases.sql", join(root, "gateway/supabase/credit-addon-purchases.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-review.sql", join(root, "gateway/supabase/credit-addon-review.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-nonpayment.sql", join(root, "gateway/supabase/credit-addon-nonpayment.sql"));
    await fs.copyFile("gateway/supabase/credit-deferred-items.sql", join(root, "gateway/supabase/credit-deferred-items.sql"));
    await fs.copyFile("gateway/supabase/credit-deferred-restore.sql", join(root, "gateway/supabase/credit-deferred-restore.sql"));
    await fs.copyFile("gateway/supabase/credit-upgrade-items.sql", join(root, "gateway/supabase/credit-upgrade-items.sql"));
    await fs.copyFile("gateway/supabase/credit-upgrade-invoices.sql", join(root, "gateway/supabase/credit-upgrade-invoices.sql"));
    await fs.copyFile("gateway/supabase/credit-addon-website.sql", join(root, "gateway/supabase/credit-addon-website.sql"));
    await fs.copyFile("gateway/supabase/credit-closure-resource-delivery.sql", join(root, "gateway/supabase/credit-closure-resource-delivery.sql"));
    await fs.copyFile("gateway/supabase/credit-closure-finalization.sql", join(root, "gateway/supabase/credit-closure-finalization.sql"));
    await fs.copyFile("gateway/supabase/credit-cloud-retention.sql", join(root, "gateway/supabase/credit-cloud-retention.sql"));
    await fs.copyFile("gateway/supabase/credit-storage-warnings.sql", join(root, "gateway/supabase/credit-storage-warnings.sql"));
    await fs.copyFile("gateway/supabase/credit-idle-policy.sql", join(root, "gateway/supabase/credit-idle-policy.sql"));
    await fs.copyFile("gateway/supabase/credit-grace-policy.sql", join(root, "gateway/supabase/credit-grace-policy.sql"));
    await fs.copyFile("gateway/supabase/credit-usage-warnings.sql", join(root, "gateway/supabase/credit-usage-warnings.sql"));
    await fs.copyFile("gateway/supabase/credit-trial-retention.sql", join(root, "gateway/supabase/credit-trial-retention.sql"));
    await fs.copyFile("gateway/supabase/credit-trial-notifications.sql", join(root, "gateway/supabase/credit-trial-notifications.sql"));
    await fs.copyFile("gateway/supabase/credit-trial-removal.sql", join(root, "gateway/supabase/credit-trial-removal.sql"));
    for (const name of ['catalog-sync', 'checkout-control', 'managed-usage', 'cost-catalog', 'resource-costs', 'project-transfers',
      'desktop-trials', 'cloud-availability', 'transcription-access']) {
      const file = `gateway/supabase/credit-${name}.sql`;
      await fs.copyFile(file, join(root, file));
    }
    await action(root);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test("forward billing handoff refuses overwrite, invalid baseline, stale source and modified SQL", async () => {
  await fixture(async root => {
    const output = join(root, "billing-handoff"), baseline = "a".repeat(64);
    await assert.rejects(prepareBillingSchema("unknown", root), /billing_expected_baseline_required/);
    const manifest = await writeBillingSchema(output, baseline, root);
    assert.deepEqual(await checkBillingSchema(output, root), manifest);
    await assert.rejects(writeBillingSchema(output, baseline, root), { code: "EEXIST" });
    const file = join(output, "billing-plans-001.sql"), original = await fs.readFile(file, "utf8");
    await fs.appendFile(file, "-- altered handoff\n");
    await assert.rejects(checkBillingSchema(output, root), /billing_handoff_stale_or_modified/);
    await fs.writeFile(file, original);
    await fs.appendFile(join(root, "gateway/supabase/baseline/010_free_allocations.sql"), "\n-- new source\n");
    await assert.rejects(checkBillingSchema(output, root), /billing_handoff_stale_or_modified/);
  });
});

test("administrator function handoff refuses overwrite and detects stale or altered deployment files", async () => {
  await fixture(async root => {
    const folder = join(root, "administrator-handoff");
    const manifest = await writeAdministratorAccess(folder, root);
    assert.deepEqual(await checkAdministratorAccess(folder, root), manifest);
    await assert.rejects(writeAdministratorAccess(folder, root), { code: "EEXIST" });
    const file = join(folder, "billing-administrator-access-001.sql"), original = await fs.readFile(file, "utf8");
    await fs.appendFile(file, "-- changed SQL\n");
    await assert.rejects(checkAdministratorAccess(folder, root), /handoff_stale_or_modified/);
    await fs.writeFile(file, original);
    await fs.appendFile(join(root, "gateway/supabase/baseline/014_administrator_access.sql"), "\n-- changed source\n");
    await assert.rejects(checkAdministratorAccess(folder, root), /handoff_stale_or_modified/);
  });
});

test("administrator dashboard handoff refuses overwrite and detects stale or altered deployment files", async () => {
  await fixture(async root => {
    const folder = join(root, "dashboard-handoff");
    const manifest = await writeAdminUserDashboard(folder, root);
    assert.equal(manifest.functionCount, 2);
    assert.deepEqual(await checkAdminUserDashboard(folder, root), manifest);
    await assert.rejects(writeAdminUserDashboard(folder, root), { code: "EEXIST" });
    const file = join(folder, "billing-admin-user-dashboard-001.sql"), original = await fs.readFile(file, "utf8");
    await fs.appendFile(file, "-- changed SQL\n");
    await assert.rejects(checkAdminUserDashboard(folder, root), /handoff_stale_or_modified/);
    await fs.writeFile(file, original);
    await fs.appendFile(join(root, "gateway/supabase/baseline/015_admin_user_dashboard.sql"), "\n-- changed source\n");
    await assert.rejects(checkAdminUserDashboard(folder, root), /handoff_stale_or_modified/);
  });
});

test("one reproducible deployment contains all modules and the five existing signed packages", async () => {
  await fixture(async root => {
  const first = await prepareBaseline(root), second = await prepareBaseline(root);
  assert.deepEqual(first, second);
  assert.equal(first.manifest.modules.length, 16);
  assert.equal(first.manifest.releases.length, 5);
  assert.equal(first.manifest.sqlSha256, hash(first.sql));
  assert.deepEqual(first.manifest.releases.map((item: { id: string }) => item.id), RELEASES);
  assert.equal((first.sql.match(/^begin;$/gm) ?? []).length, 1);
  assert.equal((first.sql.match(/^commit;$/gm) ?? []).length, 1);
  assert.ok(first.sql.indexOf("baseline_requires_empty_auth_users") < first.sql.indexOf("create schema editorlm_private"));
  assert.ok(first.sql.indexOf("baseline_initial_state_invalid") < first.sql.lastIndexOf("commit;"));
  for (const name of MODULES) assert.ok(first.sql.includes(`-- Module: gateway/supabase/baseline/${name}\n`));
  for (const item of first.manifest.releases) {
    const envelope = JSON.parse(await fs.readFile(join("gateway/skill-service/capability-releases", item.id, item.version, "envelope.json"), "utf8"));
    assert.equal(item.payloadSha256, envelope.sha256);
    assert.equal(item.envelopeSha256, hash(JSON.stringify(envelope)));
  }
  });
});

test("fresh credit installation is explicit, fingerprinted and cannot validate as a token bundle", async () => {
  await fixture(async root => {
    const folder = join(root, "credit-handoff"), options = { ledgerUnit: "microcredits" };
    const manifest = await writeBaseline(folder, root, options);
    assert.equal(manifest.kind, "editorlm-fresh-credit-accounts");
    assert.equal(manifest.modules.length, 78);
    assert.deepEqual(await checkBaseline(folder, root, options), manifest);
    await assert.rejects(checkBaseline(folder, root), /baseline_artifact_stale_or_modified/);
    await assert.rejects(prepareBaseline(root, { ledgerUnit: "credits" }), /baseline_ledger_unit_invalid/);
    const current = await prepareBaseline(root, options);
    assert.ok(current.sql.indexOf("credit_contract_requires_fresh_installation") < current.sql.indexOf("add column reserved_credit_units"));
    assert.ok(current.sql.includes("signup_grant_tokens=0"));
    assert.ok(current.sql.includes("create table editorlm_private.ocr_account_consents"));
    assert.ok(current.sql.indexOf("create table editorlm_private.ocr_service_policies") < current.sql.indexOf("create table editorlm_private.ocr_account_consents"));
    const token = await prepareBaseline(root);
    assert.ok(!token.sql.includes("add column reserved_credit_units"));
    assert.ok(!token.sql.includes("create table editorlm_private.accounting_contract"));
    await fs.appendFile(join(root, "gateway/supabase/credit-baseline.sql"), "\n-- changed credit contract\n");
    await assert.rejects(checkBaseline(folder, root, options), /baseline_artifact_stale_or_modified/);
  });
});

test("offline deployment handoff refuses overwrite and detects modified SQL or metadata", async () => {
  await fixture(async root => {
    const output = join(root, "handoff");
    const manifest = await writeBaseline(output, root);
    assert.deepEqual(await checkBaseline(output, root), manifest);
    await assert.rejects(writeBaseline(output, root), { code: "EEXIST" });
    const sqlPath = join(output, "accounts-baseline.sql");
    const original = await fs.readFile(sqlPath, "utf8");
    await fs.appendFile(sqlPath, "-- unreviewed change\n");
    await assert.rejects(checkBaseline(output, root), /baseline_artifact_stale_or_modified/);
    await fs.writeFile(sqlPath, original);
    await fs.appendFile(join(output, "accounts-baseline.manifest.json"), "\n");
    await assert.rejects(checkBaseline(output, root), /baseline_artifact_stale_or_modified/);
  });
});

test("module additions cannot silently disappear from the deployment handoff", async () => {
  await fixture(async root => {
    await fs.writeFile(join(root, "gateway/supabase/baseline/009_forgotten.sql"), "select 1;\n");
    await assert.rejects(writeBaseline(join(root, "handoff"), root), /baseline_module_inventory_changed/);
    await assert.rejects(fs.stat(join(root, "handoff")), { code: "ENOENT" });
  });
});

test("additional package versions require explicit deployment inventory review", async () => {
  await fixture(async root => {
    await fs.mkdir(join(root, "gateway/skill-service/capability-releases/editorlm.core/1.4.1"));
    await assert.rejects(prepareBaseline(root), /baseline_release_inventory_changed/);
  });
});

test("the historical seed accepts only the exact ordered baseline and cannot publish an archived release", async () => {
  const { historicalAccountSeed, preparePublication } = require("../../scripts/prepare-capability-publication.cjs");
  const trust = JSON.parse(await fs.readFile("resources/capability-trust.json", "utf8"));
  const keys = new Map(trust.keys.map((key: {id:string;publicKey:string}) => [key.id,key.publicKey]));
  const inputs = await Promise.all(RELEASES.map(async (id:string) => {
    const assetDirectory = join("gateway/skill-service/capability-releases", id,"1.4.0");
    return {assetDirectory, envelope:JSON.parse(await fs.readFile(join(assetDirectory,"envelope.json"),"utf8"))};
  }));
  await assert.rejects(preparePublication(inputs, keys), /publication_shared_core_required/);
  await assert.rejects(historicalAccountSeed(inputs.slice(1), keys), /baseline_release_inventory_changed/);
  await assert.rejects(historicalAccountSeed([...inputs].reverse(), keys), /baseline_release_inventory_changed/);
});

test("reviewed newer packages are verified without changing the historical reset inventory", async () => {
  await fixture(async root => {
    const result = await prepareBaseline(root);
    assert.ok(result.manifest.releases.every((item: { version: string }) => item.version === "1.4.0"));
    const asset = join(root, "gateway/skill-service/capability-releases/ocr.fra/2.1.0/fra.traineddata");
    const bytes = await fs.readFile(asset);
    bytes[0] ^= 1;
    await fs.writeFile(asset, bytes);
    await assert.rejects(prepareBaseline(root), /capability_cache_integrity_invalid/);
  });
});

test("a valid signed envelope under the wrong package path is rejected", async () => {
  await fixture(async root => {
    const releases = join(root, "gateway/skill-service/capability-releases");
    await fs.copyFile(join(releases, "provider.codex/1.4.0/envelope.json"), join(releases, "editorlm.core/1.4.0/envelope.json"));
    await assert.rejects(prepareBaseline(root), /baseline_release_identity_mismatch/);
  });
});

test("corrupt signed assets cannot produce an otherwise valid deployment", async () => {
  await fixture(async root => {
    const asset = join(root, "gateway/skill-service/capability-releases/ocr.fra/1.4.0/fra.traineddata");
    const bytes = await fs.readFile(asset);
    bytes[0] ^= 1; // Same size, wrong hash.
    await fs.writeFile(asset, bytes);
    await assert.rejects(writeBaseline(join(root, "handoff"), root), /capability_cache_integrity_invalid/);
    await assert.rejects(fs.stat(join(root, "handoff")), { code: "ENOENT" });
  });
});

test("a modified signature or unknown signing key prevents assembly", async () => {
  await fixture(async root => {
    const target = join(root, "gateway/skill-service/capability-releases/editorlm.core/1.4.0/envelope.json");
    const envelope = JSON.parse(await fs.readFile(target, "utf8"));
    const signature = Buffer.from(envelope.signatureBase64, "base64");
    signature[0] ^= 1;
    await fs.writeFile(target, JSON.stringify({ ...envelope, signatureBase64: signature.toString("base64") }));
    await assert.rejects(prepareBaseline(root), /capability_signature_invalid/);
    await fs.writeFile(target, JSON.stringify({ ...envelope, keyId: "unknown-key" }));
    await assert.rejects(prepareBaseline(root), /capability_signing_key_unknown/);
  });
});

test("module line endings are portable, while a real source change invalidates the handoff", async () => {
  await fixture(async root => {
    const initial = await prepareBaseline(root);
    for (const name of MODULES) {
      const file = join(root, "gateway/supabase/baseline", name);
      await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
    }
    assert.deepEqual(await prepareBaseline(root), initial);
    const output = join(root, "handoff");
    await writeBaseline(output, root);
    await fs.appendFile(join(root, "gateway/supabase/baseline/001_accounts.sql"), "\n-- reviewed change needs a new handoff\n");
    await assert.rejects(checkBaseline(output, root), /baseline_artifact_stale_or_modified/);
  });
});

test("one-time reset is reproducible, exactly scoped, and preserves publication timestamps", async () => {
  await fixture(async root => {
  const first = await prepareBetaReset(root);
  assert.deepEqual(first, await prepareBetaReset(root));
  assert.equal(first.manifest.sqlSha256, hash(first.sql));
  assert.equal(first.manifest.projectRef, "kggaqypblwbpttlovtns");
  assert.equal(first.manifest.expectedInvites, 3);
  assert.equal((first.sql.match(/^begin;$/gm) ?? []).length, 1);
  assert.equal((first.sql.match(/^commit;$/gm) ?? []).length, 1);
  assert.equal((first.sql.match(/^drop table /gm) ?? []).length, 1);
  assert.ok(first.sql.includes(`drop table ${OLD_TABLES.map((name: string) => "public." + name).join(", ")};`));
  for (const name of OLD_FUNCTIONS) assert.ok(first.sql.includes(`drop function public.${name};`));
  assert.doesNotMatch(first.sql, /^drop schema|^drop .*cascade|^alter table .*disable trigger/gmi);
  assert.ok(first.sql.indexOf("beta_reset_publication_changed") < first.sql.indexOf("drop trigger on_auth_user_created"));
  assert.equal((first.sql.match(/^from pg_temp.editorlm_reset_releases where capability_id=/gm) ?? []).length, 5);
  assert.ok(first.sql.indexOf("beta_reset_publication_not_preserved") < first.sql.lastIndexOf("commit;"));
  assert.deepEqual(first.manifest.baseline, (await prepareBaseline(root)).manifest);
  });
});

test("one-time reset handoff detects overwrite, tampering and baseline source changes", async () => {
  await fixture(async root => {
    const output = join(root, "reset-handoff");
    const manifest = await writeBetaReset(output, root);
    assert.deepEqual(await checkBetaReset(output, root), manifest);
    await assert.rejects(writeBetaReset(output, root), { code: "EEXIST" });
    const sqlPath = join(output, "accounts-beta-reset.sql"), manifestPath = join(output, "accounts-beta-reset.manifest.json");
    const original = await fs.readFile(sqlPath, "utf8"), originalManifest = await fs.readFile(manifestPath, "utf8");
    await fs.appendFile(sqlPath, "-- modified\n");
    await assert.rejects(checkBetaReset(output, root), /beta_reset_artifact_stale_or_modified/);
    await fs.writeFile(sqlPath, original);
    await fs.appendFile(manifestPath, "\n");
    await assert.rejects(checkBetaReset(output, root), /beta_reset_artifact_stale_or_modified/);
    await fs.writeFile(manifestPath, originalManifest);
    await fs.appendFile(join(root, "gateway/supabase/baseline/001_accounts.sql"), "\n-- new baseline\n");
    await assert.rejects(checkBetaReset(output, root), /beta_reset_artifact_stale_or_modified/);
  });
});
