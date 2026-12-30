// Local project data, never a shell update, registration input or corpus job.
export const tagLock = ".editorlm/.tagging-write.lock";
export function tagStoragePath(relative: string) {
  return /^\.editorlm\/(?:tagging\.sqlite(?:$|[-.])|tagging-backups(?:\/|$)|\.new-tags-|\.tagging-write\.lock(?:\.|$))/i.test(relative.replace(/\\/g, "/"));
}
