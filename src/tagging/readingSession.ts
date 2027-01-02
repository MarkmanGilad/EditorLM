import type * as vscode from "vscode";
import { isLocale, onInterfaceLocaleChanged } from "../ui/interfaceLocale.js";
import type { ReadingPort } from "./viewerPorts.js";
import type { ViewerHooks, ViewerSnapshot } from "./viewerContract.js";
import { Projection, currentMarks, matchSelection, maxGroupSize, maxPageItems, pdfUnits, physicalPage, unitLocations, wordLocations,
  type DrawGroup, type Paint, type Part, type WordLocation, type WordPosition } from "./viewerMapping.js";
import { retainedWords, type ScanWord } from "./viewerScan.js";

type ViewPage = {
  request: number;
  projections: Map<string, Projection>;
  marks: Set<string>;
  first: Set<string>;
};
type Paper = {
  snapshot: ViewerSnapshot;
  units: ReturnType<typeof unitLocations>;
  marks: ReturnType<typeof currentMarks>;
  firstById: Map<string, number>;
  pdf: ReturnType<typeof pdfUnits>;
  word: Map<string, WordLocation>;
  pages: Map<number, ViewPage>;
  connected: boolean;
};
export interface Destination {
  id: string;
  serial: number;
  accepts?(snapshot: ViewerSnapshot): boolean;
  finish(ok: boolean): void;
}
function number(n: number): boolean { return Number.isSafeInteger(n) && n > 0 && n <= 1000000; }

/** One host-side session per webview. Messages never choose a project, path, saved
 * quote, color or canonical offset. The instance belongs to a particular iframe.
 * The generation changes when the source, annotations or workspace change. */
export class ReadingSession implements vscode.Disposable {
  private generation = 0;
  private instance = "";
  private announcedLanguage = "";
  private readonly retired = new Set<string>();
  private retried?: number;
  private paper?: Paper;
  private disposed = false;
  private saving = false;
  private busy = false;
  private dirty = false;
  private drawing = new Map<number, number>();
  private subscriptions: vscode.Disposable[] = [];
  private readonly pdf: boolean;

  constructor(
    readonly port: ReadingPort,
    private readonly hooks: ViewerHooks,
    private readonly locale: () => string,
    private readonly trusted: () => boolean,
    private readonly destination: () => Destination | undefined,
    close: () => void,
    private readonly onError: () => void
  ) {
    this.pdf = /\.pdf$/i.test(port.uri.path);
    this.subscriptions.push(
      onInterfaceLocaleChanged(() => {
        if (this.paper?.connected && this.port.visible && this.trusted()) void this.sendLanguage();
      }),
      port.onMessage(packet => { void this.receive(packet).catch(() => { if (!this.disposed) this.onError(); }); }),
      port.onVisible(() => {
        // A hidden webview may drop the binding reply or lose its DOM. Invalidate
        // in-flight work while hidden, and only read again after returning.
        if (!port.visible || this.dirty && this.instance) this.refresh();
        else if (!this.instance) void this.send("discover");
        else if (this.destination()) this.navigate();
      }),
      port.onClose(() => { this.dispose(); close(); })
    );
    void this.send("discover");
  }

  private async send(action: string, fields?: object): Promise<boolean> {
    if (this.disposed) return false;
    try { return await this.port.send({ action, instance: this.instance, gen: this.generation, ...fields }); }
    catch { return false; } // The editor may have been closed, or replaced its iframe.
  }

  private async sendLanguage(initial = false) {
    const value = this.locale();
    const language = isLocale(value) ? value : "en";
    if (!initial && language === this.announcedLanguage) return;
    this.announcedLanguage = language;
    await this.send("begin", { language });
  }

  dispose() {
    if (this.disposed) return;
    this.generation++;
    if (this.instance) void this.send("clear");
    this.disposed = true;
    this.paper = undefined;
    this.drawing.clear();
    for (const d of this.subscriptions.splice(0)) d.dispose();
  }

