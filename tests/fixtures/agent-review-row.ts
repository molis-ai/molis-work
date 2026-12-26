import type { AgentReviewPrimitives, AgentReviewRow } from "@molis-ai/molis-work-app-workbench";
import type { AgentReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";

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

type ReviewKind = Exclude<AgentReviewDocument["kind"], "text-edit">;
const words = { owner: "plugin", key: "plugin.review.write" };
/**
 * One card of each kind beside the text edit: `readable` carries all its card shows, each entry of `unreadable` lacks part of it
 * (a stored document of another shape, or one with a missing entry inside a list).
 */
export const reviewDocuments: { readonly [K in ReviewKind]: { readable: Extract<AgentReviewDocument, { kind: K }>; unreadable: readonly AgentReviewDocument[] } } = (() => {
  const broken = (document: AgentReviewDocument, ...changes: Record<string, unknown>[]) => changes.map(change => ({ ...document, ...change }) as AgentReviewDocument);
  const files = { kind: "file-changes", title_text: words, action_text: words,
    files: [{ path: "a.ts", before_text: "old", after_text: "new", before_mode: "100644", after_mode: "100644" }] } as const satisfies AgentReviewDocument;
  const operation = { kind: "operation", title_text: words, action_text: words, fields: [{ label_text: words, value: "main" }] } satisfies AgentReviewDocument;
  const command = { kind: "command", command: "echo", args: ["ok"], cwd: ".", timeout_ms: 1000 } satisfies AgentReviewDocument;
  const tool = { kind: "tool-operation", tool: "act__note", summary_text: ["Note"], fields: [{ key: "content", label_text: ["Content"], value: "x" }] } satisfies AgentReviewDocument;
  const mcp = { kind: "mcp", server: "files", tool: "write", arguments_json: "{}" } satisfies AgentReviewDocument;
  const step = { kind: "step-continuation", next: { cell_id: "cell-2", title: "Draft" } } satisfies AgentReviewDocument;
  const rewind = { kind: "rewind", checkpoint_id: "c1", files: [{ path: "a.ts", change: "restore", before_text: "new", after_text: "old" }] } as const satisfies AgentReviewDocument;
  return {
    "file-changes": { readable: { ...files, files: [...files.files] }, unreadable: broken(files as unknown as AgentReviewDocument, { files: [] }, { files: [null] }) },
    operation: { readable: operation, unreadable: broken(operation, { fields: undefined }, { fields: [null] }) },
    command: { readable: command, unreadable: broken(command, { args: undefined }, { grants: null }) },
    "tool-operation": { readable: tool, unreadable: broken(tool, { summary_text: undefined }, { plugin_review: { kind: "k", title_text: ["t"], fields: [null] } }) },
    mcp: { readable: mcp, unreadable: broken(mcp, { arguments_json: undefined }) },
    "step-continuation": { readable: step, unreadable: broken(step, { next: undefined }, { finished: null }) },
    rewind: { readable: { ...rewind, files: [...rewind.files] }, unreadable: broken(rewind as unknown as AgentReviewDocument, { files: [] }, { files: [null] }) },
  };
})();
