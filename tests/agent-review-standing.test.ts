import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
// S-22 (PA-22) and 105-1a: lasting command rules and the efficient workspace tier, answered from the owner's permission target.
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentReviewDocument, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentReviewQueue, commandPermission, folderWritePermission, type ReviewPermission } from "@molis-ai/molis-work-service-agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { commandRounds } from "./fixtures/command-round.js";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BOARD = "board-coding", PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", AT = "2026-09-24T00:00:00.000Z";
const PERSON = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: BOARD };

/** The execution owner's reading of a command, as the Prologue adapter takes it from the runtime's published plan. */
const permissionOf = (document: AgentReviewDocument, rulesAllowed = true): ReviewPermission | undefined => document.kind !== "command" ? undefined
  : commandPermission({ project_id: BOARD, plugin_id: PLUGIN }, { executable: document.command, argv: document.args, cwd: document.cwd,
    envAllowlist: document.env_allowlist ?? [], timeoutMs: document.timeout_ms, escalate: document.escalate !== false,
    ...(document.grants ? { grants: document.grants } : {}) }, rulesAllowed);

function harness(options: { sandboxed?: boolean } = {}) {
  const permissions = testPermissionService();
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

test("105-1a: a round with an explicit work selection gets no lasting rule and no tier answer", async () => {
  const { queue, permissions } = harness();
  await permissions.setProjectTrustTier(PERSON, BOARD, "workspace-auto");
  const document: AgentReviewDocument = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false, session_rule_blocked: true };
  const permission = permissionOf(document, false)!;
  assert.equal(permission.lasting, undefined);
  assert.equal(await queue.matchRule(permission, true), undefined);
});

test("SAI-06/08: revocation after acceptance retains the decision without establishing lasting approval", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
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
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date(AT) });
  const document: AgentReviewDocument = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false };
  queue.request({ review_id: "uncertain", reference: { owner: { kind: "agent-review", project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: "uncertain", version: "proposal-1" }, project_id: BOARD, plugin_id: PLUGIN,
    run: { run_id: "run-s1", session_id: "s1" }, kind: "command", requested_at: AT, document });
  queue.registerDecisionHandler("uncertain", async (input, commit) => {
    await commit(); return queue.deliveryFailed(input.review_id, "Original owner did not confirm acceptance");
  }, { permission: permissionOf(document) });
  const result = await queue.respond({ review_id: "uncertain", version: "proposal-1", decision: "approve", actor_id: "alice", remember: "permanent" }, { async beforeEffect() {}, assertCurrent() {} });
  assert.ok(result.delivery_error); assert.equal(result.status, "approved", "the original decision is retained for reconciliation");
  assert.equal(await queue.matchRule(permissionOf(document)!, true), undefined, "uncertainty grants no standing authority");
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
test("105-1: in a read-write folder an instruction file the AI writes is still asked, and nothing is written before the person decides", { skip: process.platform !== "darwin" && "needs the macOS system sandbox", timeout: 60_000 }, async t => {
  const f = await commandRounds(t);
  const asked = await f.next(await f.start("Write the project instructions", [{ write: { path: "AGENTS.md", text: "# Instructions\n" } }]));
  assert.equal(asked.review?.kind, "text-edit", "the instruction file is asked");
  assert.equal(f.queue.receipt(asked.review!.review_id)?.status, "pending");
  await assert.rejects(readFile(join(f.directory, "AGENTS.md"), "utf8"), { code: "ENOENT" });
});

// 105-1a #approval-checks: the platform knows no plugin by name. Two plugin ids it has never seen get the same rule and tier answers.
test("105-1a: two unseen plugins get the same lasting-rule and workspace-tier answers without the platform naming either", async () => {
  const permissions = testPermissionService();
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
