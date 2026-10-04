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
const { writeSupportReports, checkSupportReports } =
  createRequire(resolve("package.json"))("./scripts/prepare-support-reports.cjs");

async function fixture(action: (root: string) => Promise<void>): Promise<void> {
  // The historical SQL still publishes five packages. The assembler also checks
  // the separately pinned Copilot envelope as retained inventory, never reset SQL.
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-baseline-"));
  try {
    for (const item of ["gateway/supabase/baseline", "resources/capability-trust.json", ...[...RELEASES, "provider.github-copilot"].map((id: string) => `gateway/skill-service/capability-releases/${id}`)]) {
      await fs.cp(item, join(root, item), { recursive: true });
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

test("support-report handoff refuses overwrite and detects stale or altered deployment files", async () => {
  await fixture(async root => {
    const folder = join(root, "support-handoff");
    const manifest = await writeSupportReports(folder, root);
    assert.equal(manifest.updateId, "support-reports-001");
    assert.deepEqual(await checkSupportReports(folder, root), manifest);
    await assert.rejects(writeSupportReports(folder, root), { code: "EEXIST" });
    const file = join(folder, "support-reports-001.sql"), original = await fs.readFile(file, "utf8");
    assert.match(original, /support_purpose_constraint_changed/);
    await fs.appendFile(file, "-- changed SQL\n");
    await assert.rejects(checkSupportReports(folder, root), /handoff_stale_or_modified/);
    await fs.writeFile(file, original);
    await fs.appendFile(join(root, "gateway/supabase/baseline/016_support_reports.sql"), "\n-- changed source\n");
    await assert.rejects(checkSupportReports(folder, root), /handoff_stale_or_modified/);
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
