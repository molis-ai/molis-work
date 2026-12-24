import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, bindActionClient, defineSubjectContextAction, type ActionCallContext, type ActionDefinition, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILLS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { surfaceCompositionActions, type SurfaceCandidate, type SurfaceDescription } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { definePresentationValuesAction, type PresentationObject, type PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import { SurfaceCompositionService, startSurfaceRead, type SurfaceComposePorts, type SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";
import { openTestHome } from "./fixtures/test-home.js";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

const object = (kind: string): PresentationObject => ({ kind, fields: [{ key: "title", role: "title" }], forms: { row: { fields: ["title"] }, card: { fields: ["title"] } } });
const pluginId = "b3aeb17c-7ece-4619-958f-9323bd6d1dec";
const note = (index: number) => ({ kind: `kind${index}`, id: `record-${index}` });
const view = (definition: ActionDefinition): ActionView => ({ ...definition, availability: { available: true },
  provider: { provider_id: pluginId, plugin_install_id: pluginId, plugin_id: pluginId, kind: "plugin", title: "Records", project_id: "project" } });
const readers = Array.from({ length: 7 }, (_, index) => view(defineSubjectContextAction(`records.read${index}`, note(index).kind, "Read", [])));
const values = Array.from({ length: 7 }, (_, index) => view(definePresentationValuesAction(`records.values${index}`, [note(index).kind], "Values", [])));
const catalog: SurfacePlugin = { plugin_id: pluginId, text_owner: pluginTextOwner({ plugin_uuid: pluginId }), install_id: pluginId, scope: "project", revision: "1", state: "running", slots: [],
  presentation: { objects: Array.from({ length: 7 }, (_, index) => object(note(index).kind)) } };
const request = { slot: { kind: "discussion" }, subjects: Array.from({ length: 7 }, (_, index) => note(index)) } as const;

function ports(changes: Partial<SurfaceComposePorts>): SurfaceComposePorts {
  return { caller: { actor_id: "local-person", audience: "user", project_id: "project" }, catalog: () => [catalog],
    discover: () => ({ views: [...readers, ...values], retain: () => () => undefined }), beforeEffect: async () => undefined, current: () => undefined,
    subject: async () => assert.fail("unexpected subject read"),
    values: async () => ({ items: [] }), attention: () => [], relations: () => [],
    corrections: { read: () => ({ revision: "0", corrections: [] }), correct: async () => { throw new Error("read only"); } }, ...changes };
}

test("S-surface-composition SCS-09 one whole deadline cancels four real in-flight reads without replenishing timed-out slots", async () => {
  const delayed = Array.from({ length: 4 }, () => Promise.withResolvers<PresentationValues>());
  const signals: AbortSignal[] = [];
  let started = 0;
  const service = new SurfaceCompositionService();
  const result = await service.compose(request, ports({ values: (_view, _input, signal) => {
    const index = started++;
    signals.push(signal);
    if (index === 0) return Promise.reject(new ActionError("actions.timeout", "Gateway deadline while the owner still runs", { text_key: "" }));
    return delayed[index]!.promise;
  } }));
  assert.equal(started, 4, "a short gateway timeout did not make room for the fifth owner call");
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(result.groups[0]?.state, "unreadable");
  assert.deepEqual(result.groups[0]?.items.map(item => [item.state, item.fields.length, item.actions.length]), Array.from({ length: 6 }, () => ["stale", 0, 0]));
  assert.equal(result.groups[0]?.overflow, undefined);
  for (const call of delayed) call.resolve({ items: [] });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(started, 4, "late owner completion did not resume dispatch");
});

test("S-im-discussion-objects time running out is said only of a message with an object nobody had answered for by then", async () => {
  const over = new AbortController(), asked = Promise.withResolvers<void>(), states: string[] = [];
  const answers = ["ok", "deleted", "forbidden"] as const;
  const compose = new SurfaceCompositionService().compose({ ...request, expanded: true, subjects: [0, 1, 2, 3].map(note) }, ports({
    deadline: startSurfaceRead(over.signal),
    discussion: { views: [...[0, 1, 2, 3].map(index => ({ subjects: [note(index)] })), { subjects: [] }], keep(groups) { states.push(...groups.map(group => group.state)); } },
    values: (_view, { subjects: [subject] }) => {
      const state = answers[Number(subject!.id.at(-1))];
      if (state) return Promise.resolve({ items: [{ subject: subject!, state, revision: "1", ...(state === "ok" ? { values: {} } : {}) }] });
      asked.resolve();
      return new Promise(() => undefined);
    },
  }));
  await asked.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  over.abort();
  await compose;
  assert.deepEqual(states, ["ok", "ok", "ok", "unreadable", "ok"]);
});

test("S-surface-composition SCS-09 cancelling the parent rejects the call and aborts its child reads", async () => {
  const parent = new AbortController(), ready = Promise.withResolvers<void>(), stopped = Promise.withResolvers<PresentationValues>();
  const signals: AbortSignal[] = [];
  const service = new SurfaceCompositionService();
  const compose = service.compose(request, ports({ signal: parent.signal, values: (_view, _input, signal) => {
    signals.push(signal);
    if (signals.length === 4) ready.resolve();
    return stopped.promise;
  } }));
  await ready.promise;
  const error = new ActionError("actions.cancelled", "Parent cancelled", { text_key: "" });
  parent.abort(error);
  await assert.rejects(compose, error);
  stopped.resolve({ items: [] });
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(signals.length, 4);
});

test("S-surface-composition SCS-04 revoked authority prevents a completed value read from reaching the description", async () => {
  const began = Promise.withResolvers<void>(), held = Promise.withResolvers<PresentationValues>();
  let authorized = true;
  const service = new SurfaceCompositionService();
  const compose = service.compose({ ...request, subjects: [note(0)] }, ports({ values: () => { began.resolve(); return held.promise; },
    discover: () => ({ views: [...readers, ...values],
      retain: () => () => { if (!authorized) throw new ActionError("actions.forbidden", "Owner authority changed", { text_key: "" }); } }),
  }));
  await began.promise;
  authorized = false;
  held.resolve({ items: [{ subject: note(0), state: "ok", revision: "1", values: {} }] });
  await assert.rejects(compose, { code: "actions.forbidden" });
});

test("S-surface-composition SCS-09 an external values action is never dispatched automatically", async () => {
  const service = new SurfaceCompositionService();
  const external = { ...values[0]!, action: { ...values[0]!.action, external: true as const } };
  let reads = 0;
  const result = await service.compose({ ...request, subjects: [note(0)] }, ports({
    discover: () => ({ views: [readers[0]!, external], retain: () => () => undefined }),
    values: async () => { reads++; return { items: [{ subject: note(0), state: "ok", revision: "1", values: {} }] }; },
  }));
  assert.equal(reads, 0);
  assert.deepEqual(result.groups[0]?.items.map(({ state, fields, actions }) => ({ state, fields, actions })), [
    { state: "stale", fields: [], actions: [] },
  ]);
});

test("S-surface-composition SCS-07 SCS-17 only disabled owners contribute deduplicated Attention omissions", async () => {
  const disabled: SurfacePlugin = { ...catalog, plugin_id: "disabled-notes", state: "disabled" };
  const crashed: SurfacePlugin = { ...catalog, plugin_id: "crashed-notes", state: "crashed" };
  const other: SurfacePlugin = { ...disabled, plugin_id: "other-notes" };
  const attention = () => [
    { owner_plugin_id: disabled.plugin_id, subject: note(0), reason: "manual" as const, revision: 1, entered_at: "2026-11-08T09:00:00Z" },
    { owner_plugin_id: disabled.plugin_id, subject: note(0), reason: "goal_decision" as const, revision: 2, entered_at: "2026-11-08T09:01:00Z" },
    { owner_plugin_id: other.plugin_id, subject: note(0), reason: "manual" as const, revision: 1, entered_at: "2026-11-08T09:00:00Z" },
    { owner_plugin_id: crashed.plugin_id, subject: note(1), reason: "manual" as const, revision: 1, entered_at: "2026-11-08T09:00:00Z" },
  ];
  const service = new SurfaceCompositionService();
  const compose = (audience: SurfaceComposePorts["caller"]["audience"]) => service.compose({ slot: { kind: "attention" } }, ports({
    caller: { actor_id: "local-person", audience, project_id: "project" },
    catalog: () => [disabled, crashed, other], attention, discover: () => ({ views: [], retain: () => () => undefined }),
    values: async () => assert.fail("disabled owner must not be read"),
    relations: () => assert.fail("excluded Attention facts must not enter relation lookups"),
  }));
  const [person, plugin] = await Promise.all([compose("user"), compose("plugin")]);
  assert.deepEqual(person.groups[0]?.items, []);
  assert.deepEqual(person.groups[0]?.excluded, [
    { reason: "disabled", owner_plugin_id: disabled.plugin_id, count: 1 },
    { reason: "disabled", owner_plugin_id: other.plugin_id, count: 1 },
  ]);
  assert.deepEqual(plugin.groups[0]?.items, []);
  assert.deepEqual(plugin.groups[0]?.excluded, [{ reason: "disabled" }]);
});

test("S-surface-composition SCS-04 a real plugin call does not share the person's corrections for the same project and slot", async t => {
  const slot = { kind: "conversation" } as const;
  const read: ActionDefinition = { capability_id: "surface-probe.correction-revision", operation: "query", action: {
    title: "Correction revision", description: "Read the revision visible to the installed plugin",
    scope: "project", kind: "query", effect: "read", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "string" },
  } };
  const plugin: PluginDefinition = { manifest: {
    plugin_uuid: "083c0f12-a4b5-4276-a5a8-16b30cd7f784", name: "Surface probe", 
    publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./probe.mjs" }],
    permissions: [{ permission: "actions:invoke", reason: "Ask for a surface description" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [read],
  }, start: async context => ({ actions: [{ ...read, handle: async () => {
    const description = await context.services!.actions!.dependencies!.invoke(surfaceCompositionActions.compose, { slot }) as SurfaceDescription;
    return description.corrections_revision;
  } }] }) };
  const h = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin] } } });
  const project = await h.createProject("Corrections"), client = h.host.actionClient(project.reference);
  const actions = bindActionClient(client, () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }));
  await actions.invoke(surfaceCompositionActions.correct, { slot, correction: "form", form: "card", expected_revision: "0" });
  assert.equal((await actions.invoke<unknown, SurfaceDescription>(surfaceCompositionActions.compose, { slot })).corrections_revision, "1");
  assert.equal(await actions.invoke(read, {}), "0");
  assert.equal((await actions.invoke<unknown, SurfaceDescription>(surfaceCompositionActions.compose, { slot })).corrections_revision, "1");
});

