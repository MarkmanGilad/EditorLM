import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { createPdfPrintServer } from "./pdfBrowserPrint.js";

const run = promisify(execFile);

// The workbench can report success before the shell has accepted a file URL.
// Ask the OS directly so a missing or broken PDF association reaches the fallback.
export async function openSystemPdf(file: string): Promise<boolean> {
  if (process.platform === "darwin") {
    await run("/usr/bin/open", [file], { timeout: 15_000 });
  } else if (process.platform === "win32" && process.env.EDITORLM_DESKTOP_PYTHON) {
    await run(process.env.EDITORLM_DESKTOP_PYTHON,
      ["-I", "-B", "-S", "-c", "import os, sys; os.startfile(sys.argv[1])", file], { windowsHide: true, timeout: 15_000 });
  } else return false;
  return true;
}

/** External viewers can edit PDFs. Only hand them the original for working documents. */
export class ExternalPdfViewer {
  private readonly cleanups = new Set<() => Promise<void>>();
  private readonly pending = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(
    private readonly openFile: (file: string) => PromiseLike<boolean>,
    private readonly openBrowser: (url: string) => PromiseLike<boolean>,
  ) {}

  async open(root: string, file: string): Promise<void> {
    if (this.disposed) throw new Error("Viewer closed");
    const key = JSON.stringify([root, file]);
    const active = this.pending.get(key);
    if (active) return active;
    const action = this.openOnce(root, file);
    this.pending.set(key, action);
    try { await action; } finally { this.pending.delete(key); }
  }

  private async openOnce(root: string, file: string): Promise<void> {
    const relative = path.relative(root, file);
    const parts = relative.split(path.sep);
    if (!path.isAbsolute(root) || !path.isAbsolute(file) || !relative || path.isAbsolute(relative) || parts[0] === ".." || path.extname(file).toLowerCase() !== ".pdf"
      || (process.platform === "win32" && relative.includes(":"))) {
      throw new Error("Expected a project PDF");
    }
    let useCopy = parts[0] !== "work";
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const info = await fs.lstat(current);
      const last = index === parts.length - 1;
      if (info.isSymbolicLink() || (last ? !info.isFile() : !info.isDirectory())) {
        throw new Error("Expected a regular file without links");
      }
      if (last && info.nlink > 1) useCopy = true;
    }

    // A file extension alone is insufficient for invoking an OS application.
    // Some producers include a short preamble before the PDF header.
    const stream = await fs.open(current, "r");
    try {
      const header = Buffer.alloc(1024);
      const { bytesRead } = await stream.read(header, 0, header.length, 0);
      if (!/%PDF-[0-9]+\.[0-9]+/.test(header.toString("latin1", 0, bytesRead))) {
        throw new Error("Expected PDF data");
      }
    } finally { await stream.close(); }

    let cleanup: (() => Promise<void>) | undefined;
    let opened = false;
    try {
      let target = current;
      if (useCopy) {
        const folder = await fs.mkdtemp(path.join(tmpdir(), "editorlm-pdf-"));
        target = path.join(folder, path.basename(current));
        cleanup = async () => {
          await fs.rm(target, { force: true });
          await fs.rmdir(folder);
        };
        await fs.copyFile(current, target, fs.constants.COPYFILE_EXCL);
        await fs.chmod(target, 0o400);
      }
      if (!this.disposed) opened = await this.openFile(target);
    } catch {
      // A missing file association may reject the request instead of returning false.
    } finally {
      if (cleanup) {
        if (opened) this.expireCopy(cleanup);
        else {
          try { await cleanup(); }
          catch { this.expireCopy(cleanup); }
        }
      }
    }
    if (opened || this.disposed) return;

    // A file: URL would use the same missing association. Serve only this PDF on loopback.
    const endpoint = await createPdfPrintServer(await fs.readFile(current), path.basename(current));
    const close = () => { endpoint.dispose(); return endpoint.closed; };
    this.cleanups.add(close);
    void endpoint.closed.then(() => this.cleanups.delete(close));
    try {
      if (!await this.openBrowser(endpoint.url)) throw new Error("Browser unavailable");
    } catch (error) {
      await close();
      throw error;
    }
  }

  private expireCopy(cleanup: () => Promise<void>): void {
    // Windows readers can lock the copy. Retry while the viewer holds it.
    const stop = () => {
      clearInterval(timer);
      this.cleanups.delete(remove);
    };
    const remove = () => { stop(); return cleanup(); };
    const timer = setInterval(() => void cleanup().then(stop, () => undefined), 5 * 60_000);
    timer.unref();
    this.cleanups.add(remove);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled([...this.pending.values()]);
    await Promise.allSettled([...this.cleanups].map(remove => remove()));
  }
}
