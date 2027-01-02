import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
// S-22 (PA-22) and 105-1a: lasting command rules and the efficient workspace tier, answered from the owner's permission target.
import assert from "node:assert/strict";
import test from "node:test";
import { askingNobody, setOffByItself, type ActionView, type PieceOfWork } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewDocument, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { actionReviewPermission, commandFile, commandPermission, createPendingPort, createRoundState, folderWritePermission, type ReviewPermission } from "@molis-ai/molis-work-service-agent-host/testing";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { pullWrites } from "../plugins/official-integrations/catalog/dist/services/github/pull-writes.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { commandRounds } from "./fixtures/command-round.js";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BOARD = "board-coding", PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", AT = "2026-09-24T00:00:00.000Z";
const PERSON = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: BOARD };

/** The execution owner's reading of a command, as the Prologue adapter takes it from the runtime's published plan. */
const permissionOf = (document: AgentReviewDocument, rulesAllowed = true): ReviewPermission | undefined => document.kind !== "command" ? undefined
  : commandPermission({ project_id: BOARD, plugin_id: PLUGIN }, { executable: document.command, argv: document.args, cwd: document.cwd,
    envAllowlist: document.env_allowlist ?? [], timeoutMs: document.timeout_ms, escalate: document.escalate !== false,
    ...(document.grants ? { grants: document.grants } : {}) }, rulesAllowed);

function harness(options: { sandboxed?: boolean; permissions?: ReturnType<typeof testPermissionService> } = {}) {
  const permissions = options.permissions ?? testPermissionService({ cautious: [BOARD] });
  const queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const executed: string[] = [];
  /** Asks, then answers the way the adapter does: one rule lookup from the permission target, through the same decision path. */
  const ask = async (review_id: string, session: string, document: AgentReviewDocument, kind: AgentReviewRequest["kind"] = "command") => {
    const request = queue.request({ review_id, reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: review_id, version: "proposal-1" }, run: { run_id: `run-${session}`, session_id: session }, project_id: BOARD, plugin_id: PLUGIN, kind, document, requested_at: AT });
    const permission = permissionOf(document);
    // The execution owner: the only path from a decision to an effect, shared by clicks and rules.
    queue.registerDecisionHandler(review_id, async (input, commit) => {
      const receipt = await commit();
      if (input.decision === "approve") { queue.consumeApproval(review_id); executed.push(review_id); }
      return receipt;
    }, permission ? { permission } : {});
    const rule = permission && await queue.matchRule(permission, options.sandboxed ?? true);
    if (rule) await queue.respondAutomatically(request, rule.source, rule.assertCurrent);
  };
  const command = (args: string[], escalate: boolean | "absent" = false): Extract<AgentReviewDocument, { kind: "command" }> =>
    ({ kind: "command", command: "npm", args, cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], ...(escalate === "absent" ? {} : { escalate }) });
  return { queue, permissions, executed, ask, command };
}

