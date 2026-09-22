import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
const reset = createRequire(resolve("package.json"))("./scripts/reset-owner-test-account.cjs");
const target = "77000000-0000-4000-8000-000000000001";

test("owner reset defaults to preview and requires a pinned reviewed UUID and exact email", () => {
  assert.deepEqual(reset.options([]), { mode: "preview" });
  for (const args of [["--apply"], ["--apply", "--account", "bad", "--confirm-email", "markman.gilad@gmail.com"],
    ["--apply", "--account", target, "--confirm-email", "gilad@markman.co.il"],
    ["--apply", "--account", target, "--confirm-email", "other@example.invalid"], ["--preview", "--all"]]) {
    assert.throws(() => reset.options(args), /arguments_invalid/);
  }
  assert.deepEqual(reset.options(["--apply", "--account", target, "--confirm-email", "markman.gilad@gmail.com"]), { mode: "apply", target });
  assert.throws(() => reset.closureSql("';delete from auth.users;--"), /identity_invalid/);
  assert.match(reset.previewSql, /begin read only/);
});

test("owner reset rehearses rollback, keeps accounting history and refuses non-test accounts", () => {
  assert.equal(reset.actionId(target), reset.actionId(target));
  assert.notEqual(reset.actionId(target), reset.actionId("77000000-0000-4000-8000-000000000002"));
  const sql = reset.closureSql(target, true);
  assert.match(sql, /rollback;$/);
  assert.doesNotMatch(sql, /commit;/);
  for (const guard of ["ever_paid", "billing_customer_id", "used_tokens", "reserved_tokens", "editorlm_admins", "editorlm_legal_holds",
    "editorlm_incidents", "editorlm_credit_requests", "editorlm_invites", "signup_free_grant", "auth_user_id is distinct from target"]) assert.ok(sql.includes(guard));
  assert.match(sql, /post_credit\(target,'adjustment',-2000000/);
  assert.doesNotMatch(sql + reset.cleanupSql(target), /delete from (auth\.users|public\.(editorlm_accounts|credit_ledger|editorlm_admins|capability_releases))/);
  assert.match(reset.cleanupSql(target), /auth_deletion_not_verified/);
  assert.match(reset.cleanupSql(target), /auth_user_id is null/);
});