test("IUI-02 SCS-09 fallback uses the original four live slots and one deadline even when a values call times out", async () => {
  const local = readers.slice(1).map(view => ({ ...view, action: { ...view.action, execution: { cost: "none" as const } } }));
  const pending = Promise.withResolvers<ActionSubjectContext>();
  const started: string[] = [], signals: AbortSignal[] = [];
  const service = new SurfaceCompositionService();
  const result = await service.compose(request, ports({
    catalog: () => [{ ...catalog, presentation: { objects: [object(note(0).kind)] } }],
    discover: () => ({ views: [readers[0]!, values[0]!, ...local], retain: () => () => undefined }),
    values: async (_view, _input, signal) => {
      signals.push(signal);
      throw new ActionError("actions.timeout", "The original provider can still be running", { text_key: "" });
    },
    subject: (_view, input, signal) => {
      started.push(input.subject_id);
      signals.push(signal);
      return pending.promise;
    },
    keepFallback: () => assert.fail("expired answers cannot leave a proof"),
  }));
  assert.deepEqual(started, [note(1).id, note(2).id, note(3).id]);
  assert.equal(signals.length, 4);
  assert.ok(signals.every(signal => signal === signals[0] && signal.aborted));
  assert.deepEqual(result.groups[0]?.items.map(item => [item.subject, item.state, item.actions]), [[note(0), "stale", []]]);
  assert.equal(result.groups[0]?.overflow, undefined);
  pending.resolve({ subject: note(1), title: "Late title", revision: "late", content: "Late body", next_cursor: null, truncated: false });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(started.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /Late|record-1/u);
});

