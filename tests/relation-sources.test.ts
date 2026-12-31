import assert from "node:assert/strict";
import test from "node:test";
import { type ActionDefinition, bindActionHandler, WORK_EXECUTOR_PROTOCOL } from "@molis-ai/molis-work-contracts/platform/actions";
import { takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { relationPorts } from "../apps/local-host/dist/relation-ports.js";
import { observationHome, person, pluginCaller } from "./fixtures/observation-home.js";

/* What finding relations between matters rests on (122-3): who did what to which object, from the work records, and whose conversation a session is. */
const SINCE = "2026-12-01T00:00:00.000Z";

test("122-3 the records say who changed or was given which object, and leave out whatever nobody did on purpose", async t => {
  const f = observationHome(t), edit: ActionDefinition = { capability_id: "notes.edit", operation: "command", action: { title: "Edit", description: "Edit a note.", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent", "workflow", "plugin"],
    permissions: ["notes:write"], subject_kinds: ["note"], input_subject: { id: "id" }, result_subject: { id: "id", revision: "rev" }, input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, output_schema: { type: "object", properties: { id: { type: "string" }, rev: { type: "string" } } } } } as never;
  f.service.registerProvider({ provider: { provider_id: "notes", title: "Notes", kind: "system" }, definitions: [edit], handlers: [bindActionHandler(edit, input => { const { id } = input as { id: string }; if (id === "bad") throw new Error("no"); return id === "marked" ? { id } : { id, rev: "2" }; })] } as never);
  const may = { permissions: ["notes:write"] }, call = (id: string, caller: ReturnType<typeof person>) => f.service.invoke(caller, { capability_id: "notes.edit", provider_id: "notes" }, { id }).catch(() => undefined);
  await call("mine", person(may)); await call("talked", person({ ...may, audience: "agent", principal: { kind: "assistant" }, runtime_session_id: "s1" }));
  await call("flow", person({ ...may, audience: "workflow", principal: { kind: "workflow" } } as never)); await call("bad", person(may)); await call("elsewhere", person({ ...may, project_id: "p2" }));
  await call("marked", person(may));
  await withObservationSource("system_check", () => call("checked", person(may)));
  const agent = f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: "a", project_id: "p1" }), session = { kind: "agent_session", id: "s2" };
  agent.record({ fact: "agent.materials", outcome: "succeeded", subjects: [session, { kind: "note", id: "given", version: 3 }] });
  agent.record({ fact: "agent.changes", outcome: "succeeded", subjects: [session, { kind: "workspace_file", id: "w:a.md", version: "d1" }] });
  agent.record({ fact: "agent.run", outcome: "succeeded", stage: "started", subjects: [session] });
  const read = (caller = person()) => f.layer.objectTouches(caller, SINCE);
  const { touches, missing } = await read();
  assert.deepEqual(touches.map(({ session: by, did, subject, version }) => [by ?? "person", did, subject.id, version]), [["person", "changed", "mine", "2"], ["s1", "changed", "talked", "2"], ["person", "other", "marked", undefined],
    ["s2", "used", "given", "3"], ["s2", "changed", "w:a.md", "d1"], ["s2", "other", "s2", undefined]]);
  assert.deepEqual(missing, []);
  assert.deepEqual((await f.layer.objectTouches(person(), "2027-01-01T00:00:00.000Z")).touches, []);
  await assert.rejects(read(pluginCaller("other")), { code: "observation.forbidden" });
  await assert.rejects(read(person({ audience: "agent", principal: { kind: "assistant" }, answers_plugins: ["other"] })), { code: "observation.forbidden" }, "nor to a round whose answer goes to one");

  f.at("2026-12-02T08:00:00.000Z"); await f.service.invoke(person(), observationActions.settingsSet, { paused: true });
  assert.deepEqual((await read()).missing, [{ code: "paused", from: "2026-12-02T08:00:00.000Z" }]);
  f.at("2026-12-02T09:00:00.000Z"); await f.service.invoke(person(), observationActions.settingsSet, { paused: false });
  assert.deepEqual((await read()).missing, [{ code: "paused", from: "2026-12-02T08:00:00.000Z", to: "2026-12-02T09:00:00.000Z" }], "a pause that is over is still a stretch nobody can look at");
  await f.service.invoke(person(), observationActions.settingsSet, { uses: { assistant: false } });
  assert.deepEqual(await read(), { touches: [], missing: [{ code: "off" }] });
});

