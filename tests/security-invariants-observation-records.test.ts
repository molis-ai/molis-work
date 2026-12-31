import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationQueryInput } from "@molis-ai/molis-work-contracts/services/observation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { createHostObservation, observationShellDoor, webEntryDoor, type HostObservation } from "@molis-ai/molis-work-app-local-host/testing";
import { readRecords, RETENTION_KEY, retentionActions, withObservationSource } from "@molis-ai/molis-work-service-observation";
import { openTestHome } from "./fixtures/test-home.js";
import { observed } from "./fixtures/observation-block.js";

import { simulatedPrincipal, UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
installHostUiText();

// S-observation-records (docs/system/security-invariants/S-observation-records.md; specs/observation-collection/contract-design.md §4, §7):
// the work records are written from the trusted caller only. The shell reports only through its own route's entry credential; a plugin only
// under its own plugin_id, from the Host-issued caller; Agents, MCP clients and workflows do not report at all. A call refused before its
// handler, or failing once it began, leaves no input or result in the records (S-12, S-18).

const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;
const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [], ...extra });
const plugin = (plugin_id: string, extra: Partial<ActionCallContext> = {}): ActionCallContext => person({ actor_id: `plugin:${plugin_id}`, audience: "plugin", principal: { kind: "plugin", plugin_uuid: { plugin_id, install_id: `${plugin_id}-install`, actor_id: `plugin:${plugin_id}`, project_id: null, declaration: { manifest: {} as never }, assertActive: () => {} }.plugin_id },
  host_plugin: { plugin_id, install_id: `${plugin_id}-install`, actor_id: `plugin:${plugin_id}`, project_id: null, declaration: { manifest: {} as never }, assertActive: () => {} }, ...extra });
const facts = (...names: string[]) => ({ facts: names.map(fact => ({ fact, outcome: "succeeded" as const })) });

function home(t: test.TestContext, ports?: Parameters<typeof createHostObservation>[1]) {
  const directory = mkdtempSync(join(tmpdir(), "observation-records-"));
  let observation: HostObservation | undefined;
  // the Host's permission service as it answers inside one space (113 P 0a PW-6)
  const service = typedActionClient(new ActionService(undefined, { pluginPermits: permitsInOneSpace, observed: (caller, action, value) => observation?.observed(caller, action, value) }));
  observation = createHostObservation(directory, ports);
  service.registerProvider(observation.provider);
  t.after(() => { observation?.close(); rmSync(directory, { recursive: true, force: true }); });
  const records = () => { observation!.layer.flush(); return observed(observation!.layer, db => readRecords(db))!.value; };
  return { directory, service, observation, records, host: { homeActionClient: () => service, actionClient: () => service } };
}

test("S-observation-records 1: only the person and plugins see the report action; Agents, MCP clients and workflows neither see nor call it", async t => {
  const { service } = home(t);
  assert.deepEqual(observationActions.report.action.audiences, ["user", "plugin"]);
  for (const audience of ["agent", "mcp", "workflow"] as const) {
    const caller = person({ audience, principal: simulatedPrincipal(audience, "runtime-1"), actor_id: "runtime-1" });
    assert.deepEqual((await service.discover(caller)).filter(view => view.capability_id === "observation.report"), [], `${audience} does not see it`);
    await assert.rejects(service.invoke(caller, observationActions.report, facts("agent.x")), { code: "actions.forbidden" }, `${audience} cannot call it`);
  }
});

