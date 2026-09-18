import { validVisualMap } from "./visualSourceContract.js";

export function validPageBounds(map: {schemaVersion?: number; format?: string; pageCount?: unknown; entries?: any[]}): boolean {
  if (map.schemaVersion === 7) return validVisualMap(map);
  if (map.schemaVersion === 5 || map.schemaVersion === 6) return validVisualMap(map);
  if (![1, 2, 3, 4].includes(map.schemaVersion ?? 0) || !Array.isArray(map.entries)) return false;
  const paginated = map.format === "pdf" || map.format === "image";
  if (map.schemaVersion === 4 && paginated && map.pageCount === undefined) return false;
  if (map.pageCount === undefined) return true;
  if (!Number.isSafeInteger(map.pageCount) || Number(map.pageCount) < 1) return false;
  return map.entries.every(e => {
    const match = /^page\[(\d+)\]$/.exec(e.sourceLocation);
    return !match || (Number(match[1]) >= 1 && Number(match[1]) <= Number(map.pageCount));
  });
}
