/** Test-only Goals action permission list (relocated from production plugin barrel). */
export const GOALS_ACTION_PERMISSIONS = [
  "goals:read",
  "goals:write",
  "goals:decide",
  "attention:write",
  "context-ledger:write",
  "artifacts:read",
  "model:invoke",
] as const;
