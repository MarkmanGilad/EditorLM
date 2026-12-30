const names = { type: "array", minItems: 1, maxItems: 100, uniqueItems: true,
  items: { type: "string", minLength: 1, maxLength: 120 }, description: "Exact tag names or IDs from editorlm_list_tags." };
const ids = { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: { type: "string", format: "uuid" } };
const paging = {
  limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum records per page. The response budget can reduce it." },
  cursor: { type: "string", minLength: 66, maxLength: 100, description: "Repeat with all original filters unchanged." },
};

export const tagListProperties = {
  ...paging,
  prefix: { type: "string", minLength: 1, maxLength: 120, description: "Prefix, ignoring Hebrew niqqud and case." },
};
export const taggedProperties = {
  ...paging,
  scope: { type: "string", enum: ["documents", "passages"] },
  document_tags: names,
  document_match: { type: "string", enum: ["any", "all"] },
  passage_tags: names,
  passage_match: { type: "string", enum: ["any", "all"] },
  document_ids: ids,
  passage_ids: ids,
  contains: { type: "string", minLength: 1, maxLength: 512, description: "Literal words within a saved content unit." },
  all_tagged: { type: "boolean", description: "Only for an explicit request for all directly tagged items. Excludes untagged highlights." },
  highlights_only: { type: "boolean", description: "Passages only. Use only for an explicit request for saved highlights without a tag." },
  include_notes: { type: "boolean", description: "Only when the user explicitly requests private notes." },
  include_agent_additions: { type: "boolean", description: "Only for explicitly requested agent descriptions or alternative results." },
};
export type TagOperation = "list_tags" | "find_tagged";
export interface TagQuery {
  prefix?: string;
  scope?: "documents" | "passages";
  document_tags?: string[];
  document_match?: "any" | "all";
  passage_tags?: string[];
  passage_match?: "any" | "all";
  document_ids?: string[];
  passage_ids?: string[];
  contains?: string;
  all_tagged?: boolean;
  highlights_only?: boolean;
  include_notes?: boolean;
  include_agent_additions?: boolean;
  limit?: number;
  cursor?: string;
}