test("122-3 a session is the conversation its plugin declares, or of the one it works for; what has nothing under way or is unknown says so", async () => {
  const executor = { plugin_uuid: "maker", actions: [{ capability_id: "maker.open", action: { ...WORK_EXECUTOR_PROTOCOL["session.open"], subject_kinds: ["maker_talk"] } }] }, taker = { plugin_uuid: "taker", agent: { conversation: { takes_work: { role_ids: ["r"] } } } };
  const known: Record<string, object> = { own: { owner: { plugin_id: "maker" }, item_id: "t1" }, part: { owner: { plugin_id: "maker" } }, carried: { owner: { plugin_id: "maker" }, item_id: "t2" }, taken: { owner: { plugin_id: "taker" } }, stranger: { owner: { plugin_id: "other" }, item_id: "t9" } }, phases: Record<string, string> = { own: "running", over: "completed" };
  const loaded: string[] = [], adapter = { collaboration: { boards: { handouts: { load: async (id: string) => { loaded.push(id); } } } }, projectBoard: { inHand: async () => ["stranger"], read: async () => ({ items: [{ session_id: "b", waits_for: ["a"] }, { session_id: "c" }] }) },
    readSessionStatus: async ({ session_id }: { session_id: string }) => { if (!phases[session_id]) throw new Error("gone"); return { status: { latest_phase: phases[session_id] } }; } };
  const ports = relationPorts({ agents: async () => ({ runs: () => true, adapter: () => adapter, allAbove: async (id: string) => id === "part" ? ["own"] : [], conversation: (id: string) => loaded.includes(id) ? known[id] : undefined }) as never, manifests: async () => [executor, taker] as never,
    works: () => ({ ofSession: (actor: string, id: string) => actor === person().actor_id && id === "talk" ? { work_id: "w1" } : id === "inside" ? { work_id: "w2", work_item_id: "m1" } : undefined, carriedIn: (_actor: string, id: string) => id === "carried" ? { work_id: "w3", work_item_id: "m2" } : undefined }) as never });
  const { found, kinds } = await ports.conversations(person(), ["own", "part", "taken", "stranger", "over", "talk", "inside", "carried"]);
  const own = { subject: { kind: "maker_talk", id: "t1" } };
  assert.deepEqual([...found].map(([id, chain]) => [id, ...chain.map(({ session, places }) => [session, places])]), [
    ["own", ["own", [own]]], ["part", ["part", []], ["own", [own]]], ["taken", ["taken", [{ subject: { kind: takenWorkKind("taker"), id: "taken" } }]]], ["stranger", ["stranger", []]], ["over", ["over", []]],
    ["talk", ["talk", [{ subject: { kind: "assistant_work", id: "w1" } }]]], ["inside", ["inside", [{ item_id: "m1" }]]], ["carried", ["carried", [{ item_id: "m2" }, { subject: { kind: "maker_talk", id: "t2" } }]]]]);
  assert.deepEqual([...await ports.underWay(person(), ["own", "taken", "stranger", "over", "talk"])], ["own", "stranger"]);
  assert.deepEqual([...kinds], ["assistant_work", "maker_talk", takenWorkKind("taker")]);
  assert.deepEqual(await ports.waits(person()), [{ session: "b", after: "a" }]);
  const bare = relationPorts({ agents: async () => undefined, manifests: async () => [] });
  assert.deepEqual([await bare.waits(person()), (await bare.touches(person(), SINCE)).missing], [[], [{ code: "lost" }]], "a Host that keeps no records says that none were there to look at");
});

test("117-5 what the person keeps doing by hand is counted from their own changes alone, and is given to no plugin", async t => {
  const f = observationHome(t), command = (capability_id: string, operation: "command" | "query" = "command"): ActionDefinition => ({ capability_id, operation, action: { title: "Edit", description: "Edit a note.", kind: operation === "command" ? "operation" : "query", effect: operation === "command" ? "local_write" : "read", scope: "project", audiences: ["user", "agent", "workflow", "plugin"],
    permissions: ["notes:write"], subject_kinds: [], input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object", properties: { id: { type: "string" } } } } }) as never;
  const definitions = [command("notes.edit"), command("notes.file"), command("notes.list", "query")];
  f.service.registerProvider({ provider: { provider_id: "notes", title: "Notes", kind: "system" }, definitions, handlers: definitions.map(one => bindActionHandler(one, () => ({}))) } as never);
  const may = { permissions: ["notes:write"] }, call = (capability_id: string, caller: ReturnType<typeof person>) => f.service.invoke(caller, { capability_id, provider_id: "notes" }, {});
  for (const at of ["2026-12-01T02:00:00.000Z", "2026-12-02T02:00:00.000Z", "2026-12-02T03:00:00.000Z"]) { f.at(at); await call("notes.edit", person(may)); await call("notes.list", person(may)); }
  await call("notes.file", person(may)); await call("notes.file", person(may));
  for (let n = 0; n < 3; n++) { await call("notes.file", person({ ...may, audience: "agent", principal: { kind: "assistant" }, runtime_session_id: "s1" })); await call("notes.file", person({ ...may, project_id: "p2" })); }
  await withObservationSource("system_check", () => call("notes.file", person(may)));
  const read = (caller = person()) => f.layer.handiwork(caller, SINCE, 3, at => at.slice(0, 10)), [edits, ...others] = await read();
  assert.deepEqual(others, [], "two by hand is no habit, whatever others did, and reading is not doing");
  assert.deepEqual({ ...edits, record_ids: edits!.record_ids.length }, { action: "notes.edit", provider_id: "notes", times: 3, days: ["2026-12-01", "2026-12-02"], record_ids: 3 });
  assert.deepEqual(await f.layer.handiwork(person(), "2026-12-02T00:00:00.000Z", 3, at => at.slice(0, 10)), []);
  await assert.rejects(read(pluginCaller("other")), { code: "observation.forbidden" });
  await f.service.invoke(person(), observationActions.settingsSet, { uses: { assistant: false } });
  assert.deepEqual(await read(), []);
});
