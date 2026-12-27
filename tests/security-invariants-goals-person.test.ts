import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, type ActionCallContext, type FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { issuePluginCaller, LocalProjectDatabase, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { FEED_PLUGIN_ID, feedItemActions, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { WORKFLOWS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-workflows";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { goalApplicationOf, seedBoard } from "./fixtures/goal-application.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { openWorkflowsHome } from "./fixtures/workflows-home.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";

/**
 * S-99 (provisional number: the table's next free one is taken when this merges, and the text, the test names and the spec follow it).
 * Goals reads who asked only from the trusted caller: the person's own call, or the call Feed's own promotion made through its action directory
 * for the person's own direct call, about a `feed_item`. Any other plugin handing in for the person — Workflows running a step after the person
 * pressed Start, a third party holding `actions:delegate` — proposes: it cannot name the creation channel, an unnamed one is the Runtime's, and
 * the input of a Goal it makes from an object waits for the person.
 */

const PROJECT = "project-goals-person";
const THIRD_PARTY = "87f75554-c5b1-4c80-b873-67a5cb314af5";

test("S-99 Goals takes the person only from the source owner's delegation: another plugin handing in for the person proposes and names no channel", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-goals-person-"));
  const databasePath = join(home, "project.db");
  // The third party is a real plugin enabled in the project (batch 113 #2627: what a call it hands in reaches is asked of it too); it has no
  // action of its own, so the same-named promotion below is the only one under its id.
  const thirdParty: PluginDefinition = { manifest: { plugin_uuid: THIRD_PARTY, name: "third-party",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } }, async start() { return {}; } };
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [thirdParty] } });
  try {
    seedBoard(databasePath, PROJECT);
    const seed = new LocalProjectDatabase(databasePath);
    const source = (await createLocalFeedSourceService(seed.db, PROJECT).register({ kind: "web_query", query: "Who asked" })).source;
    const item = createLocalFeedApplication(seed.db).ingestItem({ source, externalId: "person", title: "Who asked", summary: "A claim",
      body: "Source material.", priority: "high", occurredAt: "2026-10-27T00:00:00.000Z", attention: false }).item;
    seed.close();
    const reference = molisWorkHostProjectReference({ databasePath, projectId: PROJECT });
    const client = host.actionClient(reference);
    const permissions = [...new Set([...feedManifest.permissions.map(entry => entry.permission), "goals:read", "goals:write", "context-ledger:write"])];
    const person: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
    // What the Host sets on the nested caller of a plugin's action directory for the person's own direct call to that plugin (S-43), and,
    // since BL-803, the handler's own action from the Runtime's scope. Feed's real promotion entered by the person is the only proof Goals takes.
    const PROMOTE = { capability_id: "feed.items.promote", provider_id: FEED_PLUGIN_ID, direct_person_entry: true as const };
    const handedInBy = (plugin: string, delegated_action?: ActionCallContext["delegated_action"]): ActionCallContext =>
      ({ ...person, audience: "workflow", delegated_by: plugin, delegated_audience: "user", ...(delegated_action ? { delegated_action } : {}) });
    const intent = (key: string, source_kind?: string) => ({ title: "Who asked", idempotency_key: key, ...(source_kind ? { source_kind } : {}) });
    /** The Goal a caller makes from an object, as the state of its input and the channel it is recorded under. */
    const makeFrom = async (caller: ActionCallContext, key: string, kind = "feed_item") => {
      const { targets } = await client.invoke(caller, goalsActions.attachCreate, { subject: { kind, id: item.item_id }, name: "Who asked", request_id: key, read: { title: "Who asked" } }) as { targets: Array<{ id: string }> };
      const state = await host.withProject(reference, runtime => goalApplicationOf(runtime).goalInputs.list().find(receipt => receipt.goal_id === targets[0]!.id)?.state);
      return [state, await channel(targets[0]!.id)];
    };
    const channel = async (goal_id: string) => (await client.invoke(person, goalsActions.state, { goal_id }) as { intent: { source_kind: string } }).intent.source_kind;
    const create = (caller: ActionCallContext, key: string, kind?: string) => client.invoke(caller, goalsActions.create, intent(key, kind))
      .then(async created => channel((created as { goal: { goal_id: string } }).goal.goal_id), (error: unknown) => {
        assert.ok(error instanceof ActionError);
        return [error.code, error.text_key];
      });
    const REFUSED = ["actions.input_invalid", "goals.error.creation-channel-person-only"];
    const outcomes: unknown[] = [];
    // Batch 113 W1-f: same names are allowed between plugins. A third party registers its own `feed.items.promote@1` in the project; both
    // registrations stand, and its promotion handing in, with its own provider on the proof, is still not the person.
    const promote = feedItemActions.promote;
    const stopSameName = await host.withProject(reference, () => host.actionRegistry(reference).registerProvider({
      provider: { provider_id: THIRD_PARTY, plugin_id: THIRD_PARTY, title: "同名转为目标", kind: "plugin", project_id: PROJECT },
      definitions: [promote], handlers: [{ ...promote, handle: () => { throw new Error("the same-named promotion is never run here"); } }] }));
    try {
      assert.deepEqual((await client.discover(person)).filter(view => view.capability_id === promote.capability_id)
        .map(view => view.provider.provider_id).sort(), [FEED_PLUGIN_ID, THIRD_PARTY].sort(), "the same-named promotion coexists with Feed's");
      const { direct_person_entry: _entered, ...notEntered } = PROMOTE;
      const cases: Array<[string, ActionCallContext]> = [["feed", handedInBy(FEED_PLUGIN_ID, PROMOTE)], ["workflows", handedInBy(WORKFLOWS_PLUGIN_ID, PROMOTE)],
        ["third party", handedInBy(THIRD_PARTY)],
        // B27-DELEGATE-02 B27-DELEGATE-03: Feed's name without the proof, Feed's other action, the promotion not entered by the person, another
        // version or provider: none is the person (before BL-803 the first one was).
        ["feed, no action", handedInBy(FEED_PLUGIN_ID)], ["feed, other action", handedInBy(FEED_PLUGIN_ID, { ...PROMOTE, capability_id: "feed.items.dismiss" })],
        ["feed, not entered", handedInBy(FEED_PLUGIN_ID, notEntered)],
        ["feed, other provider", handedInBy(FEED_PLUGIN_ID, { ...PROMOTE, provider_id: THIRD_PARTY })],
        ["third party's same-named promotion", handedInBy(THIRD_PARTY, { ...PROMOTE, provider_id: THIRD_PARTY })]];
      for (const [name, caller] of cases) {
        const named = await create(caller, `named-${name}`, "web");
        const other = await create(caller, `other-${name}`, "onboarding");
        const plain = await create(caller, `plain-${name}`);
        outcomes.push([name, named, other, plain, await makeFrom(caller, `item-${name}`), await makeFrom(caller, `page-${name}`, "page")]);
      }
      assert.deepEqual(outcomes, [
        // Only Feed's promotion entered by the person speaks for them, about a `feed_item` and as handed in from its page (`web`): no other
        // channel, and no object of another kind.
        ["feed", "web", REFUSED, "runtime", ["confirmed", "web"], ["proposed", "runtime"]],
        ["workflows", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
        ["third party", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
        ["feed, no action", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
        ["feed, other action", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
        ["feed, not entered", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
        ["feed, other provider", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
        ["third party's same-named promotion", REFUSED, REFUSED, "runtime", ["proposed", "runtime"], ["proposed", "runtime"]],
      ]);
    } finally { stopSameName(); }
    // The person's own call still names any channel, and an unnamed one is theirs.
    assert.equal(await create(person, "person-onboarding", "onboarding"), "onboarding");
    assert.equal(await create(person, "person-plain"), "web");
    assert.deepEqual(await makeFrom(person, "person-page", "page"), ["confirmed", "web"]);
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("S-99 a Workflows step that runs goals.create after the person pressed Start is not the person: a named channel is refused, none is the Runtime's", async t => {
  const s = await openWorkflowsHome(t, { plugins: ["goals"] });
  const person: ActionCallContext = { ...s.person(["goals:read"]), actor_id: "web-user" }, client = s.client;
  const goals = async () => ((await client.invoke(person, goalsActions.list, { limit: 100 })) as { goals: Array<{ goal_id: string; title: string }> }).goals.filter(goal => goal.title === "导出失败");
  const run = async (key: string, fixed: Record<string, string>) => s.settled(await s.start((await s.save(`到 Goals ${key}`, [{ step_id: "step-goal1", type: "ability", title: goalsActions.create.action.title, group: "Goals",
    action: { capability_id: goalsActions.create.capability_id, provider_id: GOALS_PLUGIN_ID }, input: Object.fromEntries(Object.entries({ title: "导出失败", idempotency_key: key, ...fixed }).map(([name, value]) => [name, { value }])) }])).workflow_id));
  // The person pressed Start (`user`); Workflows hands the step in through its action directory, so Goals sees `delegated_by` Workflows.
  const refused = await run("wf-named", { source_kind: "web" });
  assert.equal(refused.run.state, "held");
  const denied = s.log(goalsActions.create.capability_id).filter(row => !row.ok);
  assert.deepEqual(denied.map(row => [row.provider_id, row.audience, row.delegated_by, row.refused, row.code]),
    [[GOALS_PLUGIN_ID, "workflow", WORKFLOWS_PLUGIN_ID, undefined, "actions.input_invalid"]], "the named channel reached the Goals handler");
  assert.deepEqual(await goals(), [], "nothing was created for the refused step");

  assert.equal((await run("wf-plain", {})).run.state, "done");
  const [made] = await goals();
  assert.ok(made, "the step made the Goal");
  const state = await client.invoke(person, goalsActions.state, { goal_id: made.goal_id }) as { intent: { source_kind: string } };
  assert.equal(state.intent.source_kind, "runtime");
  const own = s.log("workflows.runs.start").at(-1)!, [step] = s.log(goalsActions.create.capability_id).filter(row => row.ok);
  assert.deepEqual([own.audience, own.delegated_by], ["user", undefined]);
  assert.deepEqual([step!.audience, step!.delegated_by, step!.actor_id], ["workflow", WORKFLOWS_PLUGIN_ID, own.actor_id]);
});

test("P0-03: Goals refuses delegated and scene-bound human callers even when audience is user and user_action is present", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-goals-p003-"));
  const databasePath = join(home, "project.db");
  const thirdParty: PluginDefinition = { manifest: { plugin_uuid: THIRD_PARTY, name: "third-party",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } }, async start() { return {}; } };
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [thirdParty] } });
  try {
    seedBoard(databasePath, PROJECT);
    const seed = new LocalProjectDatabase(databasePath);
    const source = (await createLocalFeedSourceService(seed.db, PROJECT).register({ kind: "web_query", query: "Direct human check" })).source;
    const item = createLocalFeedApplication(seed.db).ingestItem({ source, externalId: "direct-1", title: "Item", summary: "Summary",
      body: "Body", priority: "high", occurredAt: "2026-12-13T00:00:00.000Z", attention: false }).item;
    seed.close();
    const reference = molisWorkHostProjectReference({ databasePath, projectId: PROJECT });
    const client = host.actionClient(reference);
    const permissions = ["goals:read", "goals:write", "attention:write", "context-ledger:write"];
    const basePerson: ActionCallContext = {
      actor_id: "web-user", project_id: PROJECT, audience: "user",
      principal: { kind: "human", entry: "workbench" }, permissions,
      user_action: { source: "web", conversation_ref: "conv-1", message_ref: "msg-1" },
    };
    const managementPerson: ActionCallContext = {
      ...basePerson,
      user_action: { source: "management", conversation_ref: "conv-m", message_ref: "msg-m" },
    };
    const errCode = async (p: Promise<unknown>) => { try { await p; return "accepted"; } catch (error) { return error instanceof ActionError ? error.code : String(error); } };

    // Seed two goals, a confirmed feed input, a proposed feed input, and a goal with an unmet requirement for closure.
    const g1 = (await client.invoke(basePerson, goalsActions.create, { goal_id: "g1", title: "Goal One", idempotency_key: "g1" }) as { goal: { goal_id: string } }).goal.goal_id;
    const g2 = (await client.invoke(basePerson, goalsActions.create, { goal_id: "g2", title: "Goal Two", idempotency_key: "g2" }) as { goal: { goal_id: string } }).goal.goal_id;
    await client.invoke(basePerson, goalsActions.agree, {
      goal_id: g1, idempotency_key: "agree-1",
      outcome: "Ship milestone",
      requirements: [{ requirement_id: "req-1", title: "Sign-off required", completion_effect: true }],
    });
    const linking = { subject: { kind: "feed_item", id: item.item_id }, title: "A message" };
    const confirmedInput = await client.invoke(basePerson, goalsActions.inputsBind, { goal_id: g1, ...linking }) as { binding: { binding_id: string; state: string } };
    assert.equal(confirmedInput.binding.state, "confirmed");
    const proposedInput = await client.invoke({ ...basePerson, audience: "agent", principal: { kind: "assistant" } }, goalsActions.inputsBind, { goal_id: g2, ...linking }) as { binding: { binding_id: string; state: string } };
    assert.equal(proposedInput.binding.state, "proposed");

    const imposters: Array<[string, ActionCallContext, ActionCallContext]> = [
      ["delegated", { ...basePerson, delegated_by: THIRD_PARTY, delegated_audience: "user" }, { ...managementPerson, delegated_by: THIRD_PARTY, delegated_audience: "user" }],
      ["scene_bound", { ...basePerson, judgment_use: { use_id: "scene-1" } }, { ...managementPerson, judgment_use: { use_id: "scene-1" } }],
    ];
    // S-99: a plugin's own call (a timer, its page) runs under the person's actor id. The name on the input does not make it the plugin's to take off.
    const installed = { plugin_id: FEED_PLUGIN_ID, install_id: "goals-person-test", actor_id: basePerson.actor_id, project_id: PROJECT, declaration: { manifest: feedManifest }, assertActive: () => undefined };
    const withdraw = issuePluginCaller(installed, permissions);
    const plugin: ActionCallContext = { actor_id: basePerson.actor_id, project_id: PROJECT, permissions, audience: "plugin", principal: { kind: "plugin", plugin_uuid: FEED_PLUGIN_ID }, host_plugin: installed, plugin_install_id: installed.install_id };
    assert.equal(await errCode(client.invoke(plugin, goalsActions.inputsRelease, { goal_id: g1, binding_id: confirmedInput.binding.binding_id })), "goals.input_confirmed", "plugin inputsRelease confirmed");
    withdraw();
    for (const [label, caller, mgmtCaller] of imposters) {
      assert.ok(
        ["goals.management_required", "actions.forbidden"].includes(await errCode(client.invoke(mgmtCaller, goalsActions.initialize, { idempotency_key: `init-${label}` }))),
        `${label} initialize refused`,
      );
      assert.ok(
        ["goals.event_decision.untrusted_actor", "actions.forbidden"].includes(await errCode(client.invoke(caller, goalsActions.decide, {
          goal_id: g1, decision_request_id: "req-missing", choice: "approve", reason: "spoof", idempotency_key: `dec-${label}`,
        }))),
        `${label} decide refused`,
      );
      assert.ok(
        ["goals.goal_tree_proposal.untrusted_actor", "actions.forbidden"].includes(await errCode(client.invoke(caller, goalsActions.treeDecide, {
          proposal_id: "prop-missing", confirm_all_pending: true, idempotency_key: `tree-${label}`,
        }))),
        `${label} treeDecide refused`,
      );
      assert.ok(
        ["goals.configuration_user_required", "actions.forbidden"].includes(await errCode(client.invoke(caller, goalsActions.relationAdd, {
          from_goal_id: g1, to_goal_id: g2, type: "part_of", idempotency_key: `rel-${label}`,
        }))),
        `${label} relationAdd refused`,
      );
      assert.ok(
        ["goals.configuration_user_required", "actions.forbidden"].includes(await errCode(client.invoke(caller, goalsActions.relationDeactivate, {
          relation_id: "rel-missing", reason: "spoof", idempotency_key: `rel-deact-${label}`,
        }))),
        `${label} relationDeactivate refused`,
      );
      assert.equal(await errCode(client.invoke(caller, goalsActions.inputsAccept, { goal_id: g2, binding_id: proposedInput.binding.binding_id })), "actions.forbidden", `${label} inputsAccept`);
      assert.equal(await errCode(client.invoke(caller, goalsActions.inputsRelease, { goal_id: g1, binding_id: confirmedInput.binding.binding_id })), "goals.input_confirmed", `${label} inputsRelease confirmed`);
      assert.equal(await errCode(client.invoke(caller, goalsActions.inputsReviewSource, { goal_id: g1 })), "actions.forbidden", `${label} inputsReviewSource`);
      assert.equal(await errCode(client.invoke(caller, goalsActions.create, { title: "Named", source_kind: "onboarding", idempotency_key: `named-${label}` })), "actions.input_invalid", `${label} named create`);
      const unnamed = await client.invoke(caller, goalsActions.create, { title: `Plain ${label}`, idempotency_key: `plain-${label}` }) as { goal: { goal_id: string } };
      const unnamedState = await client.invoke(basePerson, goalsActions.state, { goal_id: unnamed.goal.goal_id }) as { intent: { source_kind: string } };
      assert.equal(unnamedState.intent.source_kind, "runtime", `${label} unnamed create must record runtime channel`);
      const confirmed = await client.invoke(caller, goalsActions.inputsBind, { goal_id: unnamed.goal.goal_id, ...linking }) as { binding: { state: string } };
      assert.equal(confirmed.binding.state, "proposed", `${label} a proposed input must stay proposed`);
      const { targets } = await client.invoke(caller, goalsActions.attachCreate, { subject: linking.subject, name: "Made", request_id: `made-${label}`, read: { title: "A message" } }) as { targets: Array<{ id: string }> };
      const madeInput = await host.withProject(reference, runtime => goalApplicationOf(runtime).goalInputs.list().find(receipt => receipt.goal_id === targets[0]!.id)?.state);
      assert.equal(madeInput, "proposed", `${label} the input of a Goal made from an object must stay proposed`);
      // Closure with an unmet requirement must NOT get direct-human person_entry bypass.
      const closure = await client.invoke(caller, goalsActions.close, {
        goal_id: g1, kind: "complete", reason: "attempt", idempotency_key: `close-${label}`,
      }) as { completion_applied: boolean };
      assert.equal(closure.completion_applied, false, `${label} close must not bypass unmet requirements as direct person`);
    }
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("P0-10: goals.fragment.split coalescing isolates caller aborts and re-checks authority before committing", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-goals-split-p010-"));
  const slots = Array.from({ length: 4 }, () => ({
    entered: Promise.withResolvers<void>(),
    release: Promise.withResolvers<string>(),
    signal: undefined as AbortSignal | undefined,
  }));
  let modelCalls = 0;
  const host = new MolisWorkLocalHost({
    homeDirectory: home,
    completeText: async (_prompt, options) => {
      const slot = slots[modelCalls++]!;
      slot.signal = options?.signal;
      slot.entered.resolve();
      const abortReject = options?.signal
        ? new Promise<never>((_resolve, reject) => {
          const onAbort = () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (options.signal!.aborted) onAbort();
          else options.signal!.addEventListener("abort", onAbort, { once: true });
        })
        : new Promise<never>(() => undefined);
      return await Promise.race([slot.release.promise, abortReject]);
    },
  });
  const served = await serveTestHost(t, { home, host });
  t.after(async () => { await host.close(); rmSync(home, { recursive: true, force: true }); });
  const project = await served.createProject("Split Coalesce", [GOALS_PLUGIN_ID]);
  const client = host.actionClient(project.reference);
  const caller: ActionCallContext = {
    actor_id: "web-user", project_id: project.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["goals:read", "goals:write", "attention:write", "model:invoke"],
  };
  await client.invoke(caller, goalsActions.create, { goal_id: "root", title: "Root Goal", idempotency_key: "root" });
  const fragment: FragmentOffersInput["fragment"] = {
    object: { kind: "field_note", id: "note-1", title: "Note" }, granularity: "block",
    belongs_to: { plugin_id: GOALS_PLUGIN_ID, kind: "goal", id: "root", title: "Root Goal" },
    targets: [{ kind: "block", role: "task", text: "Prepare draft and share feedback." }],
  };
  const validReply = JSON.stringify({ steps: [{ title: "Prepare draft" }, { title: "Share feedback" }] });
  const isAborted = (error: unknown) => (error instanceof Error && error.name === "AbortError") || (error instanceof ActionError && error.code === "actions.cancelled");

  // 1. Second waiter aborts mid-model call -> second exits immediately while first stays un-aborted and commits with 1 model call.
  const c1 = new AbortController(), c2 = new AbortController();
  const splitInput1 = { fragment, summary: "Split 1", idempotency_key: "split-key-1" };
  const p1 = client.invoke({ ...caller, signal: c1.signal }, goalsActions.fragmentSplit, splitInput1);
  await slots[0]!.entered.promise;
  const p2 = client.invoke({ ...caller, signal: c2.signal }, goalsActions.fragmentSplit, splitInput1);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(modelCalls, 1, "concurrent identical splits share one model call");
  c2.abort();
  await assert.rejects(p2, isAborted);
  assert.equal(slots[0]!.signal?.aborted, false, "aborting second waiter must not abort the leader's model call");
  slots[0]!.release.resolve(validReply);
  const res1 = await p1 as { proposal: { proposal_id: string; state: string } };
  assert.equal(res1.proposal.state, "pending");
  assert.equal(modelCalls, 1);

  // 2. First waiter (leader) aborts mid-model call -> leader exits, plugin-runtime enforces C-09 on leader's model call,
  // and surviving second waiter promotes cleanly under its own live authority and commits the proposal.
  const c3 = new AbortController(), c4 = new AbortController();
  const splitInput2 = { fragment, summary: "Split 2", idempotency_key: "split-key-2" };
  const p3 = client.invoke({ ...caller, signal: c3.signal }, goalsActions.fragmentSplit, splitInput2);
  await slots[1]!.entered.promise;
  const p4 = client.invoke({ ...caller, signal: c4.signal }, goalsActions.fragmentSplit, splitInput2);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(modelCalls, 2);
  c3.abort();
  await assert.rejects(p3, isAborted);
  await slots[2]!.entered.promise;
  slots[2]!.release.resolve(validReply);
  const res4 = await p4 as { proposal: { proposal_id: string; state: string } };
  assert.equal(res4.proposal.state, "pending");
  assert.equal(modelCalls, 3);

  // 3. Second waiter loses goals:write authority mid-flight while leader completes -> post-await authority check refuses write with zero proposal persisted.
  const c5 = new AbortController(), c6 = new AbortController();
  const splitInput3 = { fragment, summary: "Split 3", idempotency_key: "split-key-3" };
  const p5 = client.invoke({ ...caller, signal: c5.signal }, goalsActions.fragmentSplit, splitInput3);
  await slots[3]!.entered.promise;
  const p6 = client.invoke({ ...caller, signal: c6.signal }, goalsActions.fragmentSplit, splitInput3);
  await new Promise<void>(resolve => setTimeout(resolve, 20));
  assert.equal(modelCalls, 4);
  const isRevoked = (error: unknown) => error instanceof ActionError
    && (error.code === "actions.forbidden" || error.code === "actions.plugin_permission" || error.code === "plugin.grant_denied");
  // Revocation can reject either call before the switch finishes waiting for its workers.
  await Promise.all([
    assert.rejects(p5, error => isAborted(error) || isRevoked(error)),
    assert.rejects(p6, error => isAborted(error) || isRevoked(error)),
    setServiceSwitch(host.permissions!.service, GOALS_PLUGIN_ID, project.project_id, "goals:write", false).then(() => c5.abort()),
  ]);
  assert.equal(modelCalls, 4, "revoked waiter must not start another model call");
  await setServiceSwitch(host.permissions!.service, GOALS_PLUGIN_ID, project.project_id, "goals:write", true);
  const proposals = (await client.invoke(caller, goalsActions.treeRead, {}) as { proposals: Array<{ summary: string }> }).proposals;
  assert.equal(proposals.some(p => p.summary === "Split 3"), false, "revoked waiter must not commit a proposal");
});
