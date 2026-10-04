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
  assert.throws(() => reset.deleteSql("';delete from auth.users;--"), /identity_invalid/);
  assert.match(reset.previewSql, /begin read only/);
});

test("owner reset rehearses rollback, hard-deletes only the pinned identity and refuses administrators", () => {
  const sql = reset.deleteSql(target, true);
  assert.match(sql, /rollback;$/);
  assert.doesNotMatch(sql, /commit;/);
  assert.match(reset.deleteSql(target), /commit;$/);
  for (const guard of ["auth_user_id is distinct from target", "lower(email)='markman.gilad@gmail.com'", "editorlm_admins where account_id=target"]) {
    assert.ok(sql.includes(guard));
  }
  for (const table of ["embedding_requests", "credit_ledger", "editorlm_accounts", "editorlm_admin_audit"]) {
    assert.match(sql, new RegExp(`delete from public\.${table} where (account_)?(id|target_id|account_id)=target`));
  }
  assert.match(sql, /delete from auth\.users where id=target;/);
  assert.doesNotMatch(sql, /delete from public\.(editorlm_admins|capability_releases)/);
  assert.doesNotMatch(sql, /delete from [a-z_.]+;/);
});
