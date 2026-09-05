# Fresh Accounts Database Deployment

Status: hosted replacement verified after owner execution: both exact receipts,
empty accounts, removed invitations, preserved signed packages and disabled beta
defaults all passed. **Do not rerun the reset.** The owner confirmed the reported missing-temp-
table error was a paste error. This procedure is for the owner's
pre-distribution, disposable database only; it is not a customer migration.

## Deployment artifact

`scripts/prepare-accounts-baseline.cjs` combines these inputs into one transaction:

- All eight ordered SQL modules under `gateway/supabase/baseline/`.
- The five existing signed capability releases at version `1.4.0`: core, Codex,
  Claude Code, medical expertise and French OCR. The client version is separate.
- Fresh-install guards, disabled-signup checks and a private installation receipt.

The existing publication verifier checks trusted Ed25519 signatures and every
asset's size/hash. The assembler refuses omitted/new modules, unreviewed package
versions and package-path/identity mismatches. It does not re-sign or change the
immutable packages. English/Hebrew OCR remain core-included, not new separate
published packages.

From the repository root, choose a **new** output directory whose parent exists:

```powershell
npm.cmd run prepare:accounts-baseline -- .test-runtime/accounts-deployment-20260905
node scripts/prepare-accounts-baseline.cjs --check .test-runtime/accounts-deployment-20260905
```

The first command compiles the verifier and creates `accounts-baseline.sql` and
`accounts-baseline.manifest.json`. It refuses an existing output directory. The
second command recomputes signatures, asset hashes, source fingerprints and SQL
bytes; stale or edited artifacts fail. No connection, password, API key or
deployment occurs in either command. Generated artifacts stay outside client
packages; do not mistake a generated file for a release/deployment result.

The manifest records canonical-LF module hashes, generator hashes, trusted-key
configuration hash, signed-release identities and final SQL SHA-256. The private
`editorlm_private.baseline_installation` receipt stores the source fingerprint
and installation time. The receipt is service configuration, not a user record.

## Before touching the hosted database

1. Verify that no tester has received the installer or created an account. Stop
   signup/dispatch and reconcile any existing work before an approved reset.
