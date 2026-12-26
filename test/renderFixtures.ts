import * as fs from "node:fs/promises";
import * as path from "node:path";
import { homedir } from "node:os";

// Use the same interpreter as ManagedToolService in a desktop session.
// The standalone runtime is not installed beside a bundled Desktop build.
const bundledPython = process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_PYTHON;
export const renderPython = bundledPython || (process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA!, "EditorLM/runtime/python-3.12.10/Scripts/python.exe")
  : process.platform === "darwin"
    ? path.join(homedir(), "Library/Application Support/EditorLM/runtime/python-3.12.10/bin/python3")
    : path.join(process.env.XDG_DATA_HOME || path.join(homedir(), ".local/share"), "EditorLM/runtime/python-3.12.10/bin/python3"));

export const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0XcAAAAASUVORK5CYII=", "base64");

export async function installRenderFixture(root: string) {
  const destination = path.join(root, ".editorlm/tools");
  await fs.mkdir(destination, { recursive: true });
  for (const file of ["render-source-page.py", "image_rendering.py", "ocr_review_evidence.py", "project_layout.py", "runtime_guard.py", "visual_source_contract.py", "office_renderer.py", "source_state.py"]) {
    await fs.copyFile(path.join("resources/project-shell/tools", file), path.join(destination, file));
  }
}