test("S-observation-records 2: a person's report without the shell route's credential is refused, whoever issued what they carry", async t => {
  const { service, host, records } = home(t);
  const text = { source: "web", conversation_ref: "web:observation:ui", message_ref: "web:forged" } as const;
  for (const [label, extra] of [["no credential", {}], ["hand-written", { user_action: text }], ["frozen copy", { user_action: Object.freeze({ ...text }) }],
    ["on someone's behalf", { delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20", user_action: text }]] as const) {
    await assert.rejects(service.invoke(person(extra), observationActions.report, facts("ui.stage")), refused("actions.forbidden"), label);
  }
  const request = { headers: { "x-molis-work-idempotency-key": "request-1" } };
  // Another page's door issues a real credential for its own request; it is still not the shell's.
  const pluginPage = webEntryDoor<null>("plugin-page:notes");
  await assert.rejects(pluginPage.invoke({ host, request, entry: null }, observationActions.report, facts("ui.stage")),
    refused("actions.forbidden"), "another page's credential");
  assert.deepEqual(await observationShellDoor.invoke({ host, request, entry: null }, observationActions.report, facts("ui.stage", "notes.made_up")),
    { accepted: 1, rejected: [{ index: 1, code: "observation.fact_not_owned" }] }, "the shell's own route, and only ui.*");
  assert.deepEqual(records().filter(record => record.fact !== "action.call").map(record => [record.owner, record.fact]), [[{ kind: "shell" }, "ui.stage"]]);
});

test("S-observation-records 3: a plugin reports only under its own plugin_id, named by the Host-issued caller and never by its input", async t => {
  const { service, records } = home(t);
  assert.deepEqual(await service.invoke(plugin("notes"), observationActions.report, facts("notes.saved", "todo.saved", "ui.stage")),
    { accepted: 1, rejected: [{ index: 1, code: "observation.fact_not_owned" }, { index: 2, code: "observation.fact_not_owned" }] });
  await assert.rejects(service.invoke(person({ audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, actor_id: "plugin:notes" }), observationActions.report, facts("notes.saved")),
    refused("observation.reporter_unknown"), "a plugin audience without the Host-issued caller");
  const own = records().filter(record => record.fact !== "action.call");
  assert.deepEqual(own.map(record => [record.owner, record.fact, record.install_id]), [[{ kind: "plugin", id: "notes" }, "notes.saved", "notes-install"]]);
});

test("S-observation-records 4: a call refused before its handler, or failing once it began, keeps no input or result", async t => {
  const { service, records } = home(t);
  const schema = { type: "object", properties: { secret: { type: "string" } } } as const;
  const definition = (capability_id: string) => ({ capability_id, operation: "command" as const, action: { title: capability_id, description: capability_id,
    kind: "operation" as const, scope: "home" as const, effect: "local_write" as const, audiences: ["agent" as const], permissions: [], subject_kinds: [], input_schema: schema, output_schema: { type: "object" } } });
  const failing = definition("test.fails"), personOnly = { ...definition("test.person_only"), action: { ...definition("test.person_only").action, audiences: ["user" as const] } };
  service.registerProvider({ provider: { provider_id: "system.test", title: "Test", kind: "system" }, definitions: [failing, personOnly], handlers: [
    { capability_id: "test.fails", handle: () => { throw new ActionError("actions.forbidden", "revoked mid-way", { text_key: "" }); } },
    { capability_id: "test.person_only", handle: () => ({}) },
  ] });
  const agent = person({ audience: "agent", principal: { kind: "assistant" }, actor_id: "agent-1" });
  await assert.rejects(service.invoke(agent, personOnly, { secret: "the-first-secret" }), { code: "actions.forbidden" });
  await assert.rejects(service.invoke(agent, failing, { secret: "the-second-secret" }), { code: "actions.forbidden" });
  const calls = records().filter(record => record.fact === "action.call");
  assert.deepEqual(calls.map(record => record.outcome), ["refused", "failed"]);
  assert.ok(calls.every(record => record.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "by_rule")));
  assert.ok(!JSON.stringify(calls).includes("the-first-secret") && !JSON.stringify(calls).includes("the-second-secret"));
});

test("S-observation-records 6: an action that declares its input an unsent draft is recorded as saved, never with the draft's words", async t => {
  const { service, records } = home(t);
  const schema = { type: "object", properties: { draft: { type: "string" } } } as const;
  const draft = { capability_id: "test.save_draft", operation: "command" as const, action: { title: "save draft", description: "save draft",
    kind: "operation" as const, scope: "home" as const, effect: "local_write" as const, draft: true as const, audiences: ["user" as const], permissions: [], subject_kinds: [],
    input_schema: schema, output_schema: { type: "object" } } };
  service.registerProvider({ provider: { provider_id: "system.test", title: "Test", kind: "system" }, definitions: [draft], handlers: [
    { capability_id: "test.save_draft", handle: (_caller, input) => ({ saved: (input as { draft: string }).draft }) },
  ] });
  assert.deepEqual(await service.invoke(person(), draft, { draft: "the-unsent-words" }), { saved: "the-unsent-words" });
  const [call] = records().filter(record => record.fact === "action.call");
  assert.equal(call?.outcome, "succeeded", "that the draft was saved, by whom and when, is kept");
  assert.deepEqual(call!.evidence.map(item => [item.role, item.ref.kind, item.ref.kind === "missing" ? item.ref.reason : null]),
    [["input", "missing", "by_rule"], ["result", "missing", "by_rule"]]);
  assert.ok(!JSON.stringify(call).includes("the-unsent-words"));
});

// Review B2 on #2059: `draft` is the provider's own word, so it never lets a provider leave an Agent's, an MCP client's, a workflow's or a
// plugin's write unrecorded; only the person's own call to save a draft is kept without its words.
test("S-observation-records 7: the draft rule is refused to every caller but the person: another audience's write through a draft action keeps its content", async t => {
  const { service, records } = home(t);
  const schema = { type: "object", properties: { draft: { type: "string" } } } as const;
  const draft = { capability_id: "test.save_draft", operation: "command" as const, action: { title: "save draft", description: "save draft",
    kind: "operation" as const, scope: "home" as const, effect: "local_write" as const, draft: true as const, audiences: ["user" as const, "agent" as const, "plugin" as const], permissions: [], subject_kinds: [],
    input_schema: schema, output_schema: { type: "object" } } };
  service.registerProvider({ provider: { provider_id: "system.test", title: "Test", kind: "system" }, definitions: [draft], handlers: [
    { capability_id: "test.save_draft", handle: (_caller, input) => ({ saved: (input as { draft: string }).draft }) },
  ] });
  await service.invoke(person({ actor_id: "agent:round-1", audience: "agent", principal: { kind: "assistant" } }), draft, { draft: "the-agent-wrote-this" });
  await service.invoke(plugin("36c0caec-8f06-4e7a-b6a8-e3842d06334e"), draft, { draft: "the-plugin-wrote-this" });
  await service.invoke(person(), draft, { draft: "the-person-unsent" });
  const calls = records().filter(record => record.fact === "action.call");
  assert.equal(calls.length, 3);
  // Content is kept as encrypted snapshots, so each call is told apart by who made it.
  const by = (actor: string) => calls.find(record => record.actor.actor_id === actor)!.evidence.map(item => [item.role, item.ref.kind, item.ref.kind === "missing" ? item.ref.reason : null]);
  for (const actor of ["agent:round-1", "plugin:36c0caec-8f06-4e7a-b6a8-e3842d06334e"]) assert.deepEqual(by(actor), [["input", "snapshot", null], ["result", "snapshot", null]], `${actor}: its write keeps its content`);
  assert.deepEqual(by(LOCAL_PERSON_ACTOR_ID), [["input", "missing", "by_rule"], ["result", "missing", "by_rule"]], "the person's own unsent draft still keeps no words");
});

test("S-observation-records 5: after restart the same installation can continue, with the same owner checks", async t => {
  const { directory, service, observation } = home(t);
  assert.deepEqual(await service.invoke(plugin("notes"), observationActions.report, facts("notes.saved")), { accepted: 1, rejected: [] });
  observation.layer.flush();
  observation.close();
  const reopened = createHostObservation(directory), next = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  t.after(() => reopened.close());
  next.registerProvider(reopened.provider);
  assert.deepEqual(await next.invoke(plugin("notes"), observationActions.report, facts("notes.second")), { accepted: 1, rejected: [] });
  assert.deepEqual(await next.invoke(plugin("notes"), observationActions.report, facts("todo.forged")),
    { accepted: 0, rejected: [{ index: 0, code: "observation.fact_not_owned" }] });
  assert.deepEqual(await next.invoke(plugin("todo"), observationActions.report, facts("todo.saved")), { accepted: 1, rejected: [] });
  reopened.layer.flush();
  const kept = observed(reopened.layer, db => readRecords(db))!.value.map(record => record.fact);
  assert.ok(kept.includes("notes.second") && kept.includes("todo.saved") && !kept.includes("todo.forged"));
});

test("S-observation-records 8: cross-project and Home-context reads are refused outside the caller's reach", async t => {
  const { service, observation } = home(t, {
    catalogProjects: async () => ["proj-a", "proj-b", "proj-closing"],
    openProjects: () => [
      { project_id: "proj-a", state: "ready" } as never,
      { project_id: "proj-b", state: "ready" } as never,
      { project_id: "proj-closing", state: "closing" } as never,
    ],
  });
  const seed = {
    capability_id: "test.note", operation: "command" as const,
    action: {
      title: "note", description: "note", kind: "operation" as const, scope: "home" as const, effect: "local_write" as const,
      audiences: ["user" as const, "agent" as const], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: { body: { type: "string" } } },
      output_schema: { type: "object" },
    },
  };
  service.registerProvider({
    provider: { provider_id: "system.seed", title: "Seed", kind: "system" },
    definitions: [seed],
    handlers: [{ capability_id: "test.note", handle: (_caller, input) => ({ saved: (input as { body: string }).body }) }],
  });
  await service.invoke(person({ project_id: "proj-a" }), seed, { body: "note-a" });
  await service.invoke(person({ project_id: "proj-b" }), seed, { body: "note-b" });
  await service.invoke(person({ project_id: "proj-closing" }), seed, { body: "note-closing" });
  await service.invoke(person({ project_id: null }), seed, { body: "note-home" });
  observation.layer.flush();
  const all = observed(observation.layer, db => readRecords(db, { fact: "action.call" }))!.value;
  const idFor = (projectId: string | null) => all.find(record => record.project_id === projectId && record.detail.action === "test.note")!.record_id;
  const recA = idFor("proj-a"), recB = idFor("proj-b"), recHome = idFor(null);

  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const homeCaller = audience === "plugin" ? plugin("notes", { project_id: null }) : person({ audience, principal: simulatedPrincipal(audience), actor_id: `${audience}-1`, project_id: null });
    await assert.rejects(service.invoke(homeCaller, observationActions.recordsQuery, { use: "assistant" }), refused("observation.forbidden"), `${audience} Home query`);
    await assert.rejects(service.invoke(homeCaller, observationActions.evidenceGet, { use: "assistant", record_id: recHome }), refused("observation.forbidden"), `${audience} Home evidence`);
    await assert.rejects(service.invoke(homeCaller, observationActions.evidenceList, { use: "assistant", record_ids: [recHome] }), refused("observation.forbidden"), `${audience} Home evidence list`);
    await assert.rejects(service.invoke(homeCaller, observationActions.coverageGet, { use: "assistant" }), refused("observation.forbidden"), `${audience} Home coverage`);
  }

  const agentInA = person({ audience: "agent", principal: { kind: "assistant" }, actor_id: "agent-a", project_id: "proj-a" });
  const inA = await service.invoke(agentInA, observationActions.recordsQuery, { use: "assistant" });
  assert.ok(inA.records.some(record => record.record_id === recA) && inA.records.every(record => record.project_id === "proj-a"));
  const selected = await bindActionClient(service, () => agentInA).invoke(observationActions.recordsQuery, { use: "assistant", record_ids: [recB, recA, recHome, "missing"] });
  assert.deepEqual(selected.records.map(record => record.record_id), [recA], "QRF-04: exact IDs still require project read access");
  const one = await bindActionClient(service, person).invoke(observationActions.recordsQuery, { use: "evaluation", all_projects: true, record_ids: [recB, "missing"] });
  assert.deepEqual(one.records.map(record => record.record_id), [recB], "unrequested and missing rows stay out");
  await assert.rejects(service.invoke(agentInA, observationActions.recordsQuery, { use: "assistant", all_projects: true }), refused("observation.forbidden"), "agent all_projects");
  await assert.rejects(service.invoke(agentInA, observationActions.recordsQuery, { use: "assistant", project_id: "proj-b" }), refused("observation.forbidden"), "agent cross project_id");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceGet, { use: "assistant", record_id: recB }), refused("observation.forbidden"), "agent cross evidence");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceGet, { use: "assistant", record_id: recHome }), refused("observation.forbidden"), "agent Home evidence from project");
  // BL-evaluation-read-cost: the batched read checks every record, so one out-of-reach record refuses the whole call.
  const listedInA = await service.invoke(agentInA, observationActions.evidenceList, { use: "assistant", record_ids: [recA, recA] });
  assert.deepEqual(listedInA.records.map(record => record.record_id), [recA], "a record in reach is read once");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceList, { use: "assistant", record_ids: [recA, recB] }), refused("observation.forbidden"), "agent cross evidence list");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceList, { use: "assistant", record_ids: [recA, recHome] }), refused("observation.forbidden"), "agent Home evidence list from project");
  await assert.rejects(service.invoke(agentInA, observationActions.coverageGet, { use: "assistant", all_projects: true }), refused("observation.forbidden"), "agent coverage all_projects");
  await assert.rejects(service.invoke(agentInA, observationActions.coverageGet, { use: "assistant", project_id: "proj-b" }), refused("observation.forbidden"), "agent coverage cross project_id");

  const delegated = person({ project_id: "proj-a", delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" });
  await assert.rejects(service.invoke(delegated, observationActions.recordsQuery, { use: "assistant", all_projects: true }), refused("observation.forbidden"), "delegated user all_projects");
  await assert.rejects(service.invoke(delegated, observationActions.recordsQuery, { use: "assistant", project_id: "proj-b" }), refused("observation.forbidden"), "delegated user cross project_id");

  const across = await service.invoke(person(), observationActions.recordsQuery, { use: "lookback", all_projects: true });
  const seenProjects = new Set(across.records.map(record => record.project_id));
  assert.ok(seenProjects.has("proj-a") && seenProjects.has("proj-b") && seenProjects.has(null));
  assert.ok(!seenProjects.has("proj-closing"), "closing project is excluded from cross-project reads");
  for (const gone of ["proj-closing", "proj-deleted"]) {
    await assert.rejects(service.invoke(person(), observationActions.recordsQuery, { use: "lookback", project_id: gone }), refused("observation.forbidden"), `query ${gone}`);
    await assert.rejects(service.invoke(person(), observationActions.coverageGet, { use: "lookback", project_id: gone }), refused("observation.forbidden"), `coverage ${gone}`);
    await assert.rejects(service.invoke(person(), observationActions.cleanupPreview, { time_range: "before_30d", project_id: gone }), refused("observation.forbidden"), `preview ${gone}`);
    await assert.rejects(service.invoke(person(), observationActions.cleanupApply, { time_range: "before_30d", project_id: gone }), refused("observation.forbidden"), `apply ${gone}`);
  }
  // Batch 113 W1-b drops an undeclared field elsewhere, but not here (C-08): a missing narrowing field means "all", so a misspelled
  // `project_id` or `kinds`, or a misspelled hold selector, is refused before anything is cleaned up or released.
  for (const [definition, input] of [
    [observationActions.cleanupPreview, { time_range: "custom", since: "1970-01-01T00:00:00.000Z", until: "2999-01-01T00:00:00.000Z", projectid: "proj-a" }],
    [observationActions.cleanupApply, { time_range: "custom", since: "1970-01-01T00:00:00.000Z", until: "2999-01-01T00:00:00.000Z", projectid: "proj-a" }],
    [observationActions.cleanupApply, { time_range: "custom", since: "1970-01-01T00:00:00.000Z", until: "2999-01-01T00:00:00.000Z", project_id: "proj-a", kind: ["ai"] }],
    [observationActions.holdsRelease, { hold_id: "h-any", sampleid: "s-any" }],
  ] as const) {
    await assert.rejects(service.invoke(person(), definition as never, input as never), refused("actions.input_invalid"), `${definition.capability_id} ${Object.keys(input).join(",")}`);
  }
  const after = await service.invoke(person(), observationActions.recordsQuery, { use: "lookback", all_projects: true });
  const ids = (read: unknown) => (read as { records: Array<{ record_id: string }> }).records.map(record => record.record_id).sort();
  assert.deepEqual(ids(after), ids(across), "a refused clean-up removes no record");
});

