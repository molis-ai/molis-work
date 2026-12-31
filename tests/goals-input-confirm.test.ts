import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { undoInput } from "./fixtures/declared-undo.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { issuePluginCaller, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { GOALS_PLUGIN_ID, goalsActions, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { addProjectFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
const PERMISSIONS = ["goals:read", "goals:write", "context-ledger:write"];
const message = (id: string) => ({ kind: "feed_item", id });

/**
 * `goals.attach.create` is the one way an object becomes a Goal: the platform's conversion calls it for the person, and an object's own plugin
 * (today Feed, when an item is promoted) for whoever asked. Goals makes the Goal and its input in that call; the caller writes nothing of Goals'.
 */
test("a Goal made from an object takes it as its input, once per request, under the caller's identity and under Goals' own policy", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-attach-create-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Inputs", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let denied = false;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: (_caller, view) =>
    denied && view.capability_id === goalsActions.attachCreate.capability_id ? { available: false, code: "actions.plugin_disabled", reason: "Goals 已停用" } : { available: true } });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, locale: "zh", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PERMISSIONS };
  const actions = host.actionClient(ref), bound = bindActionClient(actions, () => caller);
  const receipts = (goal_id: string) => host.withProject(ref, runtime => goalApplicationOf(runtime).goalInputs.list().filter(receipt => receipt.goal_id === goal_id));
  const goals = async () => (await bound.invoke(goalsActions.list, { limit: 100 })).goals.map(goal => goal.goal_id);
  const input = { subject: message("item-1"), name: "接收输入", request_id: "one", read: { title: "一条消息", revision: "3" } };
  const goalOf = (result: { targets: Array<{ kind: string; id: string }> }) => { assert.equal(result.targets[0]?.kind, "goal"); return result.targets[0]!.id; };
  try {
    const first = goalOf(await bound.invoke(goalsActions.attachCreate, input));
    const made = await bound.invoke(goalsActions.contract, { goal_id: first });
    assert.deepEqual([made.goal.title, made.goal.outcome, (await bound.invoke(goalsActions.state, { goal_id: first })).intent.source_kind], ["接收输入", "接收输入", "web"]);
    assert.ok(made.goal.why.includes("一条消息"), "the Goal says what it came from");
    const [receipt] = await receipts(first);
    assert.deepEqual([receipt!.source_type, receipt!.source_ref, receipt!.input_name, receipt!.state, receipt!.created_by],
      [GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef(message("item-1")), "一条消息", "confirmed", "web-user"]);

    // The same request gives the same Goal and adds no receipt; another request makes another Goal.
    assert.equal(goalOf(await bound.invoke(goalsActions.attachCreate, input)), first);
    assert.equal((await receipts(first)).length, 1);
    const otherLocale = bindActionClient(actions, () => ({ ...caller, locale: "ja" }));
    assert.equal(goalOf(await otherLocale.invoke(goalsActions.attachCreate, { ...input, subject: { id: input.subject.id, kind: input.subject.kind } })), first);
    for (const change of [
      { name: "Different goal" }, { read: { ...input.read, title: "Different title" } },
      { read: { ...input.read, excerpt: "Different outcome" } }, { subject: message("item-2") },
    ]) {
      await assert.rejects(otherLocale.invoke(goalsActions.attachCreate, { ...input, ...change }), { code: "goals.request.idempotency_key_reused" });
    }
    assert.deepEqual(await goals(), [first]);
    assert.deepEqual(await receipts(first), [receipt]);
    assert.deepEqual((await bound.invoke(goalsActions.contract, { goal_id: first })).goal, made.goal);

    // A person naming a goal from an untitled item still chose that name. The language never overrides their words.
    const untitled = { ...input, request_id: "untitled", read: { title: "" } };
    const named = goalOf(await bound.invoke(goalsActions.attachCreate, untitled));
    await assert.rejects(otherLocale.invoke(goalsActions.attachCreate, { ...untitled, name: "Another name" }), { code: "goals.request.idempotency_key_reused" });
    assert.equal((await bound.invoke(goalsActions.contract, { goal_id: named })).goal.title, input.name);

    const manual = { title: "Review", why: "From the team", idempotency_key: "manual" };
    const direct = await bound.invoke(goalsActions.create, manual);
    await assert.rejects(otherLocale.invoke(goalsActions.create, { ...manual, why: "Different reason" }), { code: "goals.request.idempotency_key_reused" });
    assert.equal((await bound.invoke(goalsActions.contract, { goal_id: direct.goal.goal_id })).goal.why, manual.why);
    const second = goalOf(await bound.invoke(goalsActions.attachCreate, { ...input, request_id: "two" }));
    assert.notEqual(second, first);

    // A Goal the person has put away is not handed out again: the same request makes a fresh one, and keeps to it.
    await bound.invoke(goalsActions.trash, { goal_id: first, trashed: true, reason: "Not needed", idempotency_key: "trash-first" });
    const fresh = goalOf(await bound.invoke(goalsActions.attachCreate, input));
    assert.ok(![first, second].includes(fresh));
    assert.equal(goalOf(await bound.invoke(goalsActions.attachCreate, input)), fresh);
    assert.equal((await receipts(fresh)).length, 1);

    // The caller's identity, project and authority come from its context, never from the input.
    const claimed = goalOf(await bound.invoke(goalsActions.attachCreate, { ...input, request_id: "claimed", actor_id: "forged", project_id: "foreign" } as never));
    assert.equal((await receipts(claimed))[0]?.created_by, "web-user");
    assert.doesNotMatch(JSON.stringify(await receipts(claimed)), /forged|foreign/);
    const before = await goals();
    await assert.rejects(actions.invoke({ ...caller, project_id: "foreign" }, goalsActions.attachCreate, { ...input, request_id: "foreign" }), { code: "actions.scope_mismatch" });
    await assert.rejects(actions.invoke({ ...caller, permissions: ["goals:read"] }, goalsActions.attachCreate, { ...input, request_id: "read-only" }), { code: "actions.forbidden" });
    denied = true;
    await assert.rejects(bound.invoke(goalsActions.attachCreate, { ...input, request_id: "denied" }), { code: "actions.plugin_disabled" });
    denied = false;
    assert.deepEqual(await goals(), before, "a refused call made nothing");

    // Only the person's call confirms the input; the assistant, an Agent, a workflow and an MCP client propose it, and the Goal is the Runtime's.
    const asRuntime = { actor_id: "runtime:maker", audit_actor_id: "runtime:maker:session", runtime_session_id: "session", project_id: project.project_id, permissions: PERMISSIONS };
    for (const audience of ["agent", "workflow", "mcp"] as const) {
      const other = goalOf(await actions.invoke({ ...asRuntime, audience, principal: simulatedPrincipal(audience, asRuntime.actor_id) }, goalsActions.attachCreate, { ...input, request_id: `by-${audience}` }) as never);
      assert.deepEqual((await receipts(other)).map(item => [item.state, item.created_by]), [["proposed", "runtime:maker:session"]], audience);
      assert.equal((await bound.invoke(goalsActions.state, { goal_id: other })).intent.source_kind, "runtime", audience);
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

/**
 * An input the assistant, an Agent, a workflow or an MCP client proposed stays `proposed` until the person says so in Goals
 * (specs/archive/repository-anti-corruption §1, 2026-10-10): `goals.inputs.accept` is the person's alone, and the person can also take the
 * proposal off the Goal with `goals.inputs.release`.
 */
test("an input an Agent proposed waits for the person, who alone accepts it, and who can remove it instead", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-input-accept-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Accept", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PERMISSIONS };
  const agent: ActionCallContext = { actor_id: "runtime:proposer", audit_actor_id: "runtime:proposer:session", runtime_session_id: "session",
    audience: "agent", principal: { kind: "assistant" }, project_id: project.project_id, permissions: PERMISSIONS };
  const actions = host.actionClient(ref), asPerson = bindActionClient(actions, () => person), asAgent = bindActionClient(actions, () => agent);
  const receipts = (goal_id: string) => host.withProject(ref, runtime => goalApplicationOf(runtime).goalInputs.list().filter(receipt => receipt.goal_id === goal_id));
  const input = (id: string) => ({ goal_id: "ACCEPT-GOAL", subject: message(id), title: "一条消息" });
  const sourceOf = (id: string) => goalPluginObjectRef(message(id));
  try {
    await asPerson.invoke(goalsActions.create, { goal_id: "ACCEPT-GOAL", title: "接收提议", idempotency_key: "create" });
    await asPerson.invoke(goalsActions.create, { goal_id: "OTHER-GOAL", title: "另一个目标", idempotency_key: "create-other" });
    await assert.rejects(asAgent.invoke(goalsActions.inputsBind, { ...input("item-a"), subject: { kind: "material_snapshot", id: "unverified" } }),
      { code: "actions.input_invalid", text_key: "goals.error.fixed-version-required" });
    const { binding: proposed } = await asAgent.invoke(goalsActions.inputsBind, input("item-a"));
    assert.equal(proposed.state, "proposed");
    assert.deepEqual(await asAgent.invoke(goalsActions.inputsBind, input("item-a")), { binding: proposed, replayed: true });

    // Accepting is the person's alone, whoever else holds the Goals grants.
    for (const audience of ["agent", "workflow", "mcp"] as const)
      await assert.rejects(actions.invoke({ ...agent, audience }, goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id }), { code: "actions.forbidden" }, audience);
    await assert.rejects(actions.invoke({ ...person, permissions: ["goals:read"] }, goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id }), { code: "actions.forbidden" });
    assert.deepEqual((await receipts("ACCEPT-GOAL")).map(receipt => receipt.state), ["proposed"]);

    // The receipt is found under its own Goal.
    await assert.rejects(asPerson.invoke(goalsActions.inputsAccept, { goal_id: "OTHER-GOAL", binding_id: proposed.binding_id }), { code: "goals.not_found" });
    await assert.rejects(asPerson.invoke(goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id: "no-such-binding" }), { code: "goals.not_found" });
    await assert.rejects(asPerson.invoke(goalsActions.inputsAccept, { goal_id: "MISSING", binding_id: proposed.binding_id }), { code: "goals.not_found" });

    // The person accepts it: the same receipt, confirmed and theirs from now on. An actor claimed in the input is dropped before Goals sees the call.
    const accepted = await asPerson.invoke(goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id, actor_id: "forged" } as never);
    assert.doesNotMatch(JSON.stringify([accepted, await receipts("ACCEPT-GOAL")]), /forged/);
    assert.deepEqual([accepted.replayed, accepted.binding.binding_id, accepted.binding.state, accepted.binding.subject], [false, proposed.binding_id, "confirmed", message("item-a")]);
    assert.deepEqual((await receipts("ACCEPT-GOAL")).map(receipt => [receipt.state, receipt.created_by, receipt.source_ref]), [["confirmed", "web-user", sourceOf("item-a")]]);
    // Accepting again changes nothing; proposing it again, by anyone, returns the confirmed receipt.
    assert.deepEqual(await asPerson.invoke(goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id }), { binding: accepted.binding, replayed: true });
    assert.deepEqual(await asAgent.invoke(goalsActions.inputsBind, input("item-a")), { binding: accepted.binding, replayed: true });

    // The person linking what was only proposed to them accepts it, too.
    const { binding: waiting } = await asAgent.invoke(goalsActions.inputsBind, { ...input("item-c"), goal_id: "OTHER-GOAL", read_revision: "a".repeat(64) });
    const linked = await asPerson.invoke(goalsActions.inputsBind, { goal_id: "OTHER-GOAL", subject: message("item-c"), title: "一条消息", read_revision: "b".repeat(64) });
    assert.deepEqual([linked.binding.binding_id, linked.binding.state, linked.replayed], [waiting.binding_id, "confirmed", false]);
    // What counts from then on is the version the person read, not the one the proposer had.
    assert.deepEqual([waiting.snapshot_digest, linked.binding.snapshot_digest, (await receipts("OTHER-GOAL"))[0]!.snapshot_digest], ["a", "b", "b"].map(one => `sha256:${one.repeat(64)}`));

    // The person can turn a proposal down: the receipt stays as history and no longer counts, and it cannot be accepted afterwards.
    const { binding: declined } = await asAgent.invoke(goalsActions.inputsBind, input("item-b"));
    assert.equal((await asPerson.invoke(goalsActions.inputsRelease, { goal_id: "ACCEPT-GOAL", binding_id: declined.binding_id })).released, true);
    assert.deepEqual((await receipts("ACCEPT-GOAL")).map(item => [item.source_ref, item.state]), [[sourceOf("item-a"), "confirmed"], [sourceOf("item-b"), "inactive"]]);
    await assert.rejects(asPerson.invoke(goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id: declined.binding_id }), { code: "goals.input_released" });
    assert.deepEqual(await asPerson.invoke(goalsActions.inputsRelease, { goal_id: "ACCEPT-GOAL", binding_id: declined.binding_id }), { released: false });
    // What was turned down can be proposed afresh, as a new receipt.
    const { binding: again } = await asAgent.invoke(goalsActions.inputsBind, input("item-b"));
    assert.notEqual(again.binding_id, declined.binding_id);
    assert.equal(again.state, "proposed");

    // Others withdraw what they proposed; what the person confirmed is taken off only by the person.
    assert.equal((await asAgent.invoke(goalsActions.inputsRelease, { goal_id: "ACCEPT-GOAL", binding_id: again.binding_id })).released, true);
    await assert.rejects(asAgent.invoke(goalsActions.inputsRelease, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id }), { code: "goals.input_confirmed" });
    assert.deepEqual((await receipts("ACCEPT-GOAL")).filter(item => item.state !== "inactive").map(item => item.source_ref), [sourceOf("item-a")]);
    assert.equal((await asPerson.invoke(goalsActions.inputsRelease, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id })).released, true);
    assert.deepEqual((await receipts("ACCEPT-GOAL")).filter(item => item.state !== "inactive"), []);
    await assert.rejects(asPerson.invoke(goalsActions.inputsRelease, { goal_id: "OTHER-GOAL", binding_id: again.binding_id }), { code: "goals.not_found" });

    // The person takes back what an Agent proposed or withdrew; what they settled since stays as they left it.
    const suggested = await asAgent.invoke(goalsActions.inputsBind, input("item-d")), { binding_id } = suggested.binding;
    const withdraw = undoInput(goalsActions.inputsBind, goalsActions.inputsRelease, suggested);
    const withdrawn = await asPerson.invoke(goalsActions.inputsRelease, withdraw);
    const putBack = undoInput(goalsActions.inputsRelease, goalsActions.inputsRestore, withdrawn);
    assert.equal((await asPerson.invoke(goalsActions.inputsRestore, putBack)).binding.state, "proposed");
    await assert.rejects(asPerson.invoke(goalsActions.inputsRestore, putBack), { code: "actions.conflict" });
    await asPerson.invoke(goalsActions.inputsAccept, { goal_id: "ACCEPT-GOAL", binding_id });
    await assert.rejects(asPerson.invoke(goalsActions.inputsRelease, withdraw), { code: "actions.conflict", text_key: "goals.error.undo-changed" });
    await assert.rejects(asAgent.invoke(goalsActions.inputsRestore, { goal_id: "ACCEPT-GOAL", binding_id: proposed.binding_id, state: "confirmed" }), { code: "actions.forbidden" });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// Decision 91: a name is stored exactly as given, however long.
