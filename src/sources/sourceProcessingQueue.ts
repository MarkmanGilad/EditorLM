import { assertSourceMigrationReady, projectMigrationReady, recordMigrationHold } from "../project/projectMigrationGate.js";
import { automaticCloudWork } from "../gateway/automaticCloudWork.js";
import type { AutomaticWorkAdmission } from "../core/automaticWorkAdmission.js";
import { hasRecoverableAzureOcr, SourceProcessingDeferred } from "./azureOcrWork.js";
import { observeStableSource, SourceFileUnstableError, maximumSourceStabilityAttempts } from "./sourceFileStability.js";
import { randomUUID } from "node:crypto";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { operationMatchesCurrentRevision, type SourceOperation } from "../shared/sourceOperations.js";
import { readSourceRegistry } from "./sourceRegistry.js";
import { acquireRegisteredSourceOperation, availableExtractionSlots, finishRegisteredSourceOperation, recoverInterruptedSourceOperations } from "./sourceOperationRegistry.js";
import { failQueuedProcessingRequest, enqueueSourceProcessingRequest, registeredProcessingRequest, type SourceProcessingRequest, type SourceProcessingRequestInput } from "./sourceProcessingRequests.js";

// Registry publishing already retries a single rename for about one second.
// A longer sharing violation can outlast it. Retry only a metadata transaction
// after releasing the lock. No provider call or Python worker is in this loop.
async function registryStep<T>(action: () => Promise<T>, finalizing = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await action(); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      // Waiting on a live owner already consumed the full lock timeout.
      if (code === "registry_busy") {
        if (!finalizing || attempt >= 3) throw error;
      } else if (attempt >= 4 || !["EBUSY", "EPERM", "EACCES"].includes(code ?? "")) throw error;
      await new Promise(resolve => setTimeout(resolve, 150 * 2 ** attempt));
    }
  }
}

type SourceWorkMode = "funded" | "recovery";
export type SourceWorker = (source: string, request: SourceProcessingRequest, operation: SourceOperation,
  pathSignal: AbortSignal, ocrSignal: AbortSignal) => Promise<void>;

/** Scheduling only. Registry ownership is authoritative across windows; the
 * local promise chain merely avoids redundant pumps in the same instance. */
export class SourceProcessingQueue {
  private readonly owner = { ownerId: randomUUID(), ownerPid: process.pid };
  private serial: Promise<unknown> = Promise.resolve();
  private nextPump?: Promise<Set<string>>;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private queuedPumps = 0;
  private waitingForFunding = false;
  get hasPendingWork(): boolean {
    return this.workers.size > 0 || !this.waitingForFunding && (this.queuedPumps > 0 || !!this.timer);
  }
  private readonly workers = new Map<AbortController, { source: string; operation: SourceOperation; ocr: AbortController }>();
  private readonly errors = new Set<string>();
  private readonly stabilityAttempts = new Map<string, number>();
  private readonly deferredUntil = new Map<string, number>();
  constructor(private readonly root: string, private readonly run: SourceWorker,
    private readonly report: (error: unknown) => void, private readonly retryMs = 2000,
    private readonly admission: AutomaticWorkAdmission = automaticCloudWork,
    // Recovery is a separate, explicit capability. An ordinary worker must
    // never receive recovery admission just because it ignores a mode argument.
    private readonly recover?: SourceWorker) {}

  async submit(source: string, input: SourceProcessingRequestInput): Promise<{ status: "queued" | "started"; source: string; requestId: string }> {
    await assertSourceMigrationReady(this.root, source);
    if (this.stopped) throw new Error("The local processing queue is stopped.");
    const request = await enqueueSourceProcessingRequest(this.root, source, input);
    const started = await this.wake();
    const record = (await readSourceRegistry(this.root)).sources[source];
    const pending = record && registeredProcessingRequest(record);
    const active = record?.activeOperations?.extraction;
    const running = pending?.id === request.id && pending?.operationId === active?.operationId && !!active;
    return { status: started.has(request.id) || running ? "started" : "queued", source, requestId: request.id };
  }