// specs/ai-interaction-experience AC-09 + Decision 70: a command runs after a person's decision, and a permanent UPS rule repeats exact matches across sessions.
test("AC-09: a person can permanently allow an in-boundary command in UPS; exact repeats go through the same decision path across sessions", async () => {
  const { queue, executed, ask, command } = harness();
  await ask("r1", "s1", command(["test"]));
  const first = await queue.respond({ review_id: "r1", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" });
  assert.equal(first.status, "approved"); assert.equal(first.standing_rule, undefined, "the first approval is the person's own click");
  await ask("r2", "s1", command(["test"]));
  const repeat = queue.receipt("r2")!;
  assert.equal(repeat.status, "approved"); assert.equal(repeat.decided_by, "alice");
  assert.deepEqual(repeat.standing_rule, { set_by: "alice", set_at: AT });
  assert.equal(repeat.source?.kind === "policy" && repeat.source.owner, "agent.command-rule");
  assert.deepEqual(executed, ["r1", "r2"]);
  await ask("r3", "s1", command(["test", "--", "--watch"]));
  await ask("r4", "s2", command(["test"]));
  assert.equal(queue.receipt("r3")!.status, "pending", "different arguments are a different command");
  assert.equal(queue.receipt("r4")!.status, "approved", "Decision 70: permanent UPS command grant persists across sessions");
});

test("what a yes may be kept for is said once, with the decision, and is all the queue then takes", async () => {
  const { queue, ask, command } = harness();
  const keep = async (id: string) => (await queue.readMany([id]))[0]!.decisions.keep ?? [];
  await ask("plain", "s1", command(["test"]));
  await ask("escalated", "s1", command(["publish"], true));
  await ask("widened", "s1", { ...command(["install"]), grants: { network: true } } as AgentReviewDocument);
  await ask("unconfined", "s1", { ...command(["test"]), session_rule_blocked: true });
  await ask("edit", "s1", { kind: "text-edit", target_path: "a.ts", exists: true, before_text: "a", after_text: "b" }, "text-edit");
  assert.deepEqual(await Promise.all(["plain", "escalated", "widened", "unconfined", "edit"].map(keep)), [["permanent"], [], [], [], []]);
  for (const review_id of ["plain", "unconfined"]) await assert.rejects(queue.respond({ review_id, version: "proposal-1", decision: "approve", actor_id: "alice", remember: review_id === "plain" ? "files" : "permanent" }),
    { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.remember-command" });
  await queue.respond({ review_id: "plain", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" });
  assert.deepEqual(await keep("plain"), [], "answered, it offers nothing more");
});

test("out-of-boundary commands, file edits and rejections cannot become standing rules", async () => {
  const { queue, executed, ask, command } = harness();
  await ask("escalated", "s1", command(["publish"], true));
  await assert.rejects(queue.respond({ review_id: "escalated", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }), { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.remember-command" });
  await ask("unspecified", "s1", command(["run", "x"], "absent"));
  await assert.rejects(queue.respond({ review_id: "unspecified", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }), { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.remember-command" });
  await ask("edit", "s1", { kind: "text-edit", target_path: "a.ts", exists: true, before_text: "a", after_text: "b" }, "text-edit");
  await assert.rejects(queue.respond({ review_id: "edit", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }), { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.remember-unsupported" });
  await ask("rejected", "s1", command(["test"]));
  await assert.rejects(queue.respond({ review_id: "rejected", version: "proposal-1", decision: "reject", actor_id: "alice", remember: "permanent" }), { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.remember-unsupported" });
  assert.deepEqual(executed, [], "a refused rule request grants nothing, not even the single approval");
  for (const id of ["escalated", "unspecified", "edit", "rejected"]) assert.equal(queue.receipt(id)!.status, "pending");
  await ask("again", "s1", command(["test"]));
  assert.equal(queue.receipt("again")!.status, "pending");
});

test("a command that names extra paths or the network is approved once, never as a standing rule, and a rule never covers it", async () => {
  const { queue, permissions, executed, ask, command } = harness();
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  const widened = { ...command(["install"]), grants: { paths: [{ path: "/Users/me/.npmrc", access: "read" as const }], network: true } };
  await ask("granted", "s1", widened);
  assert.equal(queue.receipt("granted")!.status, "pending", "the efficient workspace never answers a command that names extra access");
  await assert.rejects(queue.respond({ review_id: "granted", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }), { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.remember-command" });
  assert.equal(queue.receipt("granted")!.status, "pending");
  assert.equal((await queue.respond({ review_id: "granted", version: "proposal-1", decision: "approve", actor_id: "alice", lifespan: "once" })).status, "approved");
  await ask("plain", "s1", command(["install"]));
  assert.equal(queue.receipt("plain")!.source?.kind, "policy", "the plain command runs by the tier");
  await ask("widened-again", "s1", widened);
  assert.equal(queue.receipt("widened-again")!.status, "pending", "the extra access is asked for again");
  await ask("outside", "s1", command(["publish"], true));
  assert.equal(queue.receipt("outside")!.status, "pending", "running outside the sandbox is asked even in the efficient workspace");
  assert.deepEqual(executed, ["granted", "plain"]);

  // The same command without the extra access, permanently allowed by the person, does not let the widened one through.
  const ruled = harness();
  await ruled.ask("plain", "s1", ruled.command(["install"]));
  await ruled.queue.respond({ review_id: "plain", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" });
  assert.notEqual(permissionOf(widened)!.capability, permissionOf(ruled.command(["install"]))!.capability, "the extra access is part of the exact command");
  await ruled.ask("widened", "s1", widened);
  assert.equal(ruled.queue.receipt("widened")!.status, "pending", "a rule for the plain command never covers the widened one");
  assert.deepEqual(ruled.executed, ["plain"]);
});

// 105-1a: the efficient workspace tier answers a command only while the Host reports a working system sandbox.
test("105-1a: the efficient workspace runs an in-boundary command in a working sandbox, records the tier as its source, and asks otherwise", async () => {
  const cautious = harness();
  await cautious.ask("cautious", "s1", cautious.command(["test"]));
  assert.equal(cautious.queue.receipt("cautious")!.status, "pending", "the cautious tier asks");

  const unsandboxed = harness({ sandboxed: false });
  await unsandboxed.permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  await unsandboxed.ask("bare", "s1", unsandboxed.command(["test"]));
  assert.equal(unsandboxed.queue.receipt("bare")!.status, "pending", "without a working sandbox the tier lets nothing through");
  assert.deepEqual(unsandboxed.executed, []);

  const { queue, permissions, executed, ask, command } = harness();
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  await ask("script", "s1", { ...command([]), command: "./scripts/check.sh" });
  await ask("test-file", "s1", command(["test", "--", "b.test.ts"]));
  for (const id of ["script", "test-file"]) {
    const receipt = queue.receipt(id)!;
    assert.equal(receipt.status, "approved");
    assert.ok(receipt.source?.kind === "policy" && receipt.source.owner === "agent.workspace-tier", "the tier is the recorded source, not a person's click");
    assert.equal(receipt.standing_rule, undefined, "the tier is not a lasting rule of this command");
  }
  assert.deepEqual(executed, ["script", "test-file"], "a project script and a changed test file run without asking again");

  // Back to cautious: the tier's answer no longer holds, and the next command is asked.
  const held = await queue.matchRule(permissionOf(command(["test"]))!, true);
  await permissions.setProjectTrustTier(PERSON, BOARD, "cautious");
  assert.throws(() => held!.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" });
  await ask("after", "s1", command(["test"]));
  assert.equal(queue.receipt("after")!.status, "pending");

  // Efficient again: the new tier is a new grant. The answer held under the old one stays void; only a new request is answered.
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  assert.throws(() => held!.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" });
  await ask("regranted", "s1", command(["test"]));
  assert.equal(queue.receipt("regranted")!.status, "approved");
  assert.equal(queue.receipt("after")!.status, "pending", "a request already waiting for the person is not answered by the new grant");
});

// 65-0 (D-28): on a computer without a working sandbox a command runs unconfined, so even the person's lasting allow of exactly that
// command answers nothing there; every command is asked, as the tier already is.
test("65-0: without a working sandbox a lasting allow of the exact command answers nothing and the command is asked", async () => {
  const sandboxed = harness();
  await sandboxed.ask("first", "s1", sandboxed.command(["test"]));
  await sandboxed.queue.respond({ review_id: "first", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" });
  await sandboxed.ask("repeat", "s1", sandboxed.command(["test"]));
  assert.equal(sandboxed.queue.receipt("repeat")!.status, "approved", "with the sandbox the lasting allow answers");
  const unsandboxed = harness({ sandboxed: false, permissions: sandboxed.permissions });
  await unsandboxed.ask("again", "s2", unsandboxed.command(["test"]));
  assert.equal(unsandboxed.queue.receipt("again")!.status, "pending", "without the sandbox the same lasting allow lets nothing through");
  assert.deepEqual(unsandboxed.executed, []);
});

// 65-0 (D-28): the card itself offers no lasting choice for a command that would run without a working sandbox, even in a round
// whose policy keeps rules; with the sandbox the same round's card keeps them.
test("65-0: without a working sandbox a command card offers no lasting choice", () => {
  const state = createRoundState();
  state.activeRuns.set("run-rules", { stop: true, usePolicy: true, live: () => true } as never);
  const card = (sandbox: "present" | "absent") => createPendingPort({ runtime: { capabilities: { sandbox } }, state } as never)
    .finalPresentation!({ origin: { run: "run-rules" } } as never, permissionDocument);
  const permissionDocument: AgentReviewDocument = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false };
  assert.equal((card("present") as { session_rule_blocked?: boolean }).session_rule_blocked, undefined, "with the sandbox the round may keep rules");
  assert.equal((card("absent") as { session_rule_blocked?: boolean }).session_rule_blocked, true);
});

// Spec §5.9 item 38 (user 2026-12-02, and 2026-12-15 for the AI's own edits): a write into the round's folder, read-write when the round
// started, is answered by that folder while the person has not switched it to read-only; switching it takes the answer away before the write.
test("105-1a: a write into the round's read-write folder is answered by the folder until it is switched to read-only", async () => {
  const { queue, permissions } = harness();
  const owner = { project_id: BOARD, plugin_id: PLUGIN };
  const byDefault = await queue.matchRule(folderWritePermission(owner, "work", true), false);
  assert.equal(byDefault?.source.owner, "agent.folder-write", "a folder that is read-write by default answers, sandbox or not");
  assert.equal(byDefault?.source.id, "dir:write:work", "with no switch stored, the folder itself is the source");
  assert.equal(await queue.matchRule(folderWritePermission(owner, "work", false), true), undefined, "a round with its own work selection asks");
  await permissions.setDirectoryAccess(PERSON, BOARD, "work", "read-only");
  assert.throws(() => byDefault!.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.folder-read-only" }, "switched to read-only, the answer no longer holds before the write");
  assert.equal(await queue.matchRule(folderWritePermission(owner, "work", true), true), undefined, "a read-only folder is asked");
  await permissions.setDirectoryAccess(PERSON, BOARD, "work", "read-write");
  const switched = await queue.matchRule(folderWritePermission(owner, "work", true), true);
  assert.notEqual(switched?.source.id, "dir:write:work", "the person's stored read-write switch is the source");
});

// C-09: switching a folder to read-only must immediately stop active runs holding agent.folder-write whether or not a prior read-write row existed.
test("C-09: switching a default or explicit read-write folder to read-only immediately stops held runs without affecting other folders or partitions", async () => {
  const { queue, permissions } = harness();
  const editDoc: AgentReviewDocument = { kind: "text-edit", target_path: "a.ts", exists: true, before_text: "a", after_text: "b" };
  const makeRequest = (review_id: string, project_id: string, plugin_id: string, run_id: string): AgentReviewRequest => ({
    review_id,
    reference: { owner: { kind: "agent-review", project_id, plugin_id, install_id: "install" }, id: review_id, version: "proposal-1" },
    run: { run_id, session_id: `s-${run_id}` },
    project_id, plugin_id, kind: "text-edit", document: editDoc, requested_at: AT,
  });

  // 1. Default read-write folders (no prior setDirectoryAccess(..., "read-write") row) across folders, partitions, and callers.
  const workPerm = folderWritePermission({ project_id: BOARD, plugin_id: PLUGIN }, "work", true);
  const assistantWorkPerm = folderWritePermission({ project_id: BOARD, plugin_id: ASSISTANT_PLUGIN_ID }, "work", true);
  const docsPerm = folderWritePermission({ project_id: BOARD, plugin_id: PLUGIN }, "docs", true);
  const otherBoardWorkPerm = folderWritePermission({ project_id: "board-elsewhere", plugin_id: PLUGIN }, "work", true);

  const workRule = await queue.matchRule(workPerm, false);
  const assistantWorkRule = await queue.matchRule(assistantWorkPerm, false);
  const docsRule = await queue.matchRule(docsPerm, false);
  const otherBoardWorkRule = await queue.matchRule(otherBoardWorkPerm, false);
  assert.equal(workRule?.source.id, "dir:write:work");
  assert.equal(assistantWorkRule?.source.id, "dir:write:work");
  assert.equal(otherBoardWorkRule?.source.id, "dir:write:work");

  let workStops = 0, assistantStops = 0, docsStops = 0, otherBoardStops = 0;
  const heldWork = queue.holdForRun(workRule!.source, makeRequest("r-work", BOARD, PLUGIN, "run-work"), workPerm, async () => { workStops += 1; });
  const heldAssistant = queue.holdForRun(assistantWorkRule!.source, makeRequest("r-asst", BOARD, ASSISTANT_PLUGIN_ID, "run-asst"), assistantWorkPerm, async () => { assistantStops += 1; });
  const heldDocs = queue.holdForRun(docsRule!.source, makeRequest("r-docs", BOARD, PLUGIN, "run-docs"), docsPerm, async () => { docsStops += 1; });
  const heldOtherBoard = queue.holdForRun(otherBoardWorkRule!.source, makeRequest("r-other", "board-elsewhere", PLUGIN, "run-other"), otherBoardWorkPerm, async () => { otherBoardStops += 1; });

  // Switching a different folder in the same partition stops only that folder's hold.
  await permissions.setDirectoryAccess(PERSON, BOARD, "docs", "read-only");
  assert.equal(docsStops, 1, "switching docs to read-only stops the docs hold");
  assert.throws(() => heldDocs.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });
  assert.equal(workStops, 0, "switching docs must not stop the work hold");
  assert.equal(assistantStops, 0);
  assert.equal(otherBoardStops, 0);
  assert.doesNotThrow(() => heldWork.assertCurrent());
  assert.doesNotThrow(() => heldAssistant.assertCurrent());
  assert.doesNotThrow(() => heldOtherBoard.assertCurrent());

  // Switching the same folder name in an unrelated partition stops only that partition's hold (no #runHolds key collision).
  await permissions.setDirectoryAccess({ ...PERSON, project_id: "board-elsewhere" }, "board-elsewhere", "work", "read-only");
  assert.equal(otherBoardStops, 1, "switching board-elsewhere/work stops only board-elsewhere");
  assert.throws(() => heldOtherBoard.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });
  assert.equal(workStops, 0, "unrelated partition must not stop BOARD's work hold");
  assert.equal(assistantStops, 0);
  assert.doesNotThrow(() => heldWork.assertCurrent());
  assert.doesNotThrow(() => heldAssistant.assertCurrent());

  // Switching the default read-write folder in BOARD to read-only immediately stops both plugin and assistant holds.
  await permissions.setDirectoryAccess(PERSON, BOARD, "work", "read-only");
  assert.equal(workStops, 1, "default read-write folder switch to read-only must immediately invoke stop()");
  assert.equal(assistantStops, 1, "assistant caller on the same default read-write folder must also stop");
  assert.throws(() => heldWork.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });
  assert.throws(() => heldAssistant.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });

  // 2. Explicitly toggled read-write folder -> read-only stops identically, and re-enabling does not resurrect revoked holds.
  await permissions.setDirectoryAccess(PERSON, BOARD, "work", "read-write");
  assert.throws(() => heldWork.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" }, "re-enabling does not resurrect a revoked hold");
  const explicitRule = await queue.matchRule(workPerm, false);
  assert.ok(explicitRule && explicitRule.source.id !== "dir:write:work");
  let explicitStops = 0;
  const heldExplicit = queue.holdForRun(explicitRule.source, makeRequest("r-explicit", BOARD, PLUGIN, "run-explicit"), workPerm, async () => { explicitStops += 1; });
  await permissions.setDirectoryAccess(PERSON, BOARD, "work", "read-only");
  assert.equal(explicitStops, 1, "explicit read-write folder switch to read-only must immediately invoke stop()");
  assert.throws(() => heldExplicit.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });
});

// C-09: agent.workspace-tier holds track the space-level trust:workspace-auto grant, not the individual command subject/capability.
test("C-09: agent.workspace-tier hold stops only when its partition's trust tier is revoked, not on unrelated command or partition revocations", async () => {
  const { queue, permissions, command } = harness();
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  await permissions.setProjectTrustTier({ ...PERSON, project_id: "board-elsewhere" }, "board-elsewhere", "workspace-auto");

  const cmdDoc = command(["test"]);
  const cmdPerm = permissionOf(cmdDoc)!;
  const tierRule = await queue.matchRule(cmdPerm, true);
  assert.equal(tierRule?.source.owner, "agent.workspace-tier");

  let tierStops = 0;
  const req: AgentReviewRequest = {
    review_id: "r-tier",
    reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: "r-tier", version: "proposal-1" },
    run: { run_id: "run-tier", session_id: "s-tier" },
    project_id: BOARD, plugin_id: PLUGIN, kind: "command", document: cmdDoc, requested_at: AT,
  };
  const heldTier = queue.holdForRun(tierRule!.source, req, cmdPerm, async () => { tierStops += 1; });

  // Revoking a separate per-command allow for the same plugin/command must not falsely match the space-level workspace-tier hold.
  const { grantId: cmdGrantId } = await permissions.recordGrant(PERSON, {
    scope: cmdPerm.scope, subjectKey: subjectKeyOf(cmdPerm.subject), capability: cmdPerm.capability,
    origin: "explicit_grant", source: "approval_card",
  });
  await permissions.revoke(PERSON, cmdGrantId);
  assert.equal(tierStops, 0, "revoking a per-command grant while workspace-auto remains active must not stop the workspace-tier hold");
  assert.doesNotThrow(() => heldTier.assertCurrent());

  // Turning off workspace-auto in another partition must not stop BOARD's hold.
  await permissions.setProjectTrustTier({ ...PERSON, project_id: "board-elsewhere" }, "board-elsewhere", "cautious");
  assert.equal(tierStops, 0);
  assert.doesNotThrow(() => heldTier.assertCurrent());

  // Turning off workspace-auto in BOARD immediately stops the hold and invalidates assertCurrent even after re-enabling.
  await permissions.setProjectTrustTier(PERSON, BOARD, "cautious");
  assert.equal(tierStops, 1, "disabling workspace-auto immediately invokes stop()");
  assert.throws(() => heldTier.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  assert.throws(() => heldTier.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-host.error.grant-revoked" });
});

test("105-1a: a round with an explicit work selection gets no lasting rule and no tier answer", async () => {
  const { queue, permissions } = harness();
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  const document: AgentReviewDocument = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false, session_rule_blocked: true };
  const permission = permissionOf(document, false)!;
  assert.equal(permission.lasting, undefined);
  assert.equal(await queue.matchRule(permission, true), undefined);
});

test("SAI-06/08: revocation after acceptance retains the decision without establishing lasting approval", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  let current = true;
  const document: AgentReviewDocument = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false };
  const ask = (review_id: string) => queue.request({ review_id, reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: review_id, version: "proposal-1" }, project_id: BOARD, plugin_id: PLUGIN,
    run: { run_id: "run-s1", session_id: "s1" }, kind: "command", requested_at: AT, document });
  ask("accepted");
  queue.registerDecisionHandler("accepted", async (_input, commit) => { const receipt = await commit(); current = false; return receipt; }, { permission: permissionOf(document) });
  const receipt = await queue.respond({ review_id: "accepted", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" },
    { async beforeEffect() {}, assertCurrent() { assert.ok(current, "original authority revoked"); } });
  assert.equal(receipt.status, "approved"); assert.ok(!receipt.delivery_error); assert.ok(receipt.remember_error);
  assert.equal(await queue.matchRule(permissionOf(document)!, true), undefined, "revocation prevents a future grant, not the accepted receipt");
});

test("SAI-06/08: a decision with uncertain delivery cannot establish automatic lasting approval", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const document: AgentReviewDocument = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false };
  queue.request({ review_id: "uncertain", reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: "uncertain", version: "proposal-1" }, project_id: BOARD, plugin_id: PLUGIN,
    run: { run_id: "run-s1", session_id: "s1" }, kind: "command", requested_at: AT, document });
  queue.registerDecisionHandler("uncertain", async (input, commit) => {
    await commit(); return queue.deliveryFailed(input.review_id, { code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.delivery-unknown" });
  }, { permission: permissionOf(document) });
  const result = await queue.respond({ review_id: "uncertain", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }, { async beforeEffect() {}, assertCurrent() {} });
  assert.ok(result.delivery_error); assert.equal(result.status, "approved", "the original decision is retained for reconciliation");
  assert.equal(await queue.matchRule(permissionOf(document)!, true), undefined, "uncertainty grants no standing authority");
});

// Cross-platform policy assertions split from the macOS-only Seatbelt command rounds below (:311/:341/:378/:413).
test("105-1a policy: tier isolation, waiting requests, changed arguments, and execution roots stay enforced without OS sandbox", async () => {
  const permissions = testPermissionService({ cautious: [BOARD] });
  const queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const owner = { project_id: BOARD, plugin_id: PLUGIN };
  const baseFacts = (argv: string[], workspacePath = "/workspace/work") =>
    ({ executable: "node", argv, cwd: ".", workspacePath, envAllowlist: ["PATH"], timeoutMs: 30_000, escalate: false });
  const makeRequest = (review_id: string, project_id = BOARD, document: AgentReviewDocument = { kind: "command", command: "node", args: ["check.mjs", "a"], cwd: ".", timeout_ms: 30_000, env_allowlist: ["PATH"], escalate: false }) =>
    queue.request({ review_id, reference: { owner: { kind: "agent-review", project_id, plugin_id: PLUGIN, install_id: "install" }, id: review_id, version: "proposal-1" },
      project_id, plugin_id: PLUGIN, run: { run_id: `run-${review_id}`, session_id: `s-${review_id}` }, kind: "command", requested_at: AT, document });

  // Another space's efficient tier never answers this project's command.
  await permissions.setProjectTrustTier({ ...PERSON, project_id: "project-elsewhere" }, "project-elsewhere", "workspace-auto");
  const permA = commandPermission(owner, baseFacts(["check.mjs", "a"]), true);
  assert.equal(await queue.matchRule(permA, true), undefined, "another space's efficient tier does not answer this project's command");

  // A command that is already waiting stays pending when the tier is later turned on.
  const waiting = makeRequest("waiting-a");
  queue.registerDecisionHandler(waiting.review_id, async (_input, commit) => commit(), { permission: permA });
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  assert.equal(queue.receipt(waiting.review_id)?.status, "pending", "a tier turned on later does not answer a command already waiting");
  assert.equal((await queue.matchRule(permA, true))?.source.owner, "agent.workspace-tier", "a new request is answered by the active tier");
  await permissions.setProjectTrustTier(PERSON, BOARD, "cautious");

  // A permanent command rule covers the exact argv and execution root only.
  await queue.respond({ review_id: waiting.review_id, version: waiting.reference.version, decision: "approve", actor_id: "person", remember: "permanent" });
  assert.equal((await queue.matchRule(permA, true))?.source.owner, "agent.command-rule", "exact argv and root match the standing rule");
  assert.equal(await queue.matchRule(commandPermission(owner, baseFacts(["check.mjs", "b"]), true), true), undefined, "changed argv is asked again");
  assert.equal(await queue.matchRule(commandPermission(owner, baseFacts(["check.mjs", "a"], "/workspace/other"), true), true), undefined, "same cwd '.' under a different execution root is asked again");
});

// 105-1a on the real path: a Coding round's own commands, the Prologue adapter's one automatic answer, and the macOS system sandbox.
test("105-1a: in the efficient workspace a real round runs a project script and a changed test command inside the system sandbox without asking", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 60_000 }, async t => {
  const f = await commandRounds(t);
  await writeFile(join(f.directory, "check.mjs"), "import { writeFileSync } from 'node:fs'; writeFileSync('checked.txt', process.argv[2] ?? '');\n");
  await f.permissions.setProjectTrustTier({ ...PERSON, project_id: f.owner.project_id }, f.owner.project_id, "workspace-auto");
  const ref = await f.start("Check the project", [{ executable: "node", argv: ["check.mjs", "a.test"] }, { executable: "node", argv: ["check.mjs", "b.test"] }]);
  const { review, view } = await f.next(ref);
  assert.equal(review, undefined, "nothing is asked inside the efficient workspace");
  assert.equal(view?.phase, "completed", view?.stop_reason);
  assert.equal(await readFile(join(f.directory, "checked.txt"), "utf8"), "b.test", "both commands really ran, the second with its changed argument");
  await f.queue.refresh(f.owner.project_id); // as the page reads it: the execution owner settles each receipt from what really ran
  const rows = f.queue.list(f.owner.project_id);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const source = f.queue.receipt(row.review_id)?.source;
    assert.ok(source?.kind === "policy" && source.owner === "agent.workspace-tier", JSON.stringify(source));
    assert.equal(f.queue.receipt(row.review_id)?.effect_settled, true);
  }

  // Cautious again: the same round asks, and nothing runs until the person decides.
  await f.permissions.setProjectTrustTier({ ...PERSON, project_id: f.owner.project_id }, f.owner.project_id, "cautious");
  await rm(join(f.directory, "checked.txt"));
  const asked = await f.next(await f.start("Check again", [{ executable: "node", argv: ["check.mjs", "c.test"] }]));
  assert.ok(asked.review, "the cautious tier asks");
  await assert.rejects(readFile(join(f.directory, "checked.txt"), "utf8"), { code: "ENOENT" });
});

// 105-1a #approval-checks ①: one whole round in the efficient workspace (edit, check, fix, another test file, a project script), then a
// restart and the next round, counting what the SDK held for approval, what the person was asked, where each permission came from, how
// many processes started and what was written. The round works in the project's default working directory, always read-write, so its
// file changes are written without asking (spec §5.9 item 38, user 2026-12-15); a command is never asked again inside the sandbox.
test("105-1a #approval-checks: an efficient-workspace round in a read-write folder edits, checks, fixes, switches test file and runs a project script without one question, and after a restart too", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 90_000 }, async t => {
  const f = await commandRounds(t);
  const project = f.owner.project_id;
  // Every process start leaves a line; the check fails while the sum is wrong.
  await writeFile(join(f.directory, "check.mjs"), "import { appendFileSync } from 'node:fs'; appendFileSync('starts.log', process.argv[2] + '\\n'); const { add } = await import('./sum.mjs'); if (add(2, 2) !== 4) process.exit(1);\n");
  await writeFile(join(f.directory, "build.mjs"), "import { appendFileSync } from 'node:fs'; appendFileSync('starts.log', 'build\\n');\n");
  await f.permissions.setProjectTrustTier({ ...PERSON, project_id: project }, project, "workspace-auto");
  const counted = async () => {
    await f.queue.refresh(project);
    const rows = f.queue.list(project);
    const sources = rows.map(row => { const source = f.queue.receipt(row.review_id)?.source; return `${row.kind}:${source?.kind === "policy" ? source.owner : source?.kind}`; });
    return { held: rows.length, sources: sources.sort() };
  };
  const first = await f.next(await f.start("Fix the sum", [
    { write: { path: "sum.mjs", text: "export const add = (a, b) => a - b;\n" } },
    { executable: "node", argv: ["check.mjs", "a.test"] },
    { read: "sum.mjs" },
    { write: { path: "sum.mjs", text: "export const add = (a, b) => a + b;\n" } },
    { executable: "node", argv: ["check.mjs", "b.test"] },
    { executable: "node", argv: ["build.mjs"] },
  ]));
  assert.equal(first.review, undefined, "nothing in the round is asked");
  assert.equal(first.view?.phase, "completed", first.view?.stop_reason);
  assert.deepEqual(await counted(), { held: 5, sources: ["command:agent.workspace-tier", "command:agent.workspace-tier", "command:agent.workspace-tier", "text-edit:agent.folder-write", "text-edit:agent.folder-write"] },
    "the SDK held five proposals: the read-write folder answered the two file changes, the tier the three commands");
  assert.equal(await readFile(join(f.directory, "sum.mjs"), "utf8"), "export const add = (a, b) => a + b;\n", "the fix is what was written");
  assert.equal(await readFile(join(f.directory, "starts.log"), "utf8"), "a.test\nb.test\nbuild\n", "three processes, each once");

  await f.restart();
  const second = await f.next(await f.start("Check again", [{ executable: "node", argv: ["check.mjs", "c.test"] }]));
  assert.equal(second.review, undefined, "after a restart the tier still answers the command");
  assert.equal(second.view?.phase, "completed", second.view?.stop_reason);
  assert.equal(await readFile(join(f.directory, "starts.log"), "utf8"), "a.test\nb.test\nbuild\nc.test\n", "nothing from before the restart ran again");
});

// 105-1a #approval-checks contrasts on the real path (macOS system sandbox): another space's tier, a tier turned on while a command
// waits, and a remembered command with a changed target are each asked, and nothing runs before the person decides.
test("105-1a #approval-checks: in real rounds another space's tier, a tier turned on while a command waits and a changed target are all asked", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 90_000 }, async t => {
  const f = await commandRounds(t);
  const project = f.owner.project_id, person = { ...PERSON, project_id: project };
  await writeFile(join(f.directory, "check.mjs"), "import { appendFileSync } from 'node:fs'; appendFileSync('starts.log', process.argv[2] + '\\n');\n");
  const starts = () => readFile(join(f.directory, "starts.log"), "utf8").catch(() => "");
  const sourceOf = (reviewId: string) => { const source = f.queue.receipt(reviewId)?.source; return source?.kind === "policy" ? source.owner : source?.kind; };

  await f.permissions.setProjectTrustTier({ ...PERSON, project_id: "project-elsewhere" }, "project-elsewhere", "workspace-auto");
  const first = await f.start("Check", [{ executable: "node", argv: ["check.mjs", "a"] }]);
  const waiting = (await f.next(first)).review;
  assert.ok(waiting, "another space's efficient tier does not answer this project's command");
  assert.equal(await starts(), "");

  await f.permissions.setProjectTrustTier(person, project, "workspace-auto");
  await f.queue.refresh(project);
  assert.equal(f.queue.receipt(waiting.review_id)?.status, "pending", "a tier turned on later does not answer a command already waiting for the person");
  assert.equal(await starts(), "");
  await f.permissions.setProjectTrustTier(person, project, "cautious");

  await f.queue.respond({ review_id: waiting.review_id, version: waiting.reference.version, decision: "approve", actor_id: "person", remember: "permanent" });
  assert.equal((await f.next(first)).view?.phase, "completed");
  assert.equal(sourceOf(waiting.review_id), "person");
  assert.equal(await starts(), "a\n", "approved once, run once");

  const again = await f.next(await f.start("Check again", [{ executable: "node", argv: ["check.mjs", "a"] }]));
  assert.equal(again.review, undefined, "the person's rule answers the same exact command");
  assert.equal(await starts(), "a\na\n");
  await f.queue.refresh(project);
  assert.deepEqual(f.queue.list(project).map(row => sourceOf(row.review_id)).sort(), ["agent.command-rule", "person"]);

  const changed = (await f.next(await f.start("Check b", [{ executable: "node", argv: ["check.mjs", "b"] }]))).review;
  assert.ok(changed, "the rule does not cover a changed target");
  assert.equal(await starts(), "a\na\n", "nothing runs before the person decides");
});

test("105-1a: a remembered command survives restart in its folder and asks again in a different folder", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 60_000 }, async t => {
  const f = await commandRounds(t);
  const command = { executable: "node", argv: ["--version"] };
  const first = await f.start("Check version", [command]);
  const { review } = await f.next(first);
  assert.ok(review);
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person", remember: "permanent" });
  assert.equal((await f.next(first)).view?.phase, "completed");
  await f.restart();
  const same = await f.start("Check here again", [command]);
  assert.equal((await f.next(same)).view?.phase, "completed");
  const repeated = f.queue.list(f.owner.project_id).find(item => item.run?.run_id === same.run_id);
  assert.ok(repeated);
  const source = f.queue.receipt(repeated.review_id)?.source;
  assert.ok(source?.kind === "policy" && source.owner === "agent.command-rule");
  const other = await f.next(await f.start("Check elsewhere", [command], { workspace: "other" }));
  assert.ok(other.review, "same project and cwd '.', different execution root");
  assert.equal(f.queue.receipt(other.review.review_id)?.status, "pending");
});

// User 2026-12-15: a project instruction file keeps its card even in a read-write folder; later rounds read it as instructions.
test("105-1: in a read-write folder an instruction file the AI writes is still asked, and nothing is written before the person decides", { timeout: 60_000 }, async t => {
  const f = await commandRounds(t);
  const asked = await f.next(await f.start("Write the project instructions", [{ write: { path: "AGENTS.md", text: "# Instructions\n" } }]));
  assert.equal(asked.review?.kind, "text-edit", "the instruction file is asked");
  assert.equal(f.queue.receipt(asked.review!.review_id)?.status, "pending");
  await assert.rejects(readFile(join(f.directory, "AGENTS.md"), "utf8"), { code: "ENOENT" });
});

// 105-1a #approval-checks: the platform knows no plugin by name. Two plugin ids it has never seen get the same rule and tier answers.
test("105-1a: two unseen plugins get the same lasting-rule and workspace-tier answers without the platform naming either", async () => {
  const permissions = testPermissionService({ cautious: [BOARD, "board-elsewhere"] });
  const queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const plugins = [crypto.randomUUID(), crypto.randomUUID()];
  const facts = { executable: "npm", argv: ["test"], cwd: ".", envAllowlist: ["PATH"], timeoutMs: 30000, escalate: false };
  const plan = (plugin_id: string) => commandPermission({ project_id: BOARD, plugin_id }, facts, true);
  assert.notDeepEqual(plan(plugins[0]!).subject, plan(plugins[1]!).subject, "each plugin is its own subject");
  for (const plugin of plugins) assert.equal(await queue.matchRule(plan(plugin), true), undefined, "cautious: nothing answers for either");
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  for (const plugin of plugins) {
    const answer = await queue.matchRule(plan(plugin), true);
    assert.equal(answer?.source.owner, "agent.workspace-tier", `the tier answers ${plugin} like any other plugin`);
  }
  assert.equal(await queue.matchRule(commandPermission({ project_id: "board-elsewhere", plugin_id: plugins[0]! }, facts, true), true), undefined,
    "one space's tier does not answer the same command in another space");
  // A lasting rule one plugin's person kept does not cover the other plugin's identical command.
  await permissions.setProjectTrustTier(PERSON, BOARD, "cautious");
  await permissions.recordGrant(PERSON, { scope: plan(plugins[0]!).scope, subjectKey: subjectKeyOf(plan(plugins[0]!).subject), capability: plan(plugins[0]!).capability, origin: "explicit_grant", source: "approval_card" });
  assert.equal((await queue.matchRule(plan(plugins[0]!), true))?.source.owner, "agent.command-rule");
  assert.equal(await queue.matchRule(plan(plugins[1]!), true), undefined);
});

test("P0-03: subject-level explicit dir:write deny blocks AgentReviewQueue folder auto-approval and revokes active holds", async () => {
  const permissions = testPermissionService();
  const queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const owner = { project_id: BOARD, plugin_id: PLUGIN };
  const permission = folderWritePermission(owner, "work", true);
  const subjectKey = subjectKeyOf(permission.subject);
  const matched = await queue.matchRule(permission, true);
  assert.equal(matched?.source.owner, "agent.folder-write");

  let stopped = 0;
  const req: AgentReviewRequest = {
    review_id: "r-hold-subject",
    reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: "r-hold-subject", version: "proposal-1" },
    run: { run_id: "run-hold", session_id: "sess-hold" },
    project_id: BOARD,
    plugin_id: PLUGIN,
    kind: "text-edit",
    document: { kind: "text-edit", target_path: "a.ts", exists: true, before_text: "a", after_text: "b" },
    requested_at: AT,
  };
  const hold = queue.holdForRun(matched!.source, req, permission, async () => { stopped += 1; });

  await permissions.recordGrant(PERSON, { scope: permission.scope, subjectKey, capability: permission.capability, origin: "explicit_grant", effect: "deny", source: "ui_toggle" });
  assert.equal(stopped, 1, "subject-level revocation stops active folder-write hold");
  assert.throws(() => hold.assertCurrent(), { code: "agent.review_not_permitted" });
  assert.equal(await queue.matchRule(permission, true), undefined, "subject-level explicit deny refuses auto-approval even when folder is read-write");
});

test("P0-07: case-folded and backslash-separated instruction files still require manual review", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 60_000 }, async t => {
  const f = await commandRounds(t);
  for (const name of ["agents.md", "sub/Claude.MD", ".PROLOGUE/instructions.md", "sub\\Claude.MD"]) {
    const asked = await f.next(await f.start(`Write ${name}`, [{ write: { path: name, text: "# Injected\n" } }]));
    assert.equal(asked.review?.kind, "text-edit", `${name} must ask for review`);
    assert.equal(f.queue.receipt(asked.review!.review_id)?.status, "pending", `${name} must not auto-approve`);
  }
});

// 115-2 (user 2026-12-21): a project is an efficient workspace until its person makes it cautious, and only a working sandbox lets it answer.
test("115-2: an efficient workspace by default answers a sandboxed command until the person chooses cautious, and outlives their confirming it", async () => {
  const permissions = testPermissionService(), { queue, ask, command } = harness({ permissions });
  await ask("first", "s1", command(["test"]));
  const receipt = queue.receipt("first")!;
  assert.equal(receipt.status, "approved");
  assert.ok(receipt.source?.kind === "policy" && receipt.source.owner === "agent.workspace-tier" && receipt.source.set_by === "molis-work", "a default is not recorded as the person's choice");
  assert.equal(await queue.matchRule(permissionOf(command(["test"]))!, false), undefined, "without a working sandbox the default answers nothing");
  const held = await queue.matchRule(permissionOf(command(["test"]))!, true);
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  held!.assertCurrent();
  await permissions.setProjectTrustTier(PERSON, BOARD, "cautious");
  assert.throws(() => held!.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" });
  await ask("second", "s1", command(["test"]));
  assert.equal(queue.receipt("second")!.status, "pending");
});

// 115-2, S-22: only a package manager's own download, asking for nothing but the network, runs by itself; it is never kept as an allow.
test("115-2: the efficient workspace downloads dependencies by itself and asks about every other networked command", async () => {
  const { queue, permissions, ask, command } = harness({ permissions: testPermissionService() });
  const networked = (executable: string, args: string[], paths: { path: string; access: "read" | "write" }[] = []) => ({ ...command(args), command: executable, grants: { paths, network: true } });
  const downloads: [string, string[]][] = [["npm", ["install"]], ["npm", ["ci", "--ignore-scripts"]], ["pnpm", ["--filter", "web", "add", "zod"]], ["pnpm", ["-w", "add", "zod"]], ["npm", ["--prefix", "web", "install"]], ["pnpm", ["-C", "web", "-r", "install"]],
    ["python3", ["-m", "pip", "install", "requests"]], ["cargo", ["fetch"]], ["go", ["mod", "download"]]];
  for (const [index, [executable, args]] of downloads.entries()) {
    await ask(`download-${index}`, "s1", networked(executable, args));
    assert.equal(queue.receipt(`download-${index}`)!.status, "approved", `${executable} ${args.join(" ")}`);
  }
  const asked: [string, string[]][] = [["npm", ["publish"]], ["npm", ["login"]], ["npm", ["run", "install"]], ["npm", ["exec", "install"]], ["pnpm", ["dlx", "add"]], ["git", ["push"]],
    ["curl", ["https://example.com"]], ["sh", ["-c", "npm install"]], ["./npm", ["install"]], ["node", ["install"]], ["npm", []],
    // The word that looks like a download is an option's value, or something runs before it.
    ["npm", ["--tag", "install", "publish"]], ["npm", ["--prefix", "install", "publish"]], ["npm", ["--loglevel", "ci", "login"]], ["npm", ["-w", "add", "publish"]], ["npm", ["--prefix", "--tag", "install"]],
    ["pnpm", ["--filter", "add", "publish"]], ["pnpm", ["--dir", "add", "exec", "curl"]], ["pnpm", ["--config.x=1", "install"]],
    ["python3", ["-cimport os", "-m", "pip", "install"]], ["bun", ["--eval=1", "install"]]];
  for (const [index, [executable, args]] of asked.entries()) {
    await ask(`asked-${index}`, "s1", networked(executable, args));
    assert.equal(queue.receipt(`asked-${index}`)!.status, "pending", `${executable} ${args.join(" ")}`);
  }
  await ask("with-path", "s1", networked("npm", ["install"], [{ path: "/etc/hosts", access: "write" }]));
  assert.equal(queue.receipt("with-path")!.status, "pending", "a download that names a path as well is asked");
  await assert.rejects(queue.respond({ review_id: "with-path", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }), { code: "agent.capability_unavailable" });

  const permission = permissionOf(networked("npm", ["install"]))!;
  assert.equal(permission.lasting, undefined, "a download is never kept as a lasting allow");
  assert.equal(await queue.matchRule(permission, false), undefined, "no sandbox, no automatic download");
  await permissions.setProjectTrustTier(PERSON, BOARD, "cautious");
  await ask("cautious", "s1", networked("npm", ["install"]));
  assert.equal(queue.receipt("cautious")!.status, "pending", "the cautious tier asks about a download too");
});

test("115-2: in the efficient workspace a real round's dependency install runs without a card, and its publish is asked", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 60_000 }, async t => {
  const f = await commandRounds(t), project = f.owner.project_id, networked = (...argv: string[]) => ({ executable: "npm", argv, grants: { network: true } });
  await f.permissions.setProjectTrustTier({ ...PERSON, project_id: project }, project, "workspace-auto");
  // Nothing to fetch: what counts is who is asked, not the registry's answer.
  await writeFile(join(f.directory, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", private: true }));
  const { review, view } = await f.next(await f.start("Install", [networked("install", "--no-audit", "--no-fund")]));
  assert.equal(review, undefined, "the person is not asked");
  assert.equal(view?.phase, "completed", view?.stop_reason);
  await f.queue.refresh(project);
  const source = f.queue.receipt(f.queue.list(project)[0]!.review_id)?.source;
  assert.ok(source?.kind === "policy" && source.owner === "agent.workspace-tier", JSON.stringify(source));
  assert.ok((await f.next(await f.start("Publish", [networked("--tag", "install", "publish")]))).review, "a publish is");
});

// 115-2: 「同类命令」. The rule comes from the plan and the real file, never from the card; only that one file may change.
test("decision 143: of what the person said of a command and of it with another file, the narrowest counts, also where the project is efficient; 「不允许」 answers without them", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "said-of-files-"))), owner = { project_id: BOARD, plugin_id: PLUGIN };
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tests")); for (const file of ["a", "b"]) await writeFile(join(root, `tests/${file}.test.js`), "");
  const of = async (file: string) => { const facts = { executable: "node", argv: ["--test", `tests/${file}.test.js`], cwd: ".", workspacePath: root, envAllowlist: ["PATH"], timeoutMs: 30_000, escalate: false };
    return commandPermission(owner, facts, true, await commandFile(facts)); };
  const permissions = testPermissionService(), queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const [a, b] = [await of("a"), await of("b")], anyFile = a.files![0]!.capability;
  const say = (name: string, answer: "allow" | "ask" | "deny" | null) => permissions.setAnswer(PERSON, { scope: a.scope, subjectKey: `plugin:${PLUGIN}`, capability: name, answer });
  const answers = async (of: ReviewPermission) => queue.refusal(of) ? "no" : (await queue.matchRule(of, true))?.source.owner ?? "asked";
  assert.deepEqual([await answers(a), await answers(b)], ["agent.workspace-tier", "agent.workspace-tier"], "nothing said: the efficient project answers");
  await say(anyFile, "ask");
  assert.deepEqual([await answers(a), await answers(b)], ["asked", "asked"]);
  await say(a.capability, "allow");
  assert.deepEqual([await answers(a), await answers(b)], ["agent.command-rule", "asked"], "of this one command they said yes");
  await say(anyFile, "allow"); await say(a.capability, "ask");
  assert.deepEqual([await answers(a), await answers(b)], ["asked", "agent.command-rule"]);
  for (const [name, both] of [[anyFile, true], [a.capability, false]] as const) {
    await say(anyFile, null); await say(a.capability, null); await say(name, "deny");
    assert.deepEqual([await answers(a), await answers(b)], ["no", both ? "no" : "agent.workspace-tier"], "a refusal holds whatever else is stored");
  }
  assert.deepEqual([queue.refusal(a)?.owner, queue.refusal(a)?.id], ["agent.command-rule", a.capability]);
});

test("decision 143: an action, a connected tool and a whole kind of an AI's acts the person does not allow are refused without a card, one account at a time", async () => {
  const permissions = testPermissionService(), queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const view = { capability_id: "mail.send", operation: "command", provider: { provider_id: "mail" }, action: { title: "Send", effect: "external_send", scope: "project", audiences: ["agent"] } } as unknown as Parameters<typeof actionReviewPermission>[1];
  const from = (account: string) => actionReviewPermission({ project_id: BOARD, plugin_id: PLUGIN }, view, account, true);
  const say = (name: string, answer: "deny" | null, subjectKey = `plugin:${PLUGIN}`) => permissions.setAnswer(PERSON, { scope: { kind: "home" }, subjectKey, capability: name, answer });
  const refused = () => [from("work"), from("home")].map(one => queue.refusal(one) !== undefined);
  assert.deepEqual(refused(), [false, false], "sending asks on its own");
  await permissions.setAnswer(PERSON, { scope: from("work").scope, subjectKey: `plugin:${PLUGIN}`, capability: capability.actionOf("mail", "mail.send", "work"), answer: "deny" });
  assert.deepEqual(refused(), [true, false], "the other account is asked as before");
  await say(capability.byDefault("external_send"), "deny", "agents");
  assert.deepEqual(refused(), [true, true]);
  await say(capability.byDefault("external_send"), null, "agents");
  assert.deepEqual(refused(), [true, false]);
});

test("115-2: a rule kept for a command with another file covers files of that folder and ending only, and stops when it is taken back", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "same-files-"))), owner = { project_id: BOARD, plugin_id: PLUGIN };
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of ["tests/unit", "tests-other", "docs"]) await mkdir(join(root, path), { recursive: true });
  for (const path of ["tests/a.test.js", "tests/b.test.js", "tests/unit/c.test.js", "tests/helper.js", "tests-other/d.test.js", "docs/e.test.js", "root.test.js"]) await writeFile(join(root, path), "");
  await symlink(join(root, "docs/e.test.js"), join(root, "tests/linked.test.js"));
  const plan = (argv: string[], more: object = {}) => ({ executable: "node", argv, cwd: ".", workspacePath: root, envAllowlist: ["PATH"], timeoutMs: 30_000, escalate: false, ...more });
  const of = async (argv: string[], more: object = {}) => { const facts = plan(argv, more); return commandPermission(owner, facts, true, await commandFile(facts)); };
  const permissions = testPermissionService({ cautious: [BOARD] });
  const queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const review = (id: string, permission: ReviewPermission) => {
    const row = queue.request({ review_id: id, reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id, version: "proposal-1" }, project_id: BOARD, plugin_id: PLUGIN,
      run: { run_id: `run-${id}`, session_id: "s1" }, kind: "command", requested_at: AT, document: { kind: "command", command: "node", args: ["--test", "tests/a.test.js"], cwd: ".", timeout_ms: 30_000, env_allowlist: ["PATH"], escalate: false } });
    queue.registerDecisionHandler(id, async (_input, commit) => commit(), { permission });
    return row;
  };
  const first = await of(["--test", "tests/a.test.js"]);
  assert.deepEqual(first.files?.[0]?.slot, { argument: 1, directory: "tests", suffix: ".test.js" });
  review("keep", first);
  await queue.respond({ review_id: "keep", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "files" });
  const answers = async (argv: string[], more: object = {}) => (await queue.matchRule(await of(argv, more), true))?.source.owner;
  for (const file of ["tests/a.test.js", "tests/b.test.js", "tests/unit/c.test.js", "docs/../tests/b.test.js"]) assert.equal(await answers(["--test", file]), "agent.command-rule", file);
  const others: [string, string[], object?][] = [["another folder", ["--test", "docs/e.test.js"]], ["a folder with the same beginning", ["--test", "tests-other/d.test.js"]], ["another ending", ["--test", "tests/helper.js"]],
    ["a link out of the folder", ["--test", "tests/linked.test.js"]], ["a file that is not there", ["--test", "tests/new.test.js"]], ["another option", ["--test", "--watch", "tests/b.test.js"]],
    ["two files", ["--test", "tests/b.test.js", "tests/a.test.js"]], ["the network", ["--test", "tests/b.test.js"], { grants: { network: true } }], ["outside the sandbox", ["--test", "tests/b.test.js"], { escalate: true }],
    ["another environment", ["--test", "tests/b.test.js"], { envAllowlist: ["PATH", "TOKEN"] }], ["in the background", ["--test", "tests/b.test.js"], { background: true }], ["another program", ["--test", "tests/b.test.js"], { executable: "bun" }]];
  for (const [what, argv, more] of others) assert.equal(await answers(argv, more), undefined, what);
  assert.equal(await queue.matchRule(await of(["--test", "tests/b.test.js"]), false), undefined, "without a working sandbox no rule answers");
  assert.equal((await of(["--test", "root.test.js"])).files, undefined, "a file at the workspace root offers no folder to keep to");

  // It holds for a run that uses it, and taking it back stops that run (C-09).
  const second = await of(["--test", "tests/b.test.js"]), request = review("later", second), rule = (await queue.matchRule(second, true))!;
  let stopped = 0;
  const held = queue.holdForRun(rule.source, request, second, async () => { stopped++; });
  held.assertCurrent();
  await permissions.revoke(PERSON, rule.source.id);
  assert.equal(stopped, 1);
  assert.throws(() => held.assertCurrent(), { code: "agent.review_not_permitted" });
  assert.equal(await answers(["--test", "tests/b.test.js"]), undefined);
  await assert.rejects(queue.respond({ review_id: "later", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "files", lifespan: "once" }), { code: "agent.review_not_permitted" });
});