test("IUI-02 refuses a changed reader after its fallback read is already in flight", async () => {
  const original = readers[0]!;
  const exact = { ...original, action: { ...original.action, execution: { cost: "none" as const } } };
  const started = Promise.withResolvers<void>(), held = Promise.withResolvers<ActionSubjectContext>();
  let current = exact;
  const service = new SurfaceCompositionService();
  const compose = service.compose({ ...request, subjects: [note(0)] }, ports({
    catalog: () => [{ ...catalog, presentation: undefined }],
    discover: () => ({ views: [exact], retain: selected => {
      assert.deepEqual(selected, [exact]);
      return () => { if (current !== exact) throw new ActionError("actions.provider_changed", "Original registration changed", { text_key: "" }); };
    } }),
    subject: () => { started.resolve(); return held.promise; },
    keepFallback: () => assert.fail("no proof from a replaced registration"),
  }));
  await started.promise;
  current = { ...exact };
  held.resolve({ subject: note(0), title: "Old title", revision: "r1", content: "Old body", next_cursor: null, truncated: false });
  await assert.rejects(compose, { code: "actions.provider_changed" });
});

test("S-surface-composition what a surface can be composed from is listed for the person alone, and whole or not at all", { timeout: 120_000 }, async t => {
  const h = await openTestHome(t), project = await h.createProject("Candidates"), client = h.host.actionClient(project.reference);
  // The person as the Host itself grants them, so a permission the Host forgot to give over `system.surfaces` shows here.
  const person = await h.host.localPersonContext(project.reference);
  const list = (caller: ActionCallContext) => client.invoke(caller, surfaceCompositionActions.candidates, {});
  const { candidates } = await list(person) as { candidates: SurfaceCandidate[] };
  const named = new Set(["kind", "title", "description", "provider", "ref", "provider_id", "consequence", "effect", "subject_kinds", "needs_input", "skill", "when_to_use", "applies_to"]);
  assert.ok(candidates.length);
  assert.deepEqual(candidates.flatMap(row => Object.keys(row)).filter(key => !named.has(key)), [], "no input schema, Skill body or connection travels with a row");
  for (const audience of ["agent", "plugin", "workflow", "mcp"] as const) await assert.rejects(list({ ...person, audience }), { name: "ActionError" }, audience);
  // Without the Skill catalog the answer would be short without saying so.
  await assert.rejects(list({ ...person, permissions: person.permissions.filter(permission => permission !== SKILLS_READ_PERMISSION) }), { code: "actions.forbidden" });
});
