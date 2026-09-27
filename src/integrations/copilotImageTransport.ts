/** Temporary, owner-approved workaround for Copilot Chat 0.67.0 image-upload 404s.
 * Keep this version-specific: a new Copilot version must be evaluated again.
 * The exact marked block is our ownership receipt; never rewrite user settings.
 */
export const copilotImageUploadSetting = "github.copilot.chat.imageUpload.enabled";
export const copilotImageTransportBlock = '\n  // EditorLM temporary image transport: Copilot Chat 0.67.0\n  "github.copilot.chat.imageUpload.enabled": false,\n';

export function copilotImageTransportEdit(text: string, options: {
  selected: boolean;
  copilotVersion: string | undefined;
  explicitValue: boolean;
  inheritedExplicitValue: boolean;
}): { text: string; changed: boolean } {
  const block = [copilotImageTransportBlock, copilotImageTransportBlock.replace(/\n/g, "\r\n")].find(value => text.includes(value));
  const needed = options.selected && options.copilotVersion === "0.67.0" && !options.inheritedExplicitValue;
  if (block) {
    // Ambiguous/duplicated settings are not ours to repair.
    if (text.split(copilotImageUploadSetting).length !== 2) return { text, changed: false };
    return needed ? { text, changed: false }
      : { text: text.replace(block, ""), changed: true };
  }
  if (!needed || options.explicitValue || text.includes(copilotImageUploadSetting)) return { text, changed: false };
  // Skip JSONC trivia, without reserializing comments, ordering, or unrelated values.
  let offset = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (offset < text.length) {
    if (/\s/.test(text[offset])) { offset++; continue; }
    if (text.startsWith("//", offset)) {
      const end = text.indexOf("\n", offset + 2);
      if (end < 0) return { text, changed: false };
      offset = end + 1; continue;
    }
    if (text.startsWith("/*", offset)) {
      const end = text.indexOf("*/", offset + 2);
      if (end < 0) return { text, changed: false };
      offset = end + 2; continue;
    }
    break;
  }
  if (text[offset] !== "{") return { text, changed: false };
  const insertion = text.includes("\r\n") ? copilotImageTransportBlock.replace(/\n/g, "\r\n") : copilotImageTransportBlock;
  return { text: text.slice(0, offset + 1) + insertion + text.slice(offset + 1), changed: true };
}