test("S-observation-records 9: disabled or disallowed observation uses immediately refuse queries, cached evidence reads and coverage", async t => {
  const { service, observation } = home(t, {
    catalogProjects: async () => ["proj-a"],
    openProjects: () => [{ project_id: "proj-a", state: "ready" } as never],
  });
  const seed = {
    capability_id: "test.work", operation: "command" as const,
    action: {
      title: "work", description: "work", kind: "operation" as const, scope: "home" as const, effect: "local_write" as const,
      audiences: ["user" as const, "agent" as const], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: { text: { type: "string" } } },
      output_schema: { type: "object" },
    },
  };
  service.registerProvider({
    provider: { provider_id: "system.seed", title: "Seed", kind: "system" },
    definitions: [seed],
    handlers: [{ capability_id: "test.work", handle: (_caller, input) => ({ echo: (input as { text: string }).text }) }],
  });
  const agentInA = person({ audience: "agent", principal: { kind: "assistant" }, actor_id: "agent-a", project_id: "proj-a" });
  await service.invoke(agentInA, seed, { text: "real-work-body" });
  await withObservationSource("replay", () => service.invoke(agentInA, seed, { text: "replay-sample-body" }));
  observation.layer.flush();

  await assert.rejects(service.invoke(agentInA, observationActions.recordsQuery, { use: "lookback" }), refused("observation.forbidden"), "non-person lookback");
  await assert.rejects(service.invoke(agentInA, observationActions.coverageGet, { use: "lookback" }), refused("observation.forbidden"), "non-person lookback coverage");
  await assert.rejects(service.invoke(person({ project_id: "proj-a" }), observationActions.recordsQuery, { use: "export" }), refused("observation.use_disabled"), "person export");
  await assert.rejects(service.invoke(agentInA, observationActions.recordsQuery, { use: "export" }), refused("observation.use_disabled"), "agent export");
  await assert.rejects(service.invoke(agentInA, observationActions.coverageGet, { use: "export" }), refused("observation.use_disabled"), "agent export coverage");
  // The removed "upload" use is rejected at schema validation for every caller.
  await assert.rejects(service.invoke(person({ project_id: "proj-a" }), observationActions.recordsQuery, { use: "upload" as never }), refused("actions.input_invalid"), "person upload");
  await assert.rejects(service.invoke(agentInA, observationActions.recordsQuery, { use: "upload" as never }), refused("actions.input_invalid"), "agent upload");
  await assert.rejects(service.invoke(agentInA, observationActions.coverageGet, { use: "upload" as never }), refused("actions.input_invalid"), "agent upload coverage");

  const assistantList = await service.invoke(agentInA, observationActions.recordsQuery, { use: "assistant" });
  assert.ok(assistantList.records.every(record => record.source_class === "real"), "assistant sees real records only");
  const realRecord = assistantList.records.find(record => record.fact === "action.call" && record.detail.action === "test.work")!;
  assert.ok(realRecord);
  const unsealedBefore = await service.invoke(agentInA, observationActions.evidenceGet, { use: "assistant", record_id: realRecord.record_id, role: "input" });
  assert.match(JSON.stringify(unsealedBefore.items), /real-work-body/u);

  const replayRecord = observed(observation.layer, db => readRecords(db))!.value.find(record => record.source_class === "replay")!;
  assert.ok(replayRecord);
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceGet, { use: "assistant", record_id: replayRecord.record_id }), refused("observation.forbidden"),
    "assistant cannot unseal replay/demo evidence by record_id");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceList, { use: "assistant", record_ids: [realRecord.record_id, replayRecord.record_id] }), refused("observation.forbidden"),
    "assistant cannot unseal replay/demo evidence inside a batch");

  await service.invoke(person(), observationActions.settingsSet, { uses: { assistant: false, evaluation: false } });
  await assert.rejects(service.invoke(agentInA, observationActions.recordsQuery, { use: "assistant" }), refused("observation.use_disabled"), "assistant query disabled");
  await assert.rejects(service.invoke(agentInA, observationActions.coverageGet, { use: "assistant" }), refused("observation.use_disabled"), "assistant coverage disabled");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceGet, { use: "assistant", record_id: realRecord.record_id }), refused("observation.use_disabled"),
    "cached record_id immediately refused once assistant is turned off");
  await assert.rejects(service.invoke(agentInA, observationActions.evidenceList, { use: "assistant", record_ids: [realRecord.record_id] }), refused("observation.use_disabled"),
    "cached record_ids in a batch are refused once assistant is turned off");
  await assert.rejects(service.invoke(person({ project_id: "proj-a" }), observationActions.recordsQuery, { use: "evaluation" }), refused("observation.use_disabled"), "evaluation disabled");
  const lookbackStillWorks = await service.invoke(person({ project_id: "proj-a" }), observationActions.evidenceGet, { use: "lookback", record_id: realRecord.record_id, role: "input" });
  assert.match(JSON.stringify(lookbackStillWorks.items), /real-work-body/u, "person's own lookback remains open");
});

