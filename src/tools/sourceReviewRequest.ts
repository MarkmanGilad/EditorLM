/** Validate routing fields before crossing the bridge; publication validates the version and batch. */
export function reviewSubmissionArguments(args: Record<string, unknown>): Record<string, unknown> {
  const { workspace_root, ...request } = args;
  const fail = (): never => { throw Object.assign(new Error("Invalid review submission: use one page or a visual submission, without mixed fields."), { code: "invalid_review_request", publicMessage: true }); };
  const type = request.item_type === undefined ? "page" : request.item_type;
  if (type !== "page" && type !== "visual" && type !== "proposal") fail();
  const fields = type === "proposal" ? ["version", "status", "item_id", "request_quote", "context_id", "location", "finding"] : type === "page" ? ["version", "item_id", "status", "reviewed_text", "note", "text_origin", "supersedes"]
    : ["version", "location_map_sha256", "element_id", "status", "reviewed_text", "note", "text_origin", "items", "mapping"];
  if (Object.keys(request).some(key => !["source", "item_type", ...fields].includes(key))
    || typeof request.source !== "string" || !request.source.trim()) fail();
  if (type === "page") {
    if (!request.version || typeof request.version !== "object" || Array.isArray(request.version)) fail();
    if (typeof request.item_id !== "string" || !request.item_id.trim()
      || !["confirmed", "corrected", "unresolved"].includes(request.status as string)) fail();
    for (const field of ["reviewed_text", "note", "text_origin"]) {
      if (request[field] !== undefined && (typeof request[field] !== "string" || !(request[field] as string).trim())) fail();
    }
  }
  return request;
}
