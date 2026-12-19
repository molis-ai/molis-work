/**
 * Shared field, state and form mapping for the Goal’s declared presentation and the browser tree. An open Goal is under way: its ring
 * spins (`running`) for as long as it is open, as on the Goals page and in the directory (the person's decision, 2026-12-18).
 */
export const goalObject = {
  kind: "goal",
  fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" }, { key: "summary", role: "summary" }],
  status: { field: "status", map: { open: { ring: "running" }, completed: { ring: "done" }, cancelled: { ring: "cancelled" },
    pending_decision: { ring: "answer", attention: "needs_decision" }, pending_acceptance: { ring: "answer", attention: "needs_acceptance" },
    changed_after_completion: { ring: "done", attention: "needs_acceptance" } } },
  forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at"] },
    card: { fields: ["title", "status", "updated_at", "summary"] }, peek: { fields: ["title", "status", "updated_at", "summary"] } },
  text: { lines: ["title", "status", "updated_at", "summary"] },
} as const;