  refresh() {
    if (this.disposed) return;
    this.generation++;
    this.dirty = true;
    this.paper = undefined;
    this.drawing.clear();
    if (!this.port.visible || !this.instance) return;
    void this.send("clear");
    if (!this.busy) void this.synchronize().catch(() => { if (!this.disposed) this.onError(); });
  }

  private async synchronize() {
    this.busy = true;
    try {
      while (this.dirty && this.port.visible && !this.disposed) {
        this.dirty = false;
        const gen = this.generation;
        const snapshot = this.trusted() ? await this.hooks.snapshot(this.port.uri).catch(() => undefined) : undefined;
        if (this.disposed || this.generation !== gen) continue;
        if (!snapshot || !this.trusted()) {
          this.destination()?.finish(false);
          await this.send("inactive");
          continue;
        }
        const units = unitLocations(snapshot.canonical);
        const marks = currentMarks(snapshot).sort((a, b) => a.start - b.start);
        const firstById = new Map<string, number>();
        for (const m of marks) if (!firstById.has(m.id)) firstById.set(m.id, m.start);
        this.paper = { snapshot, units, marks, firstById, pdf: pdfUnits(units),
          word: new Map(), pages: new Map(), connected: false };
        await this.sendLanguage(true);
      }
    } finally { this.busy = false; }
  }

  async tagActive() {
    if (this.disposed || !this.port.active || !this.trusted()) return false;
    if (this.paper?.connected && await this.send("collect")) return true;
    if (this.port.active && !this.disposed) await this.hooks.openText(this.port.uri);
    return true;
  }

  navigate() {
    const destination = this.destination(), paper = this.paper;
    if (!destination || !paper?.connected || !this.port.visible) return;
    if (destination.accepts && !destination.accepts(paper.snapshot)) {
      if (this.retried === destination.serial) return destination.finish(false);
      this.retried = destination.serial;
      return this.refresh();
    }
    const mark = paper.marks.find(m => m.id === destination.id);
    if (!mark) return destination.finish(false);
    const unit = paper.units.find(u => u.start <= mark.start && mark.start < u.end);
    if (!unit) return destination.finish(false);
    const word = this.pdf ? undefined : [...paper.word].find(([, w]) => w.unit === unit);
    const page = this.pdf ? physicalPage(unit) : word?.[1].page;
    if (!page || (this.pdf && paper.pdf.get(page) !== unit)) return destination.finish(false);
    void this.send("go", { page, key: word?.[0], id: mark.id, serial: destination.serial });
  }