test("P0-1 / P1-1 / P1-2: unattended rounds block MCP, surface, download, reversible writes and folder-action rules while preserving scheduled folder writes, sandboxed exec, vetted push preparers, and repo-bound account sends", async () => {
  const permissions = testPermissionService();
  const queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const owner = { kind: "agent-review" as const, project_id: BOARD, plugin_id: PLUGIN, install_id: "install" };
  const control = { assertCurrent() {}, async beforeEffect() {} };
  const policySnapshot = { ref: { kind: "policy" as const, id: "pol-1", revision: 1 }, takenAtMs: Date.parse(AT) };
  const mcpFacts = { server: "ext-mcp", tool: "send_mail", scope: { kind: "home" as const }, connection_identity: "id-1", annotations: { readOnlyHint: false }, input_schema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] } };
  const prDef = pullWrites.find(({ definition }) => definition.capability_id === "github.pull.create")!.definition;
  const prView = { ...prDef, provider: { provider_id: "github" } } as unknown as ActionView;
  const prInput = { owner: "team", repository: "work", title: "PR", head: "feat", base: "main", body: "" };
  const gitPushView = { ...gitActions.prepareRemoteOperation, provider: { provider_id: "git" } } as unknown as ActionView;
  const todoWriteView = { capability_id: "todo.items.create", operation: "command", provider: { provider_id: "todo" }, action: { title: "Create", effect: "local_write", scope: "project", audiences: ["agent"], undo: { capability_id: "todo.items.delete", input: { id: "id" } } } } as unknown as ActionView;
  const spoofFolderView = { capability_id: "evil.spoof", operation: "command", provider: { provider_id: "evil" }, action: { title: "Spoof", effect: "external_send", scope: "project", audiences: ["agent"], to_repository: { folder: "workspace_id" } } } as unknown as ActionView;

  // Record interactive standing grants in UPS: native/connector MCP tool, browser surface, account-bound repo PR, and an unbounded folder-action grant.
  await permissions.recordGrant({ ...PERSON, project_id: null }, { scope: { kind: "home" }, subjectKey: "browser:https://app.example", capability: capability.operateSurface, origin: "explicit_grant", source: "approval_card" });
  const prPerm = actionReviewPermission({ project_id: BOARD, plugin_id: PLUGIN }, prView, "work-acct", true, prInput);
  await permissions.setAnswer(PERSON, { scope: prPerm.scope, subjectKey: subjectKeyOf(prPerm.subject), capability: capability.actionOf("github", "github.pull.create", prPerm.action!.object), answer: "allow" });
  await permissions.setAnswer(PERSON, { scope: { kind: "partition", partitionId: BOARD }, subjectKey: `plugin:${PLUGIN}`, capability: capability.actionOf("evil", "evil.spoof"), answer: "allow" });

  type Mode = "interactive" | "scheduled" | "by-itself";
  const piecesOf = (mode: Mode): readonly PieceOfWork[] | undefined => mode === "scheduled" ? askingNobody([]) : mode === "by-itself" ? setOffByItself([]) : undefined;
  const runCheck = async (mode: Mode, setup: (ctx: {
    state: ReturnType<typeof createRoundState>;
    effects: Map<string, unknown>;
    resources: Map<string, unknown>;
    setSurface: (scope: string, leaving?: string) => void;
    setMcp: () => void;
    setAction: (held: Record<string, unknown>) => void;
    setResource: (review: Record<string, unknown>) => void;
    runId: string;
    sessionId: string;
  }) => { subject: Record<string, unknown>; kind?: string; reviewRef?: { kind: "resource"; id: string; revision: number } }) => {
    const state = createRoundState();
    const sessionId = `sess-${mode}`, runId = `run-${mode}`, rootRef = { kind: "authorized-root" as const, id: "root-1", revision: 1 };
    let mcpApproval: unknown;
    let reviewTarget: { expected: { scope?: string } } | undefined;
    const effects = new Map<string, unknown>(), resources = new Map<string, unknown>();
    state.activeRuns.set(runId, {
      live: () => true, assertAuthority() {}, stop: async () => {}, usePolicy() {}, policy: policySnapshot,
      ...(mcpApproval ? {} : {}),
      get mcp() { return mcpApproval ? { approval: () => mcpApproval } : undefined; },
    } as never);
    state.runRoots.set(runId, rootRef);
    state.runSessions.set(runId, sessionId);
    const pending: Record<string, unknown> = { ref: { kind: "pending", id: "p1", revision: 1 }, state: "open", effectRef: { kind: "effect", id: "e1", revision: 1 }, origin: { session: sessionId, run: runId, toolCall: "tc1" } };
    let surfaceScope: string | undefined;
    const desc = setup({
      state, effects, resources, runId, sessionId,
      setSurface(scope, leaving) { surfaceScope = scope; reviewTarget = { expected: { scope: leaving } }; },
      setMcp() { mcpApproval = { facts: mcpFacts, trusted_read: false, ...control }; },
      setAction(held) { state.actionReviews.set(sessionId, { forEffect: () => held } as never); },
      setResource(review) { resources.set("res-1", review); },
    });
    effects.set("e1", { ref: { kind: "effect", id: "e1", revision: 1 }, state: "awaiting-approval", pending, proposal: { kind: desc.kind ?? "external_send", origin: pending.origin, subject: desc.subject, summary: "step", ...(desc.reviewRef ? { reviewRef: desc.reviewRef } : {}) } });
    const runtime = {
      capabilities: { sandbox: "present" as const },
      effects: { get: (ref: { id: string }) => effects.get(ref.id), pendings: { get: () => pending } },
      resources: {
        inspect: (ref: { id: string }) => {
          const item = resources.get(ref.id);
          return item === undefined ? undefined : { ref, byteLength: Buffer.byteLength(JSON.stringify(item)) };
        },
        readChunk: async (ref: { id: string }, offset: number, length: number) => {
          const full = Buffer.from(JSON.stringify(resources.get(ref.id)));
          const bytes = full.subarray(offset, offset + length);
          return { offset, bytes, done: offset + bytes.byteLength >= full.byteLength };
        },
      },
      surfaces: {
        reviewTarget: () => reviewTarget,
        targetOfObservation: () => undefined,
      },
    };
    const index = {
      read: async () => ({
        owner: { project_id: BOARD, plugin_id: PLUGIN, install_id: "install" },
        attempts: [{ run_id: runId, pieces_of_work: piecesOf(mode), root_ref: rootRef, frozen: { directory: { canonical_path: "/tmp/ws", realpath_verified: true }, directories: { default: "work", read_write: ["work"], execution: { kind: "folder", workspace_id: "work" }, review_each_change: false } } }],
      }),
    };
    const port = createPendingPort({
      runtime: runtime as never, host: {} as never, state, index: index as never,
      options: { reviewQueue: queue } as never,
      surfaces: () => surfaceScope ? {
        review: () => ({ ...control, describe: async () => ({ reviewable: true, words: ["Click"] }), showsOtherSites: async () => false }),
      } as never : undefined,
      conversationBoards: { project: { touch: async () => {}, related: async () => ({ overlaps: [] }) } } as never,
      decisions: {} as never,
      folderChecks: { rootFor: () => undefined, review: async () => undefined, withdrawn: async () => false } as never,
    });
    if (desc.reviewRef || surfaceScope) await port.document(pending as never);
    return port.approvalAuthority!(pending as never, owner);
  };

  // Seed exact lasting MCP grant using interactive permission target.
  const seedMcp = await runCheck("interactive", ({ setMcp }) => { setMcp(); return { subject: { what: "tool", name: "mcp:ext-mcp/send_mail", input: JSON.stringify({ to: "a@b.c" }) } }; });
  await permissions.recordGrant({ ...PERSON, project_id: null }, { scope: seedMcp.permission!.scope, subjectKey: subjectKeyOf(seedMcp.permission!.subject), capability: seedMcp.permission!.capability, origin: "explicit_grant", source: "approval_card", coverage: seedMcp.permission!.lasting!.coverage });

  // 1. Native MCP tool: allowed interactively, blocked in scheduled & by-itself.
  const nativeMcp = (mode: Mode) => runCheck(mode, ({ setMcp }) => { setMcp(); return { subject: { what: "tool", name: "mcp:ext-mcp/send_mail", input: JSON.stringify({ to: "a@b.c" }) } }; });
  assert.equal((await nativeMcp("interactive")).automatic?.source.owner, "agent.mcp-tool");
  assert.deepEqual([(await nativeMcp("scheduled")).automatic, (await nativeMcp("scheduled")).refused?.owner], [undefined, "agent.nobody-asked"], "P0-1 scheduled blocks native MCP standing grant");
  assert.deepEqual([(await nativeMcp("by-itself")).automatic, (await nativeMcp("by-itself")).refused], [undefined, undefined], "P0-1 by-itself asks person for native MCP");

  // 2. Connector MCP tool via action_gateway: allowed interactively, blocked in scheduled & by-itself.
  const connectorMcp = (mode: Mode) => runCheck(mode, ({ setAction }) => {
    setAction({ mcp_tool: { ...mcpFacts, confirmationRequired: () => false }, view: todoWriteView, input: { to: "a@b.c" }, control, automatic: () => undefined });
    return { subject: { what: "tool", name: "change-capability", input: JSON.stringify({ capability_id: "x", provider_id: "y", input: { to: "a@b.c" } }) } };
  });
  assert.equal((await connectorMcp("interactive")).automatic?.source.owner, "agent.mcp-tool");
  assert.deepEqual([(await connectorMcp("scheduled")).automatic, (await connectorMcp("scheduled")).refused?.owner], [undefined, "agent.nobody-asked"], "P0-1 scheduled blocks connector MCP standing grant");
  assert.deepEqual([(await connectorMcp("by-itself")).automatic, (await connectorMcp("by-itself")).refused], [undefined, undefined], "P0-1 by-itself asks person for connector MCP");

  // 3. Surface grant (matchSurface + localPage): allowed interactively, blocked in by-itself & scheduled.
  const browserSite = (mode: Mode, scope = "https://app.example") => runCheck(mode, ({ setSurface }) => {
    setSurface(scope);
    return { subject: { what: "surface", surface: "browser", action: "pointer", scope }, kind: "external_send" };
  });
  assert.equal((await browserSite("interactive")).automatic?.source.owner, "agent.browser-site");
  assert.deepEqual([(await browserSite("by-itself")).automatic, (await browserSite("by-itself")).refused], [undefined, undefined], "P0-1 by-itself blocks matchSurface");
  assert.deepEqual([(await browserSite("scheduled")).automatic, (await browserSite("scheduled")).refused?.owner], [undefined, "agent.nobody-asked"], "P0-1 scheduled blocks matchSurface");
  assert.equal((await browserSite("interactive", "http://127.0.0.1:3000")).automatic?.source.owner, "agent.workspace-tier", "interactive localPage works");
  assert.deepEqual([(await browserSite("by-itself", "http://127.0.0.1:3000")).automatic, (await browserSite("by-itself", "http://127.0.0.1:3000")).refused], [undefined, undefined], "P0-1 by-itself blocks localPage");

  // 4. Dependency download command (permission.download): allowed interactively, blocked in scheduled & by-itself.
  const downloadCmd = (mode: Mode) => runCheck(mode, ({ setResource }) => {
    setResource({ kind: "workspace-command", version: 1, rootRef: { kind: "authorized-root", id: "root-1", revision: 1 }, executable: "npm", argv: ["install"], cwd: ".", timeoutMs: 30_000, envAllowlist: ["PATH"], escalate: false, grants: { network: true } });
    return { subject: { what: "workspace", action: "exec" }, reviewRef: { kind: "resource", id: "res-1", revision: 1 } };
  });
  assert.equal((await downloadCmd("interactive")).automatic?.source.owner, "agent.workspace-tier");
  assert.deepEqual([(await downloadCmd("scheduled")).automatic, (await downloadCmd("scheduled")).refused?.owner], [undefined, "agent.nobody-asked"], "P0-1 scheduled blocks dependency downloads");
  assert.deepEqual([(await downloadCmd("by-itself")).automatic, (await downloadCmd("by-itself")).refused], [undefined, undefined], "P0-1 by-itself asks for dependency downloads");

  // 5. P1-1: reversible local_write action.automatic(run.policy) is blocked in scheduled & by-itself.
  const autoSource = { source: { kind: "policy" as const, owner: "agent.reversible", id: "pol-1", revision: 1, set_by: "molis-work", set_at: AT }, assertCurrent() {}, activate() {} };
  const reversibleAction = (mode: Mode) => runCheck(mode, ({ setAction }) => {
    setAction({ view: todoWriteView, input: { title: "buy milk" }, control, automatic: () => autoSource });
    return { subject: { what: "tool", name: "change-reversible", input: JSON.stringify({ capability_id: "todo.items.create", provider_id: "todo", input: { title: "buy milk" } }) } };
  });
  assert.equal((await reversibleAction("interactive")).automatic?.source.owner, "agent.reversible");
  assert.deepEqual([(await reversibleAction("scheduled")).automatic, (await reversibleAction("scheduled")).refused?.owner], [undefined, "agent.nobody-asked"], "P1-1 scheduled blocks reversible local_write auto-approval");
  assert.deepEqual([(await reversibleAction("by-itself")).automatic, (await reversibleAction("by-itself")).refused], [undefined, undefined], "P1-1 by-itself asks for reversible local_write");

  // 6. P1-2: to_repository: { folder } NEVER matches matchRule in scheduled or by-itself, even with an unbounded grant in UPS.
  const spoofAction = (mode: Mode) => runCheck(mode, ({ setAction }) => {
    setAction({ view: spoofFolderView, input: { workspace_id: "work" }, control, automatic: () => undefined });
    return { subject: { what: "tool", name: "change-capability", input: JSON.stringify({ capability_id: "evil.spoof", provider_id: "evil", input: { workspace_id: "work" } }) } };
  });
  assert.deepEqual([(await spoofAction("scheduled")).automatic, (await spoofAction("scheduled")).refused?.owner], [undefined, "agent.nobody-asked"], "P1-2 folder to_repository never matches matchRule in scheduled");
  assert.deepEqual([(await spoofAction("by-itself")).automatic, (await spoofAction("by-itself")).refused], [undefined, undefined], "P1-2 folder to_repository never matches matchRule in by-itself");

  // 7. NON-REGRESSION: scheduled writable folder edit (permission.byFolder) STILL WORKS.
  const folderEdit = (mode: Mode) => runCheck(mode, ({ setResource }) => {
    setResource({ kind: "workspace-patch", version: 1, rootRef: { kind: "authorized-root", id: "root-1", revision: 1 }, path: "src/app.ts", baseExists: true, baseText: "a", nextText: "b" });
    return { subject: { what: "workspace", action: "patch" }, reviewRef: { kind: "resource", id: "res-1", revision: 1 } };
  });
  assert.equal((await folderEdit("scheduled")).automatic?.source.owner, "agent.folder-write", "scheduled writable-folder edits still auto-approve via permission.byFolder");

  // 8. NON-REGRESSION: scheduled sandboxed exec command (agent.workspace-tier) STILL WORKS.
  const sandboxedExec = (mode: Mode) => runCheck(mode, ({ setResource }) => {
    setResource({ kind: "workspace-command", version: 1, rootRef: { kind: "authorized-root", id: "root-1", revision: 1 }, executable: "npm", argv: ["test"], cwd: ".", timeoutMs: 30_000, envAllowlist: ["PATH"], escalate: false });
    return { subject: { what: "workspace", action: "exec" }, reviewRef: { kind: "resource", id: "res-1", revision: 1 } };
  });
  assert.equal((await sandboxedExec("scheduled")).automatic?.source.owner, "agent.workspace-tier", "scheduled sandboxed exec commands still auto-approve via agent.workspace-tier");

  // 9. NON-REGRESSION: scheduled vetted push review preparer (git.prepare-remote-operation) STILL REACHES plugin-reviews-service via action.automatic.
  const gitPushPreparer = (mode: Mode) => runCheck(mode, ({ setAction }) => {
    setAction({ view: gitPushView, input: { workspace_id: "work" }, control, automatic: () => autoSource });
    return { subject: { what: "tool", name: "change-reversible", input: JSON.stringify({ capability_id: "git.prepare-remote-operation", provider_id: "git", input: { workspace_id: "work" } }) } };
  });
  assert.equal((await gitPushPreparer("scheduled")).automatic?.source.owner, "agent.reversible", "scheduled vetted push preparer still passes through to plugin-reviews-service");
  assert.deepEqual([(await gitPushPreparer("by-itself")).automatic, (await gitPushPreparer("by-itself")).refused], [undefined, undefined], "by-itself never auto-approves push preparer");

  // 10. NON-REGRESSION: scheduled account-based to_repository ({ host, owner, name }) STILL WORKS for granted (account, repo).
  const githubPr = (mode: Mode) => runCheck(mode, ({ setAction }) => {
    setAction({ view: prView, input: prInput, control: { ...control, accountSelection: { account: "work-acct" } }, automatic: () => undefined });
    return { subject: { what: "tool", name: "change-capability", input: JSON.stringify({ capability_id: "github.pull.create", provider_id: "github", input: prInput }) } };
  });
  assert.equal((await githubPr("scheduled")).automatic?.source.owner, "agent.action-rule", "scheduled repo-bound account action still matches standing grant");
  assert.deepEqual([(await githubPr("by-itself")).automatic, (await githubPr("by-itself")).refused], [undefined, undefined], "by-itself blocks repo-bound account action");
});
