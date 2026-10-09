# Dedicated Azure OCR data plane

Implementation on `codex/azure-ocr`; not deployed or ready for production activation.

`Application(database, Azure(endpoint, credential), policy)` is the WSGI entry point. Run behind the existing approved Azure service ingress, with TLS, a 32 MiB request limit, bounded workers, request timeouts and body/header logging disabled. Supply a private persistent SQLite path on a durable volume; run one service instance against that journal. Horizontal replicas with independent journals are unsupported. The service persists opaque account/job identifiers, hashes, page counts, provider operation IDs, settlement receipts and timestamps only. Source bytes/results live in memory in transit, and durably in the personal workspace; never in this journal or the account service.

## Required policy binding (activation dependency)

The constructor requires an authoritative policy; there is no free, test-account or token-balance fallback. Its methods must raise `service.Fault` with a fixed public code on denial or unavailability:

- `authenticate(bearer) -> account_uuid`: validate the token with the account identity authority; never trust decoded client claims.
- `admit(account)`: require active OCR entitlement and recorded acceptance of the published OCR consent version and approved region. This metadata-only check runs before the client uploads document bytes and again before the gateway reads them.
- `reserve(account, job, pages)`: atomically reserve the maximum approved page cost in Billing 11, pinning price/consent versions and ownership. Same job means the same reservation, including after a crash. Account outage denies new spend.
- `capture(account, job, pages)`: atomically settle the existing reservation once, even if called repeatedly. This follows workspace validation, fsync and receipt acknowledgement. Never charge again for polling, geometry reconstruction or retrying acknowledgement.
- `release(account, job)`: idempotently release an unfulfilled reservation, including when it was never created. Provider expenditure and customer charges are different records.

All policy calls carry metadata only. The current repository baseline accounts in embedding tokens; it has no approved OCR page/credit RPC. A real Billing 11 binding, server-side consent records/UI, activation of the approved tariff, the deployment region and provider expenditure/reconciliation accounting remain required. Do not substitute token units, edit existing balances, write a schema migration, accept user-editable metadata as entitlement, or enable this service without that binding. The policy used in tests is synthetic and is not an application default.

## Approved customer tariff — 2026-10-09

The owner approved USD **0.003 per OCR page** (USD 3 per 1,000 pages), deducted from the existing shared credit balance at the general tariff conversion rate. The rate is uniform across languages, administrator-managed, versioned and pinned when reserving a job; future tariff changes do not reprice an existing reservation. This approval neither defines a new credit denomination nor authorizes balance conversion, checkout or deployment.

Charge only OCR-required pages whose usable results have been received and durably saved. Direct text extraction has no OCR charge. Failed work, technical retries, polling, resumption and reuse of saved results have no additional charge. Reconcile uncertain submissions before releasing reservations; record provider expenditure separately. An explicitly requested new recognition run, such as a changed language, is charged anew only after displaying its cost. Initial customer processing/tariff consent covers automatic OCR within the approved scope without a per-document prompt; owner approval does not replace customer consent, entitlement or available balance.

The North Europe public `S0 Read Pages` starting tier was checked against Microsoft's Retail Prices API on 2026-10-09: USD 1.50 per 1K pages. This is not an invoice or approval of the customer deployment region. The [plan's pricing section](../../Docs/Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md) records the source and approval. The real credit binding and the cost display for explicitly requested reruns remain implementation dependencies; the synthetic policy in tests does not enact this tariff.

## Transport and recovery

The extension pins `https://ocr.editorlm.com`; this is a proposed service origin, not a claim of DNS/service deployment. The Azure adapter pins one configured `*.cognitiveservices.azure.com` resource, API `2024-11-30`, model `prebuilt-read`; it never follows redirects or arbitrary operation URLs. Its credential callback supplies one server-only managed-identity bearer or secret-store key header. Production credential acquisition/rotation and service packaging still belong to the separately approved new-environment rollout.

HTTP routes are `POST /v1/jobs/{uuid}/admission`, `PUT /v1/jobs/{uuid}`, `GET /v1/jobs/{uuid}`, and `POST /v1/jobs/{uuid}/ack`. Input page count is independently checked for PDF/TIFF. TIFF frames must satisfy the provider image-dimension bounds. `X-OCR-Locale` is an optional allowlisted single-language hint pinned to the job; absence means automatic multilingual recognition, not English-only OCR. Existing eng/heb/fra aliases and additional verified hints map to Azure locale codes, while explicit `auto` leaves recognition open to all supported languages. Conservative application bounds are 16 pages and 32 MiB per batch; they are not assertions about Azure's maximum service limits. Four outstanding jobs globally/two per account are initial application limits, not throughput measurements. Retries honor a bounded `Retry-After` and exponential backoff; exhausted workspace retries preserve job identity for an explicit retry.

The gateway commits `submitting` before sending the provider POST. A lost response or interrupted submission becomes uncertain; it cannot automatically create another provider operation. Such jobs require an operator reconciliation path before activation. Retention/reconciliation of abandoned reservations and expired jobs, real credit accounting, signed packaging and Linux shutdown/wake acceptance are outstanding. Do not delete the journal to clear a stuck job. An existing saved result can retry settlement without uploading or recognizing again. A slow poll cannot resurrect an acknowledged job. Acknowledgement attempts early deletion of Azure's saved result after local durable delivery.

## Local verification

Use the installed EditorLM document Python runtime (including Pillow, pypdf and pypdfium2), then run `python -X utf8 -m unittest discover -s test -p azure_ocr_test.py -q`, compile with `node node_modules/typescript/bin/tsc -p .`, then run `node --test out/test/azureOcr.test.js out/test/automaticSourceProcessing.test.js out/test/ocrRouteWorker.test.js out/test/sourceOperationRegistry.test.js out/test/sourceProcessingContract.test.js`. Fixtures are synthetic. These checks do not call Azure or validate production billing/authentication/deployment.

The [approved plan](../../Docs/Implementation_Plans/Azure_OCR_Replacement_Plan_HE.md) records the provider decision and activation boundaries. Azure quality superiority is already accepted; no new comparative quality gate is introduced.
