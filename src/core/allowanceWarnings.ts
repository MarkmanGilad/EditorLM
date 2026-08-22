import type { EditorLmAllowanceSnapshot } from "../gateway/accountService.js";

export type AllowanceWarningLevel = "none" | "seventy-five-percent" | "exhausted";

export function allowanceWarningLevel(snapshot: EditorLmAllowanceSnapshot): AllowanceWarningLevel {
  if (snapshot.allowanceTokens === 0 || snapshot.usedTokens >= snapshot.allowanceTokens) return "exhausted";
  return snapshot.usedTokens / snapshot.allowanceTokens >= 0.75 ? "seventy-five-percent" : "none";
}
