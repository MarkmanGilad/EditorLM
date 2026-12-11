import { isDeepStrictEqual } from "node:util";

/** The Apply settings click covers only the signed releases shown in Settings. */
export function matchesDisplayedReleases(displayed: readonly { id: string; version: string }[],
  resolved: readonly { id: string; version: string }[]): boolean {
  if (displayed.length !== resolved.length) return false;
  const known = new Map(displayed.map(release => [release.id, release]));
  return known.size === displayed.length && new Set(resolved.map(release => release.id)).size === resolved.length
    && resolved.every(release => isDeepStrictEqual(known.get(release.id), release));
}