  /** Resolves after dispatch. Running workers and their final writes may still be active. */
  wake(): Promise<Set<string>> {
    // An explicit wake supersedes a scheduled retry. Keep active workers in
    // the inventory, but do not leave a redundant timer pretending work is
    // pending after the current registry has already been reconciled.
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    // One trailing scan observes all changes made while a scan is in progress.
    if (this.nextPump) return this.nextPump;
    this.queuedPumps++;
    const work = this.serial.then(() => {
      this.nextPump = undefined;
      return this.pump();
    }).finally(() => { this.queuedPumps--; });
    this.nextPump = work;
    this.serial = work.catch(() => undefined);
    return work;
  }

  dispose(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const [worker, { ocr }] of this.workers) {
      worker.abort();
      ocr.abort();
    }
  }

  private schedule(): void {
    // A wake queued during this scan will recheck the registry immediately.
    // Only that trailing scan knows whether a delayed retry is still needed.
    if (this.stopped || this.timer || this.nextPump) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.wake().catch(this.report);
    }, this.retryMs * Math.pow(2, Math.min(3, Math.max(0, ...this.stabilityAttempts.values()) - 1)));
    this.timer.unref();
  }

  private async pump(): Promise<Set<string>> {
    const started = new Set<string>();
    if (this.stopped || !await projectMigrationReady(this.root) || this.stopped) return started;
    await registryStep(() => recoverInterruptedSourceOperations(this.root));
    const registry = await registryStep(() => readSourceRegistry(this.root));
    for (const [controller, { source, operation, ocr }] of this.workers) {
      const current = registry.sources[source] as SourceLifecycle | undefined;
      const version = current?.versions[current.currentVersion];
      if (!current || registry.unresolvedIdentities[source] || current.sourceId !== operation.sourceId
        || current.currentVersion !== operation.versionId || version?.sourceSha256 !== operation.sourceSha256
        || current.activeOperations?.extraction?.operationId !== operation.operationId) {
        // Python publishes by path. An in-flight OCR response belongs to the
        // request directory instead, and must survive a verified rename.
        controller.abort();
        const matches = Object.entries(registry.sources).filter(([, r]) => r.sourceId === operation.sourceId);
        const moved = matches.length === 1 ? matches[0] : undefined;
        if (!moved || registry.unresolvedIdentities[moved[0]] || recordMigrationHold(moved[1])
          || moved[1].activeOperations?.extraction?.operationId !== operation.operationId
          || !operationMatchesCurrentRevision(moved[1] as SourceLifecycle, operation)) ocr.abort();
      }
    }

    const candidates = Object.entries(registry.sources).flatMap(([source, record]) => {
      if (recordMigrationHold(record)) return [];
      const request = registeredProcessingRequest(record);
      return request ? [{ source, record, request }] : [];
    }).sort((a, b) => a.request.requestedAt.localeCompare(b.request.requestedAt) || a.request.id.localeCompare(b.request.id));
    const currentRequests = new Set(candidates.map(candidate => candidate.request.id));
    for (const cache of [this.deferredUntil, this.stabilityAttempts, this.errors])
      for (const id of cache.keys()) if (!currentRequests.has(id)) cache.delete(id);
    let slots = availableExtractionSlots(registry);
    let waiting = false;
    this.waitingForFunding = false;
    for (const { source, record, request } of candidates) {
      if (this.stopped) break;
      if (!slots) { waiting = true; break; }
      const revision = sourceRevision(record as SourceLifecycle);
      if (request.sourceId !== revision.sourceId || request.versionId !== revision.versionId || request.sourceSha256 !== revision.sourceSha256) continue;
      try {
        if (record.activeOperations?.extraction || record.activeOperations?.completion) { waiting = true; continue; }
        if ((this.deferredUntil.get(request.id) ?? 0) > Date.now()) { waiting = true; continue; }
        let mode: SourceWorkMode = "funded";
        if (!this.admission.canStart()) {
          this.waitingForFunding = true; waiting = true;
          if (!this.recover || !await hasRecoverableAzureOcr(this.root, request)) continue;
          mode = "recovery";
        }
        await assertSourceMigrationReady(this.root, source);
        await observeStableSource(this.root, source, request.sourceSha256);
        if (this.stopped) break;
        // Each acquisition rechecks the exact request and revision. A rename,
        // replacement or a second window claiming it during backoff wins.
        const operation = await registryStep(async () => this.stopped ? undefined :
          acquireRegisteredSourceOperation(this.root, source, revision, "extraction", this.owner, request.id));
        if (!operation) { waiting = true; continue; }
        if (this.stopped) {
          await this.finish(operation, undefined, true);
          break;
        }
        // Recheck after async identity/ownership reads. Once admitted, this
        // exact worker keeps its fence until finalization; funding changes do
        // not abort its conversion, OCR result or publication.
        let release: (() => void) | undefined;
        try {
          release = mode === "funded" ? this.admission.begin() : this.admission.beginRecovery?.();
          if (!release && mode === "funded" && this.recover && !this.admission.canStart()
            && await hasRecoverableAzureOcr(this.root, request)) {
            mode = "recovery";
            release = this.admission.beginRecovery?.();
          }
        } catch (error) {
          await this.finish(operation, undefined, true);
          throw error;
        }
        if (!release) {
          await this.finish(operation, undefined, true);
          this.waitingForFunding = true; waiting = true; continue;
        }
        this.errors.delete(request.id);
        this.stabilityAttempts.delete(request.id);
        this.deferredUntil.delete(request.id);
        started.add(request.id);
        slots--;
        void this.execute(source, request, operation, release, mode);
      } catch (error) {
        if (error instanceof SourceFileUnstableError) {
          const attempts = (this.stabilityAttempts.get(request.id) ?? 0) + 1;
          this.stabilityAttempts.set(request.id, attempts);
          if (attempts < maximumSourceStabilityAttempts) { waiting = true; continue; }
          await failQueuedProcessingRequest(this.root, source, request, error.message);
          this.stabilityAttempts.delete(request.id);
        }
        if (!this.errors.has(request.id)) { this.errors.add(request.id); this.report(error); }
        // Changed/locked files await registration or another explicit wake;
        // do not poll a permanent validation error indefinitely.
      }
    }
    if (waiting) this.schedule();
    return started;
  }

  private async finish(operation: SourceOperation, failure: string | undefined, deferred: boolean, failureCode?: string): Promise<void> {
    // Retry only the idempotent, operation-fenced final write. Rerunning the
    // worker here could repeat OCR calls that were already paid for.
    await registryStep(() =>
      finishRegisteredSourceOperation(this.root, "extraction", operation, failure, deferred, failureCode), true);
  }

  private async execute(source: string, request: SourceProcessingRequest, operation: SourceOperation, release: () => void, mode: SourceWorkMode): Promise<void> {
    let failure: string | undefined;
    let failureCode: string | undefined;
    let deferred = false;
    const controller = new AbortController();
    const ocr = new AbortController();
    this.workers.set(controller, { source, operation, ocr });
    try {
      const worker = mode === "recovery" ? this.recover : this.run;
      if (!worker) throw new Error("source_recovery_worker_required");
      await worker(source, request, operation, controller.signal, ocr.signal);
    }
    catch (error) {
      if (error instanceof SourceProcessingDeferred && Number.isFinite(error.retryAt)) {
        deferred = true;
        this.deferredUntil.set(request.id, Math.max(Date.now() + this.retryMs, error.retryAt));
      } else {
        failure = error instanceof Error ? error.message : String(error);
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === "string" && /^[a-z][a-z0-9_]{1,79}$/.test(code)) failureCode = code;
      }
    }
    try {
      await this.finish(operation, controller.signal.aborted ? undefined : failure, controller.signal.aborted || deferred, failureCode);
    } catch (error) { this.report(error); }
    finally { this.workers.delete(controller); release(); }
    if (!this.stopped) void this.wake().catch(this.report);
  }
}
