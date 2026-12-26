import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { GovernanceProvenance } from "./fixtures/goals-modules.js";

const provenance = new GovernanceProvenance();

// I2-01: current owner refusals use the shared model and preserve input and aggregate issues.
test("native proposal provenance sorts sources and rejects an impossible confidence without changing input", () => {
  const input = { source_refs: [" repo:z ", "message:a", "repo:z", " "], reason: " User requirement ", confidence: 0 };
  const before = structuredClone(input);
  assert.deepEqual(provenance.normalizeProposalSource(input, 2), {
    source_refs: ["message:a", "repo:z"], reason: "User requirement", confidence: 0,
  });
  assert.deepEqual(input, before);
  assert.equal(provenance.normalizeProposalSource({ ...input, confidence: 1 }, 0).confidence, 1);
  for (const confidence of [-1, 2, NaN, Infinity]) assert.throws(() => provenance.normalizeProposalSource({ ...input, confidence }, 2), (error) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.kind, "invalid");
    assert.equal(error.code, "goals.goal_tree_proposal.confidence_invalid");
    assert.equal(error.text_key, "goals.error.proposal-confidence");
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
    source_refs: [], reason: "", confidence: 0.5,
  });
  assert.deepEqual(provenance.normalizeProposalSource({ reason: "", confidence: 1 } as never, 0), {
    source_refs: [], reason: "", confidence: 1,
  });
});