2. Inventory the exact application objects, Auth user count, migration records,
   runtime roles and published capability identities/statuses. Compare the five
   hosted signed envelopes with this handoff. Do not re-publish a withdrawn
   package as active merely because its files exist locally.
   `scripts/accounts-deployment-inventory.sql` is the first read-only inventory:
   run its single SELECT statement in the correct project's SQL Editor. It reports
   Auth count, application relation/function names, Auth triggers and the presence
   or absence of a migration-history table, without user records or secrets.
   Dashboard-applied SQL need not create that table; absence is not a failed
   installation. It does not replace the remaining migration-version,
   role, pending-request and signed-release checks or authorize a teardown.
   The owner's 2026-09-05 result confirms zero Auth users, eleven old application
   tables, twelve old public functions and the old account-creation Auth trigger.
   No `editorlm*` schema or migration-history table was reported. This confirms
   the old schema remains; it does not establish that its tables contain no data.
   For this confirmed old schema, run the complete read-only
   `scripts/accounts-legacy-data-check.sql` next. It returns row counts, pending
   request-state counts/reservations, allowlisted configuration, catalog statuses,
   application enum/domain names and EditorLM role metadata. Each signed release
   includes a SHA-256 of PostgreSQL's JSONB representation of the entire envelope;
   compare it using the same SQL expression against the verified local baseline,
   not against the package payload hash or the assembler's JSON serialization
   hash. Preserve publication/revocation timestamps and honor inactive/withdrawn
   releases. These observations are a snapshot, not a dispatch/signup freeze.
   The owner's follow-up confirms zero accounts/requests/reservations, three old
   invitations, seven active catalog entries and five published `1.4.0` releases.
   All five whole-envelope fingerprints match the local baseline; the comparison
   and original publication timestamp are recorded in
   [Execution Evidence](04_Execution_Evidence.md#complete-hosted-data-inventory-and-publication-comparison--2026-09-05).
   The replacement wrapper below preserves that original timestamp, not the
   ordinary fresh assembler's insertion-time default. The owner explicitly
   approved discarding the three invitations and replacing the old structure
   on 2026-09-05. The wrapper repeats the checks under transaction locks.
3. Preserve provider-owned Auth/Storage schemas, unrelated objects and signed
   release evidence. Review a separate, exact-target teardown with the owner.
   This assembler deliberately contains **no drop/reset/teardown command**.
4. Obtain the required action-time approval for the actual hosted deletion and
   coordinated rollout. An empty Auth dashboard alone does not prove the old
   application tables are gone. Never run the historical migration chain on the
   fresh baseline or replay the unconditional one-million allowance assignment.
5. Review the generated SQL and rerun `--check` immediately before applying it.
   Confirm the Supabase project and operator connection; keep credentials out
   of the SQL file, repository and chat.

## Apply and verify

Run the **whole** SQL file in one operator session with stop-on-error behaviour.
Do not select fragments, omit the initial `begin`, or commit individual modules.

The transaction:

- Serializes concurrent installation attempts and locks Auth writes during the
  empty-user check and installation.
- Refuses any Auth user, pre-existing EditorLM private/web schema or non-extension
  application object in `public`. It also rejects a pre-existing account-web
  group with elevated role attributes, role memberships or Auth table access.
- Creates all modules and inserts the verified capability publications together.
- Checks zero accounts/admins/ledger entries, the 2M signup grant, disabled
  signup/grants/checkout, and disabled daily/weekly caps. No admin is assigned.
- Writes the private receipt and requests a PostgREST schema reload on commit.

An error rolls the entire installation back, including newly created triggers
and publications. A second run refuses the installed schema; it does not reset
flags, balances, release status or the receipt. If a connection outcome is
uncertain, inspect the receipt and objects before doing anything else. Do not
blindly rerun or delete an apparently partial installation.

After commit, compare the receipt's `source_sha256` with the manifest, verify the
five signed envelopes and flag values, and test the restricted-role RPCs through
the hosted API. The local database and real GoTrue/PostgREST suites execute this
same assembler, rather than a separate module-loading path.

## Approved one-time replacement of the inspected old beta

Use `scripts/prepare-accounts-beta-reset.cjs` only for the inspected, undistributed
EditorLM database in Supabase project `kggaqypblwbpttlovtns`. This is a separate
one-time wrapper, not an upgrade path for customer data. The ordinary fresh
assembler above still refuses an existing application schema.

`npm run prepare:accounts-reset -- NEW_DIRECTORY` creates
`accounts-beta-reset.sql` and its manifest in a new directory. Recheck with
`node scripts/prepare-accounts-beta-reset.cjs --check NEW_DIRECTORY` immediately
before execution. Neither command connects to a database. Existing outputs are
not overwritten. Changes to the baseline, signatures, assets, generator or SQL
invalidate the check.

The wrapper:

- Locks Auth writes and all eleven old application tables. Requires zero Auth
  users and empty account/request/entitlement/rate-limit tables; exactly three
  invitations; the inspected configuration, table/function/type/trigger inventory
  and seven active catalog entries. Unexpected state stops the transaction.
- Compares all five release identities, statuses, full signed envelopes, original
  timestamps and PostgreSQL JSONB hashes with the verified inventory. Revoked,
  restricted, missing, extra or changed packages are never silently republished.
- Keeps only those verified public release rows in transaction-local temporary
  tables. Drops the exact old application objects and application-owned signup
  trigger; never drops a provider schema or uses cascading teardown. Unrelated
  dependent objects cause refusal, not deletion. Old invitations are discarded.
- Applies the same eight baseline modules and checks. Inserts the preserved
  release rows with their original timestamps. Leaves signup/grants/checkout
  disabled, daily/weekly caps NULL and the future verified-signup grant at 2M.
  It creates no account or administrator and does not alter SMTP settings.
- Stores a separate private replacement receipt, checks publication preservation,
  commits once, and then returns a small `editorlm_beta_replaced` result. A late
  failure rolls the old data and schema back. Replay refuses the new schema.

The tested, checked handoff is
`.test-runtime/accounts-beta-reset-20260905-final/accounts-beta-reset.sql`:

- Source SHA-256: `5b06e2583efde789112e4d3c083d066969aad9be6cea6a5ee7e0bcd048cd4612`.
- SQL SHA-256: `54d5ff620af388cc3c056c4a6edfcf1fc292dceed27ea07c91996fa5d8a28cfc`.
- Underlying baseline source:
  `c9cc3290a82636ba2d5d518616ac3a89b9f86156add2c64aa820027088ea617a`.

Browser control timed out before any agent-hosted action; the owner ran the SQL.
After a reported missing temporary table, the read-only
`scripts/accounts-reset-state-check.sql` showed PostgreSQL 17.6, zero Auth users,
18 public tables, the new account-identity column, both signup/confirmation
triggers and both installation receipts. The owner subsequently identified the
error as a paste error. Do not repeat the destructive handoff.

The owner ran `scripts/accounts-reset-verification.sql`. It compares the two exact
receipt fingerprints, checks zero accounts/requests/ledger/admins, discarded
invitations, all five original signed envelopes/statuses/timestamps, private
receipt permissions and disabled activation/caps with the 2M grant setting.
The returned status is `verified` and every check is true. This proves the named
cutover checks, not subsequent hosting, SMTP delivery or signup activation.

Verification: `npm run test:accounts-reset` passed **22 real PostgreSQL checks**,
including exact old-schema execution, full late-failure rollback, unexpected
state/dependency refusal, concurrent attempts, immutable metadata preservation,
provider-schema sentinels, private receipts and the two actual diagnostic queries.
The latest rehearsal sends the entire reset as one database query as well as
having the earlier per-statement psql coverage. All **10 assembler tests** and
TypeScript compilation passed. These tests remain separate from hosted evidence.

## Coordinated activation still required

### Supabase account-web configuration

The initial 2026-09-05 screenshots showed the old Site URL and sole general
redirect `vscode://editorlm.editorlm/auth-callback`. After the new account host
and certificate-checked HTTPS endpoint were verified, the owner changed Site URL
to `https://app.editorlm.com` and added the exact general redirect
`https://app.editorlm.com/auth/complete`; a screenshot confirms both saved values.
The owner then confirmed removing the obsolete general VS Code redirect. This
removal is owner-reported, not independently re-inspected. No distributed older
client requires that entry. Signup/grants remain subject to the activation gate.

Initial read-only inspection found OAuth Server disabled and no apps. The owner then
enabled it; a subsequent screenshot confirms **enabled**, **Save changes disabled**
and **dynamic registration off**, with authorization path `/oauth/consent`.
No setting or key was changed by the agent. A recovered read-only inspection
confirmed an empty, unfiltered OAuth Apps list and opened the creation form.
The owner subsequently reported completing client creation. Treat that as owner
confirmation, not independent verification of saved settings or credential placement.
Do not create another client; verify the existing configuration without exposing
its secret when preparing the account service.
Do not change the live Site URL before the account web service and HTTPS domain
are deployed. Keep signup and grants disabled during preparation.

Required configuration for the owner-created **Confidential** client **EditorLM Account**:

- In the observed creation form, leave **Public Client** off; this selects the
  confidential client. Leave the optional logo empty. No additional public-client
  registration is needed for the desktop: the confidential credentials are used
  only by the account server.
- Exact client redirect URI: `https://app.editorlm.com/auth/browser-complete`.
- Token authentication: the default `client_secret_basic`; do not select
  `client_secret_post`. Both code exchange and refresh use Basic authentication
  with form-encoded grants. The client credentials are never included in URLs,
  browser pages or the desktop extension.
- Store the one-time client secret privately, then enter it directly into Render's
  `EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET`; the ID belongs in
  `EDITORLM_ACCOUNT_OAUTH_CLIENT_ID`. Neither belongs in chat or a screenshot.
- The service requests `email profile`, not `openid`. No JWT signing-key change
  is required for the chosen flow. Dynamic OAuth registration stays disabled.

Keep Site URL `https://app.editorlm.com`, OAuth authorization path `/oauth/consent`,
and the exact general Auth redirect `https://app.editorlm.com/auth/complete`.
The adapter adds its generated
state query parameter; the real GoTrue test covers its preservation on the Site
URL's host. Verify this full email PKCE callback again in the hosted pilot.
The OAuth client redirect above is a separate exact registration. Do not add a
broad wildcard domain or path.
The obsolete general VS Code callback has been removed by the owner during
pre-distribution setup; do not re-add it to work around a failed new-flow test.

The fixed OAuth URLs are validated and consumed by the server-side, desktop-
approved browser handoff. EditorLM is not exposing a general third-party OAuth
consent product. Supabase currently labels OAuth Server beta and free during
beta; this does not guarantee future pricing or stability. See the
[official setup and client-authentication contract](https://supabase.com/docs/guides/auth/oauth-server/getting-started).

### Rollout verification

Update, 2026-09-05: all three services are deployed, and the owner separately
approved first signup/2M-grant activation. The tested operator-only
`scripts/accounts-enable-beta-signup.sql` ran successfully and its permanent
receipt was verified. Do not replay it or the reset. Checkout and daily/weekly
caps stay off; first verified signup/admin and hosted/native acceptance remain.
See [Beta Operations](06_Beta_Operations.md#first-beta-activation--completed-once).

The database artifact does not configure SMTP, create an OAuth client, install
server credentials, deploy account/skill/Edge services, bootstrap the owner or
enable signup. Complete those separately with the approved permissions and
[beta operating controls](06_Beta_Operations.md). Then verify fresh signup,
exactly one 2M grant, Windows/browser return paths, optional-package access,
manual replenishment, real email delivery and a small approved embedding call.

Latest independent public checks, 2026-09-05: both tested public DNS resolvers
return the approved account-service CNAME, and canonical-host HTTPS health passes
with ordinary certificate validation. This machine's default resolver now returns
the expected CNAME and an ordinary HTTPS health request also passes, without an
address override. The owner refreshed the Render domain row and reports
**Verified**. The later owner-approved managed deployment is Live at `558c1a4`;
health now returns the expected `skillCatalogRevision: "25"` and dataset `1.0.0`.
Edge version 13 is active with JWT verification preserved. The automated
controller remains disabled pending its own authenticated acceptance and setup;
successful public health is not proof of that acceptance.

Do not distribute the Accounts installer or mark the goal ready from local SQL
tests alone. Backup/restore arrangements must be settled before the first
distributed installer; payments and macOS remain deferred.
