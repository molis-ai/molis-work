import assert from "node:assert/strict";
import test from "node:test";
import { parseCodingChangeSet, type CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

const file = { path: "session.ts", kind: "modified", added_lines: 1, removed_lines: 1,
  review: { review_id: "v", before_text: "old\n", after_text: "new\n", decision: "approved", execution: "unknown" },
} satisfies CodingChangeSet["files"][number];
const record = { scope: "run-frozen", run_id: "run", applied: false, coverage: "text-reviews", files: [file],
  origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "work" },
} satisfies CodingChangeSet;

test("a frozen change keeps the exact review outcome, including an approved write with an unknown result", () => {
  const saved = parseCodingChangeSet(record);
  assert.deepEqual(saved, record);
  assert.notEqual(saved.files[0]?.review, file.review);
});

for (const [field, invalid] of [
  ["kind", { ...file, kind: [file.kind] }],
  ["decision", { ...file, review: { ...file.review, decision: [file.review.decision] } }],
  ["execution", { ...file, review: { ...file.review, execution: ["applied"] } }],
] as const) {
  test(`a frozen change refuses an array instead of a string for ${field}`, () => {
    assert.throws(() => parseCodingChangeSet({ ...record, files: [invalid] }),
      { code: "work.workspace.invalid_payload", text_key: "common.error.invalid" });
  });
}