const NAMES = [
  { name: "the 200th unit is half of a character", given: "a" + "😀".repeat(150) },
  { name: "multi-line, far beyond the old 200", given: `第一行 😀\n第二行 ${"名".repeat(3000)}` },
  { name: "short", given: "名字" },
];

test("RAC-1888 a bound name and the name of a Goal made from an object are stored whole, as given", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "goals-input-names-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Names", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["goals:read", "goals:write", "context-ledger:write"] };
  const bound = bindActionClient(host.actionClient(ref), () => person);
  const stored = (binding_id: string) => host.withProject(ref, runtime => goalApplicationOf(runtime).goalInputs.list().find(item => item.binding_id === binding_id)?.input_name);
  try {
    await bound.invoke(goalsActions.create, { goal_id: "NAME-GOAL", title: "接收名字", idempotency_key: "create" });
    for (const [index, c] of NAMES.entries()) {
      await t.test(`bind: ${c.name}`, async () => {
        const made = await bound.invoke(goalsActions.inputsBind, { goal_id: "NAME-GOAL", subject: { kind: "presentation", id: `deck-${index}` }, title: c.given });
        assert.equal(made.binding.title, c.given);
        assert.equal(await stored(made.binding.binding_id), c.given);
      });
      await t.test(`create: ${c.name}`, async () => {
        const { targets } = await bound.invoke(goalsActions.attachCreate, { subject: { kind: "feed_item", id: `item-${index}` }, name: c.given, request_id: `name-${index}`, read: { title: c.given } });
        assert.equal((await bound.invoke(goalsActions.contract, { goal_id: targets[0]!.id })).goal.title, c.given);
        const kept = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalInputs.list().find(item => item.goal_id === targets[0]!.id));
        assert.equal(kept?.input_name, c.given);
      });
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});


