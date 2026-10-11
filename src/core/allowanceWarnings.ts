import type { EditorLmAllowanceSnapshot } from "../gateway/accountService.js";
import { snapshotUnits } from "../gateway/accountSnapshot.js";

export type AllowanceWarningLevel = "none" | "seventy-five-percent" | "exhausted";

export function allowanceWarningLevel(snapshot: EditorLmAllowanceSnapshot): AllowanceWarningLevel {
  const allowance = snapshotUnits(snapshot, "allowance"), used = snapshotUnits(snapshot, "used");
  if (allowance === 0n || used >= allowance) return "exhausted";
  return used * 4n >= allowance * 3n ? "seventy-five-percent" : "none";
}
