import { validVisualMap } from "./visualSourceContract.js";

/** The extractor follows the presentation's slide list, including hidden slides.
 * Internal part names and PowerPoint's slide IDs are not display numbers. */
export function presentationSlideCount(map: any): number | undefined {
  if (map?.format !== "pptx" || map.schemaVersion !== 5 || !Number.isSafeInteger(map.slideCount) || map.slideCount < 1) return;
  if (map.slides !== undefined && (!Array.isArray(map.slides) || map.slides.length !== map.slideCount
    || map.slides.some((slide: any, index: number) => slide?.unitKind !== "slide" || slide.unitIndex !== index + 1))) return;
  return map.slideCount;
}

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