test("AC-T4-01 AC-T4-02 AC-T4-03 AC-T4-04 AC-T4-05 a Goal's source change is decided by the person on the exact reviewed file version", { timeout: 60_000 }, async t => {
  const served = await openTestHome(t);
  const project = await served.createProject("Follow original", [builtinPluginUuid("goals")]);
  const goalId = "SOURCE-REVIEW";
  const permissions = ["goals:read", "goals:write", "goals:decide", "workspace:read"];
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
  const host: MolisWorkLocalHost = served.host;
  const actions = host.actionClient(project.reference), user = bindActionClient(actions, () => person);
  const folder = await mkdtemp(join(tmpdir(), "goals-review-source-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { workspace_id } = await addProjectFolder(served.web, project.project_id, folder);
  const file = join(folder, "source.txt");
  const write = async (text: string) => {
    await writeFile(file, text);
    return createHash("sha256").update(text).digest("hex");
  };
  await user.invoke(goalsActions.create, { goal_id: goalId, title: "Read the original", idempotency_key: "create" });
  const original = await write("First version");
  const { binding } = await user.invoke(goalsActions.inputsBind, { goal_id: goalId, subject: { kind: "workspace_file", id: `${workspace_id}:source.txt` },
    title: "source.txt", read_revision: original });
  const stored = () => host.withProject(project.reference, runtime => goalApplicationOf(runtime).goalInputs.list().find(row => row.binding_id === binding.binding_id)!);
  const projectApprovals = `/projects/${project.project_id}/api/project-approvals`;
  const review = (old: string, observed: string, note?: string) => served.web.post<ReviewRequest>(`${projectApprovals}/request`, {
    action: { capability_id: goalsActions.inputsReviewChange.capability_id, provider_id: GOALS_PLUGIN_ID },
    request_id: binding.binding_id, draft: { goal_id: goalId, expected_old_digest: `sha256:${old}`, observed_new_digest: `sha256:${observed}`, ...(note ? { note } : {}) },
  });
  const decide = (offer: ReviewRequest, choice_id: "adopt_latest" | "remove", request_key = randomUUID()) =>
    served.web.post<{ record: ProjectTrustedDecision; replayed: boolean }>(`${projectApprovals}/decide`, { reference: offer.reference, choice_id, request_key });

  const next = await write("Second version");
  const proposed = { goal_id: goalId, binding_id: binding.binding_id, decision: "adopt_latest", expected_old_digest: `sha256:${original}`, observed_new_digest: `sha256:${next}` } as const;
  const plugin = { plugin_id: GOALS_PLUGIN_ID, install_id: "source-review-test", actor_id: person.actor_id, project_id: project.project_id,
    declaration: { manifest: goalsManifest }, assertActive: () => undefined };
  t.after(issuePluginCaller(plugin, permissions));
  for (const audience of ["agent", "workflow", "mcp", "plugin"] as const) {
    const caller: ActionCallContext = audience === "plugin"
      ? { ...person, audience, principal: { kind: "plugin", plugin_uuid: plugin.plugin_id }, host_plugin: plugin, plugin_install_id: plugin.install_id }
      : { ...person, audience };
    const visible = await actions.discover(caller);
    assert.ok(!visible.some(row => row.capability_id === goalsActions.inputsReviewChange.capability_id), audience);
    await assert.rejects(actions.invoke(caller, goalsActions.inputsReviewChange, proposed), { code: "actions.forbidden" }, audience);
  }
  await assert.rejects(user.invoke(goalsActions.inputsReviewChange, proposed), { code: "actions.forbidden" });
  assert.equal((await stored()).snapshot_digest, `sha256:${original}`);

  const oldOffer = await review(original, next);
  const latest = await write("Third version");
  await assert.rejects(decide(oldOffer, "adopt_latest"), { code: "actions.conflict" });
  assert.equal((await stored()).snapshot_digest, `sha256:${original}`);
  const note = "字".repeat(201) + "\n复核备注的结尾📝";
  const matching = await review(original, latest, note);
  const choiceKey = randomUUID();
  const adoption = await decide(matching, "adopt_latest", choiceKey);
  assert.equal(adoption.replayed, false);
  const repeated = await decide(matching, "adopt_latest", choiceKey);
  assert.equal(repeated.replayed, true);
  assert.equal(repeated.record.decision_id, adoption.record.decision_id);
  assert.deepEqual(adoption.record.review.requirements, []);
  assert.match(adoption.record.outcome_digest ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.equal((await stored()).snapshot_digest, `sha256:${latest}`);
  const savedReason = (await stored()).reason;
  assert.match(savedReason, /^你已复核来源变更/);
  assert.ok(savedReason.endsWith(": " + note), "the decision stores the entire review note");

  const final = await write("Fourth version");
  await assert.rejects(review(original, final), { code: "actions.conflict" });
  assert.equal((await stored()).snapshot_digest, `sha256:${latest}`);
  const removal = await review(latest, final);
  const removed = await decide(removal, "remove");
  assert.deepEqual(removed.record.review.requirements, []);
  const history = await user.invoke(goalsActions.events, { goal_id: goalId });
  const decisions = history.events.flatMap(event => event.kind === "system" && event.payload.operation === "user_decision" ? [event.payload] : []);
  assert.deepEqual(decisions.map(event => event.governance_decision_id), [adoption.record.decision_id, removed.record.decision_id]);
  for (const decision of decisions) {
    assert.deepEqual(decision.effects, []);
    assert.equal(decision.accepts_requirements, false);
    assert.deepEqual(decision.scope.requirement_ids, []);
    assert.equal(decision.scope.action, null);
    assert.equal(decision.scope.event_ids.length, 1);
    assert.match(decision.conclusion, new RegExp(binding.binding_id));
  }
  assert.equal((await stored()).state, "inactive");
  assert.equal(await readFile(file, "utf8"), "Fourth version");
});