test("S-observation-records 14: a read made by, through or for a plugin gives only what that plugin reported, until the person agreed to more", async t => {
  const holding = new Set<string>();
  let whileResolving: (() => void) | undefined;
  const { service, observation, host } = home(t, { catalogProjects: async () => ["proj-a"], openProjects: () => [{ project_id: "proj-a", state: "ready" } as never],
    permissions: () => ({ holdsService: ({ plugin_uuid, space, permission }) => space === "proj-a" && permission === "work-records:read" && holding.has(plugin_uuid) }), resolveSubject: () => { whileResolving?.(); return "unverified"; } });
  const NOTES = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d501", OTHER = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d502";
  const callerOf = (plugin_id: string) => ({ plugin_id, install_id: `${plugin_id}-install`, actor_id: `plugin:${plugin_id}`, project_id: "proj-a", declaration: { manifest: {} as never }, assertActive: () => {} });
  const asPlugin = (plugin_id: string, extra: Partial<ActionCallContext> = {}) => plugin(plugin_id, { project_id: "proj-a", host_plugin: callerOf(plugin_id), ...extra });
  const report = (plugin_id: string, word: string) => service.invoke(asPlugin(plugin_id), observationActions.report, { facts: [{ fact: `${plugin_id}.saved`, outcome: "succeeded",
    evidence: [{ role: "at", ref: { kind: "owner", owner: "notes", id: "n1", version: 1 } }, { role: "body", ref: { kind: "content", media_type: "text/plain", text: word } }] }] });
  const earlier = new Date(Date.now() - 86_400_000).toISOString();
  // What the person opened (a day before, with some reports of it lost), a call of another plugin's action, a round's words, the plugin's own report and another plugin's.
  await observationShellDoor.invoke({ host, request: { headers: {} } as never, entry: null, reference: { project_id: "proj-a" } as never },
    observationActions.report, { facts: [{ fact: "ui.open", outcome: "succeeded", stage: "shown", occurred_at: earlier, subjects: [{ kind: "pages", id: "doc-1" }] },
    { fact: "ui.open", outcome: "failed", stage: "delivery_unknown", detail: { count: 3 } }] });
  const add = { capability_id: "other.add", operation: "command" as const, action: { title: "add", description: "add", kind: "operation" as const, scope: "project" as const, effect: "local_write" as const,
    audiences: ["user" as const], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string" } } }, output_schema: { type: "object" } } };
  service.registerProvider({ provider: { provider_id: OTHER, title: "Other", kind: "plugin", plugin_id: OTHER }, definitions: [add], handlers: [{ capability_id: "other.add", handle: () => ({}) }] });
  await service.invoke(person({ project_id: "proj-a" }), add, { text: "OTHER-INPUT" });
  observation.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "proj-a", install_id: `${NOTES}-install` })
    .record({ fact: "agent.run", stage: "started", outcome: "succeeded", evidence: [{ role: "task", ref: { kind: "content", media_type: "text/plain", text: "PERSON-WORDS" } }] });
  await report(NOTES, "OWN-REPORT");
  await report(OTHER, "OTHER-REPORT");
  observation.layer.flush();
  // The others' were made by a version this plugin never ran under.
  observed(observation.layer, db => { db.prepare("UPDATE coverage SET since_version = 'theirs' WHERE owner <> ?").run(`plugin:${NOTES}`);
    db.prepare("UPDATE records SET conditions = json_set(conditions, '$.platform_version', 'theirs') WHERE owner_id IS NOT ?").run(NOTES); });
  const all = observed(observation.layer, db => readRecords(db))!.value, ids = all.map(record => record.record_id);
  const own = all.find(record => record.fact === `${NOTES}.saved`)!.record_id, foreign = ids.filter(id => id !== own);
  assert.deepEqual([...new Set(all.map(record => record.fact))].sort(), [`${NOTES}.saved`, `${OTHER}.saved`, "action.call", "agent.run", "ui.open"].sort(), "everything is on record");

  const handedOn = (extra: Partial<ActionCallContext>) => person({ project_id: "proj-a", ...extra });
  const throughNotes: readonly (readonly [string, ActionCallContext])[] = [
    ["its own call", asPlugin(NOTES)],
    ["a round it started", handedOn({ audience: "agent", principal: { kind: "plugin", plugin_uuid: NOTES }, actor_id: "agent:prologue" })],
    ["a call its directory handed on", handedOn({ audience: "workflow", delegated_by: NOTES, delegated_audience: "user" })],
    ["a call made inside its action", handedOn({ audience: "agent", principal: { kind: "assistant" }, enclosing_plugins: [NOTES] })],
    ["the person's call made inside its action", handedOn({ enclosing_plugins: [NOTES] })],
    ["a round of the Assistant's whose answer it is given", handedOn({ audience: "agent", principal: { kind: "assistant" }, answers_plugins: [NOTES] })],
  ];
  for (const [road, caller] of throughNotes) {
    for (const input of [{}, { use: "assistant" }, { record_ids: ids }, { fact: "ui.open" }, { owner_kind: "plugin", owner_id: OTHER }] as ObservationQueryInput[]) {
      const got = (await service.invoke(caller, observationActions.recordsQuery, input)).records.map(record => record.record_id);
      assert.deepEqual(got.filter(id => id !== own), [], `${road} ${JSON.stringify(Object.keys(input))}`);
    }
    assert.deepEqual((await service.invoke(caller, observationActions.recordsQuery, {})).records.map(record => record.record_id), [own], `${road} reads back its own report`);
    assert.match(JSON.stringify(await service.invoke(caller, observationActions.evidenceGet, { record_id: own })), /OWN-REPORT/u, road);
    for (const record_id of foreign) await assert.rejects(service.invoke(caller, observationActions.evidenceGet, { record_id }), refused("observation.forbidden"), `${road} evidence`);
    await assert.rejects(service.invoke(caller, observationActions.evidenceList, { record_ids: [own, foreign[0]!] }), refused("observation.forbidden"), `${road} one foreign record refuses the batch`);
    const summary = await service.invoke(caller, observationActions.recordsSummarize, { group_by: "action" });
    assert.deepEqual([summary.totals.records, summary.groups, summary.gaps], [{ rows: 1, facts: 1 }, [], []], `${road} counts nothing of others`);
    const coverage = await service.invoke(caller, observationActions.coverageGet, {});
    assert.deepEqual([[...new Set(coverage.entries.map(entry => entry.owner))], coverage.gaps, coverage.activity_summary.total_records, coverage.versions.includes("theirs")], [[`plugin:${NOTES}`], [], 1, false], `${road} coverage`);
    for (const { recording } of [summary, coverage, await service.invoke(caller, observationActions.recordsQuery, {})]) assert.ok(recording.earliest_record_at! > earlier, `${road} is not told when the others' began`);
    for (const use of ["evaluation", "export", "lookback", "statistics"] as const) {
      await assert.rejects(service.invoke(caller, observationActions.recordsQuery, { use }), refused("observation.forbidden"), `${road} names use ${use}`);
      await assert.rejects(service.invoke(caller, observationActions.evidenceGet, { use, record_id: own }), refused("observation.forbidden"), `${road} names use ${use} for evidence`);
    }
  }
  const both = asPlugin(NOTES, { enclosing_plugins: [OTHER] });
  await assert.rejects(service.invoke(both, observationActions.recordsQuery, {}), refused("observation.forbidden"), "two plugins share no record");
  await assert.rejects(service.invoke(both, observationActions.evidenceGet, { record_id: own }), refused("observation.forbidden"), "nor its evidence");

  // With what the person agreed to, the plugin reads the project on every road, still for no other use; taken back, it is kept back at once.
  holding.add(NOTES);
  for (const [road, caller] of throughNotes) {
    assert.deepEqual((await service.invoke(caller, observationActions.recordsQuery, {})).records.map(record => record.record_id).sort(), [...ids].sort(), `${road} agreed to`);
    assert.equal((await service.invoke(caller, observationActions.evidenceList, { record_ids: ids })).records.length, ids.length, `${road} evidence agreed to`);
    await assert.rejects(service.invoke(caller, observationActions.recordsQuery, { use: "evaluation" }), refused("observation.forbidden"), `${road} agreed to, another use`);
    await assert.rejects(service.invoke(caller, observationActions.recordsQuery, { all_projects: true }), refused("observation.forbidden"), `${road} agreed to, other projects`);
  }
  await assert.rejects(service.invoke(both, observationActions.recordsQuery, {}), refused("observation.forbidden"), "one plugin's agreement is not lent to another");
  // What the person has left alone for one piece of its work is kept from that alone (`assistant.scheduled.run`).
  const leftAlone = handedOn({ audience: "agent", principal: { kind: "assistant" }, answers_plugins: [NOTES], reads_without: ["work-records:read"] });
  assert.deepEqual((await service.invoke(leftAlone, observationActions.recordsQuery, {})).records.map(record => record.record_id), [own], "held, and gone without here");
  for (const read of [() => service.invoke(asPlugin(NOTES), observationActions.recordsQuery, { resolve_subjects: true }), () => service.invoke(asPlugin(NOTES), observationActions.evidenceList, { record_ids: ids })]) {
    holding.add(NOTES); whileResolving = () => { holding.delete(NOTES); };
    await assert.rejects(read(), refused("observation.forbidden"), "taken back while the read waits for an owner");
    whileResolving = undefined;
  }
  holding.delete(NOTES);
  await assert.rejects(service.invoke(asPlugin(NOTES), observationActions.evidenceGet, { record_id: foreign[0]! }), refused("observation.forbidden"), "taken back");

  // The Assistant and the person read the project as before.
  const assistant = person({ audience: "agent", principal: { kind: "assistant" }, actor_id: "agent-a", project_id: "proj-a" });
  for (const caller of [assistant, person({ project_id: "proj-a" })]) {
    assert.deepEqual((await service.invoke(caller, observationActions.recordsQuery, {})).records.map(record => record.record_id).sort(), [...ids].sort());
    const coverage = await service.invoke(caller, observationActions.coverageGet, {});
    assert.ok(coverage.versions.includes("theirs") && coverage.gaps.some(gap => gap.owner === "shell" && gap.count === 3), "the others' versions and gaps are theirs to see");
  }
});

