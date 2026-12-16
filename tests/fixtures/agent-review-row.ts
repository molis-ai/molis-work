import type { AgentReviewPrimitives, AgentReviewRow } from "@molis-ai/molis-work-app-workbench";

export const reviewPrimitives: AgentReviewPrimitives = {
  escape: (value) => String(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  formatDate: (value) => value.slice(0, 10),
};

export function row(overrides: Partial<AgentReviewRow> = {}): AgentReviewRow {
  return {
    decisions: { approve: { available: true }, reject: { available: true } },
    request: {
      review_id: "r1",
      reference: { owner: { kind: "agent-review", project_id: "board-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "fixture" }, id: "r1", version: "shown-version" },
      run: { run_id: "run-1", session_id: "s-1" },
      project_id: "board-a",
      plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
      kind: "text-edit",
      document: {
        kind: "text-edit",
        target_path: "apps/local-host/src/connect.ts",
        exists: true,
        before_text: "old",
        after_text: "new",
      },
      requested_at: "2026-09-19T14:00:00Z",
    },
    ...overrides,
  };
}

export function receipt(overrides: Partial<AgentReviewRow["receipt"] & object> = {}) {
  return {
    review_id: "r1",
    status: "approved" as const,
    decided_by: "user",
    decided_at: "2026-09-19T14:05:00Z",
    note: null,
    effect_settled: false,
    effect_error: null,
    ...overrides,
  };
}