  private async receive(m: any) {
    if (this.disposed || !m || typeof m !== "object" || !this.trusted()) return;
    if (m.action === "ready" && typeof m.instance === "string" && /^[a-z0-9-]{8,80}$/i.test(m.instance)) {
      if (this.instance === m.instance || this.retired.has(m.instance)) return;
      if (this.instance) this.retired.add(this.instance);
      if (this.retired.size > 16) this.retired.delete(this.retired.values().next().value!);
      // An existing iframe may have survived the old host's disposal.
      if (number(m.gen)) this.generation = Math.max(this.generation, m.gen);
      this.instance = m.instance;
      this.refresh();
      return;
    }
    if (!this.instance || m.instance !== this.instance || m.gen !== this.generation || !this.port.visible) return;
    const paper = this.paper;
    if (!paper) return;
    if (m.action === "bound" && !paper.connected) {
      if (m.sha256 !== paper.snapshot.canonical.version.sourceSha256) {
        this.paper = undefined;
        this.destination()?.finish(false);
        await this.send("inactive");
        return;
      }
      if (!this.pdf) paper.word = wordLocations(paper.units, m.positions as WordPosition[]);
      paper.connected = true;
      await this.send("render", { hasMarks: paper.marks.length > 0 });
      if (this.paper === paper) await this.sendLanguage(); // The language may have changed during binding.
      if (this.paper === paper) this.navigate();
      return;
    }
    if (!paper.connected) return;
    if (m.action === "page") {
      await this.draw(paper, m.page, m.request, m.groups, m.width, m.height);
      return;
    }
    if (m.action === "unload" && number(m.page)) {
      if (paper.pages.get(m.page)?.request === m.request) paper.pages.delete(m.page);
      if (this.drawing.get(m.page) === m.request) this.drawing.delete(m.page);
      return;
    }
    if (m.action === "arrived") {
      const dest = this.destination();
      if (dest && m.serial === dest.serial && m.id === dest.id) {
        const page = paper.pages.get(m.page);
        dest.finish(m.shown === true && !!page?.first.has(m.id) && page.request === m.request);
      }
      return;
    }
    if (!this.port.active || this.saving) return;
    if (m.action === "details") {
      if (paper.pages.get(m.page)?.marks.has(m.id)) await this.hooks.details(m.id);
      return;
    }
    if (m.action === "text") {
      await this.hooks.openText(this.port.uri, this.pdf && number(m.page) ? m.page : undefined);
      return;
    }
    if (m.action !== "tag") return;
    const parts: Array<Part & { request: number }> = m.parts;
    const selection = Array.isArray(parts) && parts.length <= 512 && parts.every(p => p && number(p.request)
      && paper.pages.get(p.page)?.request === p.request) ? matchSelection(paper.snapshot, parts,
        (page, key) => paper.pages.get(page)?.projections.get(key)) : undefined;
    if (!selection) {
      await this.send("unmapped", { page: number(m.page) ? m.page : undefined });
      return;
    }
    this.saving = true;
    // A file can be reopened at the same URI while the native picker is open.
    // A new iframe, page render or source refresh must invalidate that old choice.
    const isCurrent = () => !this.disposed && this.trusted() && this.port.visible && this.port.active &&
      this.paper === paper && parts.every(p => paper.pages.get(p.page)?.request === p.request);
    try { await this.hooks.tag(selection, isCurrent); }
    finally { this.saving = false; }
  }

  private async draw(paper: Paper, page: number, request: number, groups: DrawGroup[], width: number, height: number) {
    if (!number(page) || !number(request) || !Array.isArray(groups) || groups.length > maxPageItems
      || (!this.drawing.has(page) && this.drawing.size >= 16)) return;
    const oldRequest = this.drawing.get(page) ?? paper.pages.get(page)?.request ?? 0;
    if (request <= oldRequest) return;
    this.drawing.set(page, request);
    paper.pages.delete(page);
    try {
      const record: ViewPage = { request, projections: new Map(), marks: new Set(), first: new Set() };
      const result: Array<{ key: string; marks: Paint[] }> = [];
      let scan: ScanWord[] | undefined, pending = false;
      let total = 0;
      const unit = this.pdf ? paper.pdf.get(page) : undefined;
      for (const group of groups) {
        if (typeof group?.key !== "string" || typeof group.text !== "string" ||
          (total += group.text.length) > 2 * maxGroupSize || record.projections.has(group.key)) return;
        const block = this.pdf ? group.key === "pdf" ? unit : undefined : paper.word.get(group.key)?.unit;
        if (block) {
          const projection = Projection.create(block, group);
          if (projection) record.projections.set(group.key, projection);
        }
      }
      if (unit && !record.projections.size && groups.length === 0) {
        const layer = await retainedWords(paper.snapshot, unit, width, height);
        if (layer) {
          record.projections.set("scan", layer.projection);
          scan = layer.words;
          pending = layer.pending;
        }
      }
      if (this.paper !== paper || this.drawing.get(page) !== request || !this.trusted()) return;
      for (const [key, projection] of record.projections) {
        const marks: Paint[] = [];
        for (const m of paper.marks) {
          const paint = projection.paint(m);
          if (!paint) continue;
          record.marks.add(m.id);
          paint.first = paint.first && paper.firstById.get(m.id) === m.start;
          if (paint.first) record.first.add(m.id);
          marks.push(paint);
        }
        result.push({ key, marks });
      }
      paper.pages.set(page, record);
      while (paper.pages.size > 24) paper.pages.delete(paper.pages.keys().next().value!);
      await this.send("paint", { page, request, groups: result, scan, pending });
    } finally {
      if (this.drawing.get(page) === request) this.drawing.delete(page);
    }
  }
}
