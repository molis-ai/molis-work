import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { GovernanceProvenance } from "./fixtures/goals-modules.js";

const provenance = new GovernanceProvenance();

// I2-01: current owner refusals use the shared model and preserve input and aggregate issues.
test("native proposal provenance sorts sources and rejects premature confirmation without changing input", () => {
  const input = { source_refs: [" repo:z ", "message:a", "repo:z", " "], reason: " User requirement ", confidence: 0 };
  const before = structuredClone(input);
  assert.deepEqual(provenance.normalizeProposalSource(input, 2), {
    source_refs: ["message:a", "repo:z"], reason: "User requirement", confidence: 0, requires_user_confirmation: true,
  });
  assert.deepEqual(input, before);
  assert.equal(provenance.normalizeProposalSource({ ...input, confidence: 1, requires_user_confirmation: true }, 0).confidence, 1);
  const cases = [
    ...[-1, 2, NaN, Infinity].map((confidence) => ({ input: { ...input, confidence },
      code: "goals.goal_tree_proposal.confidence_invalid", text_key: "goals.error.proposal-confidence" })),
    { input: { ...input, requires_user_confirmation: false }, code: "goals.goal_tree_proposal.user_confirmation_required",
      text_key: "goals.error.proposal-confirmation-required" },
  ];
  for (const entry of cases) assert.throws(() => provenance.normalizeProposalSource(entry.input, 2), (error) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.kind, "invalid");
    assert.equal(error.code, entry.code);
    assert.equal(error.text_key, entry.text_key);
    assert.deepEqual(error.text_args, { number: 3 });
    return true;
  });
});

test("malformed proposal sources report all missing facts without inventing confidence", () => {
  assert.throws(() => provenance.normalizeProposalSource({ reason: "已讨论的方案" } as never, 0), error => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.kind, "invalid");
    assert.deepEqual((error.details!.issues as Array<{ path: string }>).map(issue => issue.path), ["items[0].confidence"]);
    return true;
  });
});

// BP goals proposal provenance: an item without a source or a reason is taken as it is (asking again would pay for the answer twice);
// the empty field is what the proposal shows as "未给来源" / "未给理由".
test("BP goals proposal provenance an item without a source or a reason is taken, its gaps left empty for the proposal to show", () => {
  assert.deepEqual(provenance.normalizeProposalSource({ source_refs: [" "], reason: " ", confidence: 0.5 }, 0), {
    source_refs: [], reason: "", confidence: 0.5, requires_user_confirmation: true,
  });
  assert.deepEqual(provenance.normalizeProposalSource({ reason: "", confidence: 1 } as never, 0), {
    source_refs: [], reason: "", confidence: 1, requires_user_confirmation: true,
  });
});