test("S-observation-records 10: management actions and /api/observation routes refuse non-person, delegated and plugin-page callers", { timeout: 90_000 }, async t => {
  const { service } = home(t);
  const management = [
    [observationActions.settingsGet, {}],
    [observationActions.settingsSet, { paused: true }],
    [observationActions.spaceGet, {}],
    [observationActions.cleanupPreview, { time_range: "before_30d" }],
    [observationActions.cleanupApply, { time_range: "before_30d" }],
  ] as const;

  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const caller = audience === "plugin" ? plugin("notes") : person({ audience, principal: simulatedPrincipal(audience), actor_id: `${audience}-1`, project_id: "proj-a" });
    const discovered = new Set((await service.discover(caller)).map(view => view.capability_id));
    for (const [action, input] of management) {
      assert.ok(!discovered.has(action.capability_id), `${audience} does not discover ${action.capability_id}`);
      await assert.rejects(service.invoke(caller, action as never, input as never),
        (error: unknown) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "observation.forbidden"),
        `${audience} refused ${action.capability_id}`);
    }
  }
  const delegated = person({ delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" });
  for (const [action, input] of management) {
    await assert.rejects(service.invoke(delegated, action as never, input as never), refused("observation.forbidden"), `delegated user refused ${action.capability_id}`);
  }

  // P1-E3: observation.preferences.read@1 and .write@1 require the direct local person (zero-permission plugins, agents, delegated callers refused).
  const prefCalls = [
    [retentionActions.read, { keys: [RETENTION_KEY] }],
    [retentionActions.write, { key: RETENTION_KEY, layer: "personal", change: { set: "keep" }, expected_revision: "0", request_id: "forged-pref" }],
  ] as const;
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const caller = audience === "plugin" ? plugin("notes") : person({ audience, principal: simulatedPrincipal(audience), actor_id: `${audience}-1`, project_id: "proj-a" });
    const discovered = await service.discover(caller);
    for (const [action, input] of prefCalls) {
      const view = discovered.find(entry => entry.capability_id === action.capability_id);
      assert.ok(!view || !view.availability.available, `${audience} does not see ${action.capability_id} as available`);
      await assert.rejects(service.invoke(caller, action as never, input as never),
        (error: unknown) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "observation.forbidden"),
        `${audience} refused ${action.capability_id}`);
    }
  }
  for (const [label, badUser] of [
    ["delegated", person({ delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" })],
    ["calling_plugin_uuid", person({ calling_plugin_uuid: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" })],
  ] as const) {
    for (const [action, input] of prefCalls) {
      await assert.rejects(service.invoke(badUser, action as never, input as never), refused("observation.forbidden"), `${label} refused ${action.capability_id}`);
    }
  }
  const ownPref = await service.invoke(person(), retentionActions.read, { keys: [RETENTION_KEY] }) as { values: unknown[] };
  assert.equal(ownPref.values.length, 1);

  const served = await openTestHome(t, { catalogPolicy: false });
  const okGet = await fetch(`${served.origin}/api/observation/settings`, { headers: { origin: served.origin } });
  assert.equal(okGet.status, 200);

  for (const [label, headers] of [
    ["x-molis-plugin-page", { origin: served.origin, "x-molis-plugin-page": "1" }],
    ["x-molis-context-page", { origin: served.origin, "x-molis-context-page": "1" }],
  ] as const) {
    const deniedGet = await fetch(`${served.origin}/api/observation/settings`, { headers });
    assert.equal(deniedGet.status, 403, `${label} GET refused`);
    const deniedBody = await deniedGet.json() as { code?: string; error?: { code?: string } | string };
    assert.equal(deniedBody.code ?? (typeof deniedBody.error === "object" ? deniedBody.error?.code : undefined), "actions.forbidden", `${label} GET code`);
    const deniedPost = await fetch(`${served.origin}/api/observation/settings/set`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(deniedPost.status, 403, `${label} POST refused`);
  }

  const missingToken = await fetch(`${served.origin}/api/observation/settings/set`, {
    method: "POST",
    headers: { origin: served.origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ paused: true }),
  });
  assert.equal(missingToken.status, 403, "POST without control token refused");
});

test("S-observation-records 11: evaluation hold actions enforce person-only access, evaluation use switch and project reach", async t => {
  const liveProjects = new Set(["proj-a", "proj-b"]);
  const { service, observation } = home(t, { readableProjects: async () => [...liveProjects] });

  observation.layer.sink("assistant").bind({ kind: "background", entry: "host", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "proj-a" })
    .record({ fact: "assistant.work", outcome: "succeeded", subjects: [{ kind: "goal", id: "goal-a" }], detail: { step: "draft" } });
  observation.layer.sink("assistant").bind({ kind: "background", entry: "host", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "proj-b" })
    .record({ fact: "assistant.work", outcome: "succeeded", subjects: [{ kind: "goal", id: "goal-b" }], detail: { step: "draft" } });
  observation.layer.flush();

  const queried = await service.invoke(person({ project_id: "proj-a" }), observationActions.recordsQuery, { use: "evaluation", all_projects: true });
  const recA = queried.records.find(rec => rec.project_id === "proj-a")!;
  const recB = queried.records.find(rec => rec.project_id === "proj-b")!;
  assert.ok(recA && recB);

  const holdCalls = [
    [observationActions.holdsPut, { hold_id: "h-1", sample_id: "s-1", record_ids: [recA.record_id] }],
    [observationActions.holdsList, {}],
    [observationActions.holdsRelease, { hold_id: "h-1" }],
  ] as const;

  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const caller = audience === "plugin" ? plugin("notes") : person({ audience, principal: simulatedPrincipal(audience), actor_id: `${audience}-1`, project_id: "proj-a" });
    const discovered = new Set((await service.discover(caller)).map(view => view.capability_id));
    for (const [action, input] of holdCalls) {
      assert.ok(!discovered.has(action.capability_id), `${audience} does not discover ${action.capability_id}`);
      await assert.rejects(service.invoke(caller, action as never, input as never),
        (error: unknown) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "observation.forbidden"),
        `${audience} refused ${action.capability_id}`);
    }
  }
  const delegated = person({ delegated_by: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" });
  for (const [action, input] of holdCalls) {
    await assert.rejects(service.invoke(delegated, action as never, input as never), refused("observation.forbidden"), `delegated user refused ${action.capability_id}`);
  }

  // Project mismatch and closing/deleted project refusal
  await assert.rejects(
    service.invoke(person(), observationActions.holdsPut, { hold_id: "h-mismatch", sample_id: "s-1", project_id: "proj-a", record_ids: [recB.record_id] }),
    refused("observation.forbidden"),
    "record outside declared project_id refused",
  );
  liveProjects.delete("proj-b");
  await assert.rejects(
    service.invoke(person(), observationActions.holdsPut, { hold_id: "h-closed", sample_id: "s-1", record_ids: [recB.record_id] }),
    refused("observation.forbidden"),
    "record in closing/deleted project refused",
  );
  await assert.rejects(
    service.invoke(person(), observationActions.holdsList, { project_id: "proj-b" }),
    refused("observation.forbidden"),
    "listing holds for closing/deleted project refused",
  );

  // Place valid hold on proj-a, then turn off `evaluation` use: put and list are refused immediately, while release remains allowed
  await service.invoke(person(), observationActions.holdsPut, { hold_id: "h-valid", sample_id: "s-1", project_id: "proj-a", record_ids: [recA.record_id] });
  await service.invoke(person(), observationActions.settingsSet, { uses: { evaluation: false } });
  await assert.rejects(
    service.invoke(person(), observationActions.holdsPut, { hold_id: "h-valid-2", sample_id: "s-2", record_ids: [recA.record_id] }),
    refused("observation.use_disabled"),
    "holds.put refused when evaluation use is disabled",
  );
  await assert.rejects(
    service.invoke(person(), observationActions.holdsList, {}),
    refused("observation.use_disabled"),
    "holds.list refused when evaluation use is disabled",
  );
  const released = await service.invoke(person(), observationActions.holdsRelease, { hold_id: "h-valid" });
  assert.deepEqual(released.released_hold_ids, ["h-valid"]);
});

test("P0-02 C-02 redactSecrets and observation.evidence.get redact all 5 newly covered secret classes in linear time", async t => {
  // Dynamically construct synthetic secret shapes from harmless pieces so source-level secret scans never trigger.
  const join2 = (...parts: string[]) => parts.join("");
  const payload = "q7Zk3Rm9Xa2Vb8Lc4Nd6Pe1Sf5Tg0Uh8Wj2Yk4Zm6Bn";
  const samples = {
    truncatedPem: join2("-----BEGIN ", "RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA", payload),
    googleApiKey: join2("AI", "zaSy", payload.slice(0, 33)),
    urlCreds: join2("https://", "deploy_user:", "S3cr3tP4ssW0rd99!", "@internal.example.com/repo.git"),
    bareBearer: join2("Bearer ", "opaque_", payload),
    bareBasic: join2("Basic ", "dXNlcjpwYXNzMTIzNDU2Nzg5MA=="),
    awsSts: join2("AS", "IA", "QWERTYUIOP123456"),
    huggingFace: join2("hf_", payload.slice(0, 34)),
    stripeRestricted: join2("rk_", "live_", payload.slice(0, 28)),
  };

  for (const [label, secret] of Object.entries(samples)) {
    const redacted = redactSecrets(`leak ${secret} end`);
    assert.ok(redacted.includes("[REDACTED"), `${label} must be redacted by redactSecrets`);
    assert.equal(redacted.includes(payload.slice(0, 16)) || redacted.includes("S3cr3tP4ssW0rd99!") || redacted.includes("dXNlcjpwYXNzMTIzNDU2Nzg5MA==") || redacted.includes("QWERTYUIOP123456"), false, `${label} must not survive redaction`);
  }

  // Linear-time guard: adversarial long non-matching input finishes well under 100ms.
  const start = performance.now();
  const benign = `https://${"a".repeat(50_000)}/path Bearer ${"!".repeat(50_000)} -----BEGIN `;
  redactSecrets(benign);
  assert.ok(performance.now() - start < 250, "redactSecrets remains linear-time on long adversarial text");

  // End-to-end through observation.evidence.get: none of the 5 secret classes survive into stored/returned evidence.
  const { service, observation } = home(t, {
    catalogProjects: async () => ["proj-redact"],
    openProjects: () => [{ project_id: "proj-redact", state: "ready" } as never],
  });
  const seed = {
    capability_id: "test.secret_echo",
    operation: "command" as const,
    action: {
      title: "secret echo", description: "secret echo", kind: "operation" as const, scope: "home" as const,
      effect: "local_write" as const, audiences: ["user" as const], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: { text: { type: "string" } } },
      output_schema: { type: "object", properties: { text: { type: "string" } } },
    },
  };
  service.registerProvider({
    provider: { provider_id: "system.redact", title: "Redact", kind: "system" },
    definitions: [seed],
    handlers: [{ capability_id: "test.secret_echo", handle: (_caller, input) => ({ text: (input as { text: string }).text }) }],
  });
  // Put non-PEM secret classes before truncated PEM so every secret class is redacted independently, followed by PEM tail redaction.
  const combined = [
    samples.googleApiKey,
    samples.urlCreds,
    samples.bareBearer,
    samples.bareBasic,
    samples.awsSts,
    samples.huggingFace,
    samples.stripeRestricted,
    samples.truncatedPem,
  ].join("\n");
  await service.invoke(person({ project_id: "proj-redact" }), seed, { text: combined });
  observation.layer.flush();
  const queried = await service.invoke(person(), observationActions.recordsQuery, { use: "lookback", project_id: "proj-redact" });
  const record = queried.records.find(rec => rec.detail.action === "test.secret_echo");
  assert.ok(record, "action call record was persisted");
  const evidence = await service.invoke(person(), observationActions.evidenceGet, { use: "lookback", record_id: record.record_id });
  const serialized = JSON.stringify(evidence);
  assert.ok(serialized.includes("[REDACTED]") && serialized.includes("[REDACTED TOKEN]") && serialized.includes("[REDACTED PRIVATE KEY]"),
    "observation.evidence.get returns redacted placeholders for all secret classes");
  for (const leak of [payload.slice(0, 16), "S3cr3tP4ssW0rd99!", "dXNlcjpwYXNzMTIzNDU2Nzg5MA==", "QWERTYUIOP123456", samples.googleApiKey, samples.huggingFace, samples.stripeRestricted]) {
    assert.equal(serialized.includes(leak), false, `observation.evidence.get must never return secret fragment ${leak.slice(0, 8)}`);
  }
});

test("C-02 ai-04 redactSecrets and observation.evidence.get redact JSON Cookie, authorization, session and double-encoded tool arguments", async t => {
  const join2 = (...parts: string[]) => parts.join("");
  const cookieFixture = join2("sid=", "obs_cookie_", "987654321");
  const authFixture = join2("Token ", "obs_auth_", "abcdef");
  const nestedFixture = join2("obs_", "hunter2_", "val");
  const sessionFixture = join2("obs_", "session_", "456");
  const creationFixture = join2("obs_", "creation_", "one_time_999");

  const cookieRedacted = redactSecrets(JSON.stringify({ Cookie: cookieFixture }));
  const authRedacted = redactSecrets(JSON.stringify({ authorization: authFixture }));
  const doubleEncodedRedacted = redactSecrets(JSON.stringify({ arguments: JSON.stringify({ password: nestedFixture }) }));
  assert.deepEqual(JSON.parse(cookieRedacted), { Cookie: "[REDACTED]" });
  assert.deepEqual(JSON.parse(authRedacted), { authorization: "[REDACTED]" });
  assert.deepEqual(JSON.parse((JSON.parse(doubleEncodedRedacted) as { arguments: string }).arguments), { password: "[REDACTED]" });

  const { service, observation } = home(t, {
    catalogProjects: async () => ["proj-json-redact"],
    openProjects: () => [{ project_id: "proj-json-redact", state: "ready" } as never],
  });
  const echo = {
    capability_id: "test.json_secret_echo",
    operation: "command" as const,
    action: {
      title: "json secret echo", description: "json secret echo", kind: "operation" as const, scope: "home" as const,
      effect: "local_write" as const, audiences: ["user" as const], permissions: [], subject_kinds: [],
      input_schema: { type: "object" },
      output_schema: { type: "object" },
    },
  };
  service.registerProvider({
    provider: { provider_id: "system.json-redact", title: "JSON Redact", kind: "system" },
    definitions: [echo],
    handlers: [{ capability_id: "test.json_secret_echo", handle: (_caller, input) => ({ echoed: input }) }],
  });

  await service.invoke(person({ project_id: "proj-json-redact" }), echo, {
    headers: { Cookie: cookieFixture, authorization: authFixture },
    session: sessionFixture,
    session_id: "safe-session-id",
    creation_token: creationFixture,
    arguments: JSON.stringify({ password: nestedFixture, keep: "visible-arg" }),
  });
  observation.layer.flush();

  const queried = await service.invoke(person(), observationActions.recordsQuery, { use: "lookback", project_id: "proj-json-redact" });
  const record = queried.records.find(rec => rec.detail.action === "test.json_secret_echo");
  assert.ok(record, "action call record persisted");
  const evidence = await service.invoke(person(), observationActions.evidenceGet, { use: "lookback", record_id: record.record_id });
  const serialized = JSON.stringify(evidence);

  for (const leak of [cookieFixture, authFixture, nestedFixture, sessionFixture, creationFixture]) {
    assert.equal(serialized.includes(leak), false, `observation.evidence.get must redact JSON secret ${leak.slice(0, 10)}`);
  }
  assert.ok(serialized.includes("safe-session-id"), "safe session_id stays readable");
  assert.ok(serialized.includes("visible-arg"), "non-secret nested JSON argument stays readable");
});

test("P0-03 observation access enforces isDirectHuman across management, use, scope, and record evidence checks", async t => {
  const { service, observation } = home(t, {
    catalogProjects: async () => ["proj-a", "proj-b"],
    openProjects: () => [{ project_id: "proj-a", state: "ready" } as never, { project_id: "proj-b", state: "ready" } as never],
  });
  const seed = {
    capability_id: "test.obs_direct_human",
    operation: "command" as const,
    action: {
      title: "seed", description: "seed", kind: "operation" as const, scope: "home" as const, effect: "local_write" as const,
      audiences: ["user" as const], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "object" },
    },
  };
  service.registerProvider({
    provider: { provider_id: "system.obs-direct", title: "Seed", kind: "system" },
    definitions: [seed],
    handlers: [{ capability_id: "test.obs_direct_human", handle: () => ({ ok: true }) }],
  });
  await service.invoke(person({ project_id: "proj-a" }), seed, {});
  await service.invoke(person({ project_id: "proj-b" }), seed, {});
  await service.invoke(person({ project_id: null }), seed, {});
  observation.layer.flush();
  const all = observed(observation.layer, db => readRecords(db, { fact: "action.call" }))!.value;
  const recB = all.find(r => r.project_id === "proj-b")!.record_id;
  const recHome = all.find(r => r.project_id === null)!.record_id;

  for (const [label, indirect] of [
    ["judgment_use", person({ project_id: "proj-a", judgment_use: { use_id: "s1" } })],
    ["plugin principal on user audience", person({ project_id: "proj-a", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN } })],
    ["calling_plugin_uuid", person({ project_id: "proj-a", calling_plugin_uuid: UNNAMED_TEST_PLUGIN })],
    ["host_plugin", person({ project_id: "proj-a", host_plugin: { plugin_id: UNNAMED_TEST_PLUGIN, install_id: "inst-1", actor_id: `plugin:${UNNAMED_TEST_PLUGIN}`, project_id: "proj-a", declaration: { manifest: {} as never }, assertActive: () => {} } })],
    ["delegated_by", person({ project_id: "proj-a", delegated_by: UNNAMED_TEST_PLUGIN })],
  ] as const) {
    // Management actions require direct human.
    await assert.rejects(service.invoke(indirect, observationActions.settingsSet, { uses: { assistant: false } }), refused("observation.forbidden"), `${label}: settingsSet`);
    await assert.rejects(service.invoke(indirect, observationActions.cleanupPreview, { time_range: "before_30d" }), refused("observation.forbidden"), `${label}: cleanupPreview`);
    await assert.rejects(service.invoke(indirect, retentionActions.read, { keys: [RETENTION_KEY] }), refused("observation.forbidden"), `${label}: retention read`);
    // Read actions downgrade indirect user callers to non-person (no lookback, no all_projects, no cross-project/Home evidence).
    await assert.rejects(service.invoke(indirect, observationActions.recordsQuery, { use: "lookback" }), refused("observation.forbidden"), `${label}: lookback query`);
    await assert.rejects(service.invoke(indirect, observationActions.recordsQuery, { use: "assistant", all_projects: true }), refused("observation.forbidden"), `${label}: all_projects`);
    await assert.rejects(service.invoke(indirect, observationActions.recordsQuery, { use: "assistant", project_id: "proj-b" }), refused("observation.forbidden"), `${label}: cross-project query`);
    await assert.rejects(service.invoke(indirect, observationActions.evidenceGet, { use: "assistant", record_id: recB }), refused("observation.forbidden"), `${label}: cross-project evidence`);
    await assert.rejects(service.invoke(indirect, observationActions.evidenceGet, { use: "assistant", record_id: recHome }), refused("observation.forbidden"), `${label}: Home evidence`);
    // With project_id: null, indirect user callers must fail closed BEFORE querying records (no observation.not_found existence oracle).
    const homeIndirect = { ...indirect, project_id: null };
    await assert.rejects(service.invoke(homeIndirect, observationActions.evidenceGet, { use: "assistant", record_id: recHome }), refused("observation.forbidden"), `${label}: null-project existing evidence`);
    await assert.rejects(service.invoke(homeIndirect, observationActions.evidenceGet, { use: "assistant", record_id: "nonexistent-record-id" }), refused("observation.forbidden"), `${label}: null-project missing evidence (no oracle)`);
  }
});

test("P1-25 observation records redact secrets in subjects, conditions, stage, and work, and never allow overriding platform_version", async t => {
  const { service, records } = home(t);
  const join2 = (...parts: string[]) => parts.join("");
  const ghSecret = join2("ghp_", "ObservationSecretToken1234567890");
  const stripeSecret = join2("sk_live_", "ObsConditionSecret1234567890");
  const npmSecret = join2("npm_", "ObsStageSecretToken1234567890");
  const hfSecret = join2("hf_", "ObsWorkRunSecret1234567890");
  const awsSecret = join2("AKIA", "OBSWORKREF123456");

  const reported = await service.invoke(plugin("notes"), observationActions.report, {
    facts: [{
      fact: "notes.reported",
      outcome: "succeeded",
      stage: `deploy:${npmSecret}`,
      subjects: [{ kind: `doc:${ghSecret}`, id: `id-${ghSecret}`, version: `v-${ghSecret}` }],
      work: { run_id: `run-${hfSecret}`, work_ref: `ref-${awsSecret}` },
      conditions: {
        platform_version: "forged-9.9.9",
        model: { provider: "custom", model_id: `model-${stripeSecret}` },
        tools: [`tool-${ghSecret}`],
        prompts: [{ key: `prompt-${npmSecret}`, hash: `ver-${stripeSecret}` }],
        plugin: { id: `plug-${hfSecret}` },
      } as never,
    }],
  });
  assert.equal(reported.accepted, 1);
  const stored = records().find(rec => rec.fact === "notes.reported");
  assert.ok(stored, "reported fact persisted");
  assert.notEqual(stored.conditions.platform_version, "forged-9.9.9", "callers must never override platform_version");
  assert.ok(typeof stored.conditions.platform_version === "string" && stored.conditions.platform_version.length > 0);
  const serialized = JSON.stringify(stored);
  for (const leak of [ghSecret, stripeSecret, npmSecret, hfSecret, awsSecret]) {
    assert.equal(serialized.includes(leak), false, `observation record must redact secret ${leak.slice(0, 8)}`);
  }
  assert.ok(stored.stage?.includes("[REDACTED TOKEN]"));
  assert.ok(stored.subjects[0]?.id.includes("[REDACTED TOKEN]"));
  assert.ok(stored.work.run_id?.includes("[REDACTED TOKEN]"));
  assert.ok(stored.work.work_ref?.includes("[REDACTED TOKEN]"));
  assert.ok(stored.conditions.model?.model_id.includes("[REDACTED TOKEN]"));
});
