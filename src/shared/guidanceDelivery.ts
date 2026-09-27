import { createHash } from "node:crypto";
import type { SkillGatewayResult, SkillReferenceGatewayResult } from "../gateway/skillGatewayClient.js";
import type { ProjectWorkflowGatewayResult } from "../gateway/projectWorkflowGatewayClient.js";

export const workflowCharacterLimit = 9_500;
export const guidanceLineLimit = 2_000;
export const guidanceCodeModeHint = " In Code Mode emit block.text from each text content block; do not print the result object.";

export function checkGuidanceText(text: string, workflow = false): string {
  if (workflow && text.length > workflowCharacterLimit) throw new Error("project_workflow_too_large");
  if (text.split(/\r?\n/).some(line => line.length > guidanceLineLimit)) throw new Error("guidance_line_too_long");
  return text;
}
function verifiedBody(value: { body: string; sha256: string }): string {
  if (!value.body || createHash("sha256").update(value.body, "utf8").digest("hex") !== value.sha256) throw new Error("guidance_digest_invalid");
  return value.body;
}
export function skillText(skill: SkillGatewayResult, native = false): string {
  if (!/^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(skill.version)) throw new Error("invalid_skill_identity");
  const body = verifiedBody(skill);
  return checkGuidanceText(`EditorLM skill: ${skill.name}; version: ${skill.version}. This version replaces any earlier version of this skill. Use this version with get_skill_reference.\n\n${native ? body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "") : body}`);
}
export function workflowText(workflow: ProjectWorkflowGatewayResult): string {
  const body = verifiedBody(workflow);
  const dropped = workflow.droppedCapabilities ?? [];
  const notice = dropped.length ? `EditorLM did not load these optional capabilities:\n${dropped.map(item => `- ${item.id}@${item.version} (${item.reason})`).join("\n")}\nOpen EditorLM: Manage Capabilities to review access or run Repair.\n\n` : "";
  return checkGuidanceText(notice + body, true);
}
export function referenceText(result: SkillReferenceGatewayResult): string {
  return checkGuidanceText(result.references.map(ref => `## EditorLM reference: ${ref.id}\n\n${verifiedBody(ref)}`).join("\n\n")
    + `\n\nremaining_reference_ids: ${JSON.stringify(result.remaining_reference_ids)}\n`);
}
