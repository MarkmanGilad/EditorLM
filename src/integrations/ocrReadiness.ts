import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { requireContract } from "../capabilities/contracts.js";

/** Test the private engine using argv only; never use a shell or modify PATH. */
export async function verifyOcrLanguage(command: string, tessdata: string, language: string): Promise<void> {
  requireContract(/^[a-z]{3}(?:_[a-z]{3,8})?$/.test(language), "ocr_languages_invalid");
  let stdout: string;
  try {
    ({ stdout } = await promisify(execFile)(command, ["--tessdata-dir", tessdata, "--list-langs"], { encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 }));
  } catch { requireContract(false, "ocr_runtime_unavailable"); }
  const available = new Set(stdout.split(/\r?\n/).map(line => line.trim()));
  requireContract(available.has(language) && available.has("osd"), "ocr_language_unrecognized");
}
