import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CHARACTER_TASK_SELECTION_SCHEMA, parseCharacterChoiceRef, type CharacterRoleRef, type PluginCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentFrozenCharacter, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { suggestRound } from "./fixtures/agent-suggest-round.js";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { openCharacters } from "./fixtures/characters-store.js";
import type { PluginRoleOffer, PluginRoleSource } from "@molis-ai/molis-work-module-characters";
import { Dispatches } from "../horizontal/agent-host/dist/dispatch/dispatch.js";

// S-character-role-scope: role content comes from the caller’s own original and the member’s project.

const PROJECT_A = "project-a", PROJECT_B = "project-b";
const content = { title: "核对者", instructions: "先核对证据。", host_tools: ["read-file"] };

function space(t: { after(callback: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), "molis-role-scope-")), opened: Array<ReturnType<typeof openCharacters>> = [];
  t.after(() => { for (const handle of opened.reverse()) handle.close(); rmSync(home, { recursive: true, force: true }); });
  const as = (actor: string) => { const handle = openCharacters(home, actor); opened.push(handle); return handle.service; };
  return { as };
}
const refused = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

test("S-character-role-scope ROLE-11: another person's role and another project's member resolve to nothing and their content cannot be read", t => {
  const { as } = space(t), owner = as("actor-a"), other = as("actor-b");
  const original = owner.create(content), member = owner.roles.addMember(PROJECT_A, original.character_id);
  const personal = { kind: "personal", character_id: original.character_id } as const, inProject = { kind: "project", member_id: member.current.member_id } as const;
  const frozen = owner.roles.snapshot(PROJECT_A, member.current);
  assert.equal(frozen.instructions, content.instructions, "the owner's own choice in its own project resolves");
  // Another person: the same ids name nothing of theirs, through either selection or content reads.
  assert.throws(() => other.roles.effective(PROJECT_A, personal), refused("characters.disabled"));
  assert.throws(() => other.roles.effective(PROJECT_A, inProject), refused("characters.disabled"));
  assert.throws(() => other.roles.snapshot(PROJECT_A, member.current), refused("characters.not_found"));
  assert.throws(() => other.roles.snapshot(null, personal), refused("characters.not_found"));
  // Another project: a member belongs to the project it was added to; its content is not read from elsewhere, nor from personal work.
  assert.throws(() => owner.roles.effective(PROJECT_B, inProject), refused("characters.disabled"));
  assert.throws(() => owner.roles.effective(null, inProject), refused("characters.disabled"));
  assert.throws(() => owner.roles.snapshot(PROJECT_B, member.current), refused("characters.not_found"));
});

test("S-character-role-scope ROLE-16: a member reference with the wrong original is refused", t => {
  const { as } = space(t), owner = as("actor-a");
  const first = owner.create(content), second = owner.create({ ...content, title: "另一个", instructions: "别的做法" });
  const member = owner.roles.addMember(PROJECT_A, first.character_id);
  const mismatched: CharacterRoleRef = { ...member.current, original: { kind: "personal", character_id: second.character_id } };
  assert.throws(() => owner.roles.snapshot(PROJECT_A, mismatched), refused("characters.not_found"));
});

test("S-character-role-scope ROLE-16: a choice is a stable reference only; a version, a body or an owner riding along is refused by the start contract", () => {
  for (const choice of [{ kind: "personal", character_id: "c" }, { kind: "project", member_id: "m" }, { kind: "plugin", plugin_id: "p", role_id: "r" }, { kind: "assistant" }]) assertActionInput(CHARACTER_TASK_SELECTION_SCHEMA, choice);
  // A version, a body or an owner riding along is dropped before the start reads the choice (batch 113 W1-b).
  for (const [forged, clean] of [
    [{ kind: "personal", character_id: "c", version: 3 }, { kind: "personal", character_id: "c" }],
    [{ kind: "project", member_id: "m", member_version: 2 }, { kind: "project", member_id: "m" }],
    [{ kind: "project", member_id: "m", instructions: "伪造正文" }, { kind: "project", member_id: "m" }],
    [{ kind: "personal", character_id: "c", owner_actor_id: "actor-b" }, { kind: "personal", character_id: "c" }],
    [{ kind: "project", member_id: "m", project_id: PROJECT_B }, { kind: "project", member_id: "m" }],
  ] as const) assert.deepEqual(assertActionInput(CHARACTER_TASK_SELECTION_SCHEMA, forged), clean, JSON.stringify(forged));
  for (const forged of [
    { kind: "assistant", character_id: "c" },
    { kind: "personal", character_id: "" },
    { kind: "original", character_id: "c" },
  ]) assert.throws(() => assertActionInput(CHARACTER_TASK_SELECTION_SCHEMA, forged), refused("actions.input_invalid"), JSON.stringify(forged));
});

test("S-character-role-scope ROLE-08: a running round keeps its admitted content and the next round reads the saved edit", t => {
  const owner = space(t).as("actor-a"), original = owner.create(content);
  const { current } = owner.roles.addMember(PROJECT_A, original.character_id);
  const choice = { kind: "project", member_id: current.member_id } as const;
  const start = () => {
    const effective = owner.roles.effective(PROJECT_A, choice);
    assert.ok(effective.kind === "role");
    return owner.roles.snapshot(PROJECT_A, effective.role);
  };
  const first = start();
  owner.update(original.character_id, { ...content, instructions: "补充来源。", host_tools: [] });
  const next = start();
  assert.deepEqual(next.ref, first.ref);
  assert.equal(first.instructions, content.instructions);
  assert.deepEqual(first.host_tools, ["read-file"]);
  assert.equal(next.instructions, "补充来源。");
  assert.deepEqual(next.host_tools, []);
});

test("S-character-role-scope ROLE-08: a turned-off role is refused as a new choice and removal ends access", t => {
  const owner = space(t).as("actor-a"), original = owner.create(content);
  const { current } = owner.roles.addMember(PROJECT_A, original.character_id);
  const choice = { kind: "project", member_id: current.member_id } as const;
  owner.roles.setMemberState(PROJECT_A, choice.member_id, "disabled");
  assert.throws(() => owner.roles.effective(PROJECT_A, choice), refused("characters.disabled"));
  assert.equal(owner.roles.snapshot(PROJECT_A, current).instructions, content.instructions);
  owner.roles.setMemberState(PROJECT_A, choice.member_id, "removed");
  assert.throws(() => owner.roles.snapshot(PROJECT_A, current), refused("characters.not_found"));
  const kept = owner.create(content), elsewhere = owner.roles.addMember(PROJECT_B, kept.character_id);
  owner.setState(kept.character_id, "tombstoned");
  assert.throws(() => owner.roles.snapshot(PROJECT_B, elsewhere.current), refused("characters.not_found"));
  assert.throws(() => owner.roles.snapshot(null, elsewhere.current.original), refused("characters.not_found"));
});

const REVIEWER: PluginCharacterRef = { kind: "plugin", plugin_id: "2a4f6f0e-6f5e-4c22-9d7e-0f3f5a1f9b10", role_id: "reviewer" };

test("S-character-role-scope G-10: a plugin's role is chosen only in the project whose plugin offers it, by the person who left it on", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-plugin-role-scope-")), opened: Array<ReturnType<typeof openCharacters>> = [];
  t.after(() => { for (const handle of opened.reverse()) handle.close(); rmSync(home, { recursive: true, force: true }); });
  let internal = false, offer: PluginRoleOffer[] = [{ ref: REVIEWER, title: "审阅", purpose: "", plugin_title: "插件" }], words = "先核对证据。";
  const source = (project_id: string): PluginRoleSource => ({ project_id, list: () => offer,
    read: () => offer.some(item => !item.unavailable) ? { title: "审阅", instructions: words, internal } : null });
  const as = (actor: string, project: string) => { const handle = openCharacters(home, actor, source(project)); opened.push(handle); return handle.service.roles; };
  const inA = as("actor-a", PROJECT_A), inB = as("actor-a", PROJECT_B), other = as("actor-b", PROJECT_A);
  assert.deepEqual(inA.effective(PROJECT_A, REVIEWER), { kind: "role", source: "task", role: REVIEWER });
  // A store opened for one project never answers for another, nor for work without a project.
  for (const project of [PROJECT_B, null]) {
    assert.throws(() => inA.effective(project, REVIEWER), refused("characters.disabled"));
    assert.throws(() => inA.snapshot(project, REVIEWER), refused("characters.not_found"));
  }
  assert.throws(() => inA.effective(PROJECT_A, { ...REVIEWER, role_id: "undeclared" }), refused("characters.disabled"));

  const running = inA.snapshot(PROJECT_A, REVIEWER);
  assert.deepEqual([running.instructions, running.host_tools, running.project_id, running.owner_actor_id], [words, null, PROJECT_A, "actor-a"], "its words, and no tool of its own");
  inA.setPluginRoleState(PROJECT_A, REVIEWER, "disabled");
  assert.throws(() => inA.effective(PROJECT_A, REVIEWER), { code: "characters.disabled", text_key: "common.error.character-disabled" });
  assert.equal(inA.snapshot(PROJECT_A, REVIEWER).instructions, words, "a round already running goes on");
  assert.equal(inB.effective(PROJECT_B, REVIEWER).kind, "role", "another project keeps it");
  assert.equal(other.effective(PROJECT_A, REVIEWER).kind, "role", "another person's switch is their own");
  inA.setPluginRoleState(PROJECT_A, REVIEWER, "active");

  // A prompt its plugin keeps internal works in a round and is handed to nobody.
  internal = true;
  assert.equal(inA.snapshot(PROJECT_A, REVIEWER).instructions, words);
  assert.throws(() => inA.readablePluginContent(PROJECT_A, REVIEWER), { code: "characters.invalid", text_key: "workbench.plugin-role-offers.error.internal" });
  internal = false;
  assert.equal(inA.readablePluginContent(PROJECT_A, REVIEWER).instructions, words);

  // The plugin changes its words, stops, and leaves.
  words = "补充来源。";
  assert.equal(inA.snapshot(PROJECT_A, REVIEWER).instructions, words);
  assert.notEqual(running.instructions, words, "the running round keeps what it started with");
  offer = [{ ...offer[0]!, unavailable: "plugin_stopped" }];
  assert.throws(() => inA.effective(PROJECT_A, REVIEWER), { code: "characters.disabled", text_key: "common.error.character-plugin-stopped" });
  offer = [];
  assert.throws(() => inA.effective(PROJECT_A, REVIEWER), { code: "characters.disabled", text_key: "common.error.character-removed" });
  assert.throws(() => inA.snapshot(PROJECT_A, REVIEWER), refused("characters.not_found"), "a running round is not dispatched again without its plugin");
  assert.throws(() => inA.setPluginRoleState(PROJECT_A, REVIEWER, "active"), refused("characters.not_found"));
});

test("S-character-role-scope G-10: a stored or sent plugin role is its two ids and nothing else", () => {
  assert.deepEqual(parseCharacterChoiceRef(REVIEWER), REVIEWER);
  for (const forged of [{ ...REVIEWER, instructions: "伪造正文" }, { ...REVIEWER, install_id: "i" }, { kind: "plugin", plugin_id: "p" }, { ...REVIEWER, role_id: " " }, { ...REVIEWER, plugin_id: "x".repeat(201) }])
    assert.equal(parseCharacterChoiceRef(forged), null, JSON.stringify(forged));
});

for (const whose of ["one of the person's own can withhold it", "a plugin's, which may not name it, leaves it"] as const) test(`S-character-role-scope the planner result tool is the mode's: ${whose}`, async t => {
  const theirs = whose.startsWith("one");
  const f = await suggestRound(t);
  t.after(() => f.close());
  const authority = f.authority("read-only", ["read-file", "submit-result"]);
  authority.manifest.roles[0]!.result_schema = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };
  const character: AgentFrozenCharacter = { ref: theirs ? { kind: "personal", character_id: "reader" } : REVIEWER, character_id: "reader", title: "Reader",
    owner_actor_id: f.owner.actor_id, project_id: theirs ? null : f.owner.project_id, instructions: "Read the project.", saved_at: "2026-12-10T00:00:00Z", host_tools: ["read-file"] };
  authority.resolveCharacter = () => character;
  authority.readCharacter = () => character;
  const run = await f.host.start("prologue", { ...f.owner, session: f.session, directory: f.directory, task: "Read.", role_id: "writer", character: character.ref }, authority);
  const ended = Promise.withResolvers<AgentRunView>();
  const unsubscribe = f.adapter.observe(run.ref, view => { if (["completed", "failed", "cancelled"].includes(view.phase)) ended.resolve(view); });
  const view = await ended.promise.finally(unsubscribe);
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.deepEqual([...view.frozen.host_tools].sort(), theirs ? ["read-file"] : ["read-file", "submit-result"]);
  assert.ok(f.requests.length > 0);
  assert.ok(f.requests.every(request => Boolean(request.tools?.some(tool => tool.name === "submit-result")) !== theirs));
  assert.equal(view.submitted_result, undefined);
});

test("S-character-role-scope a mode of the caller's own that only reads, as a conversation a time opened, still gives a change as a suggestion; a role chosen for a round that only reads does not, and neither hands work on without a tool for it", async t => {
  const f = await suggestRound(t);
  t.after(() => f.close());
  const offered = async (execution: "read-only" | "operate", chosen?: AgentFrozenCharacter) => {
    const authority = f.authority(execution, ["read-file"]), actions = authority.actions!, unused = async () => { throw new Error("nothing is called here"); };
    authority.actions = async (...asked) => ({ ...await actions(...asked), offer: unused, delegate: { start: unused, status: unused, follow_up: unused, stop: unused, looking: () => ({ start: unused, status: unused, follow_up: unused, stop: unused, looks: true as const }) } });
    if (chosen) authority.resolveCharacter = authority.readCharacter = () => structuredClone(chosen);
    const from = f.requests.length, { ref } = await f.host.start("prologue", { ...f.owner, session: f.session, directory: f.directory, task: "Look at the notes.", role_id: "writer", action_gateway: true, ...(chosen ? { character: chosen.ref } : {}) }, authority);
    assert.equal((await f.finished(ref)).phase, "completed");
    return f.requests[from]!.tools!.map(tool => tool.name).filter(name => ["suggest-action", "delegate-work"].includes(name));
  };
  const reader: AgentFrozenCharacter = { ref: REVIEWER, character_id: "reader", title: "Reader", owner_actor_id: f.owner.actor_id, project_id: f.owner.project_id, instructions: "Read the notes.", saved_at: "2026-12-10T00:00:00Z", host_tools: null, execution: "read-only" };
  assert.deepEqual([await offered("read-only"), await offered("operate"), await offered("operate", reader)], [["suggest-action"], ["suggest-action"], []]);
});

test("P1-12 read-only looking() delegation wrapper permits native read-only helpers and rejects writable or unknown helpers", async () => {
  const parent = { id: "work-parent", space: PROJECT_A, title: "Parent", board: "board-1", session_id: "sess-parent" };
  const informed: string[] = [];
  const calledBack: string[] = [];
  const runRef = { session_id: "sess-parent", run_id: "run-1" };
  const helpers = [
    { subagent_id: "helper-ro", task: "Check facts", execution: "read-only" as const, state: "completed" as const, child_run: { session_id: "child-ro", run_id: "cr-1" } },
    { subagent_id: "helper-rw", task: "Edit files", execution: "operate" as const, state: "completed" as const, child_run: { session_id: "child-rw", run_id: "cr-2" } },
  ];
  const adapter = {
    readSession: async () => ({ runs: [runRef] }),
    subagents: { list: async () => helpers },
    // The conversation is a work whose helpers were sent off from the step it still stands on.
    collaboration: { boards: { read: async () => [{ node_id: "work", session_id: parent.session_id }], sentFrom: () => "work", standing: () => "work" } },
  };
  const scene = {
    plugin_id: "system.assistant",
    host: async () => ({ adapter: () => adapter }),
    slots: { detach() {} },
    limits: () => ({ materials: 3, followUps: 2 }),
    takers: { list: async () => [] },
    conversation: (id: string) => (id === parent.id ? parent : undefined),
    holdParent: async () => () => {},
    helpers: {
      inform: async (_from: unknown, id: string) => { informed.push(id); return { basis: ["ok"] }; },
    },
    callBack: async (_from: unknown, _run: unknown, id: string) => { calledBack.push(id); return { state: "applied" as const }; },
  };
  const dispatches = new Dispatches(scene as never);
  const looking = dispatches.tools(parent as never, { looks: true })!;

  // Read-only native helper passes `looking()` guard for permit, inform, and follow_up.
  assert.equal(await looking.permit!({ work_id: "helper-ro", text: "more" }), undefined);
  assert.deepEqual(await looking.inform!("helper-ro", "req-1", []), { basis: ["ok"] });
  assert.equal((await looking.follow_up("helper-ro", "check again")).work_id, "helper-ro");
  assert.deepEqual(informed, ["helper-ro"]);
  assert.deepEqual(calledBack, ["helper-ro"]);

  // Writable native helper and unknown IDs are rejected by assertLooks without calling scene helpers/callBack.
  for (const blocked of ["helper-rw", "helper-missing"]) {
    await assert.rejects(() => looking.permit!({ work_id: blocked, text: "more" }), refused("agent.handout_scope"));
    await assert.rejects(() => looking.inform!(blocked, "req-2", []), refused("agent.handout_scope"));
    await assert.rejects(() => looking.follow_up(blocked, "edit again"), refused("agent.handout_scope"));
    await assert.rejects(() => looking.stop(blocked), refused("agent.handout_scope"));
  }
  assert.deepEqual(informed, ["helper-ro"]);
  assert.deepEqual(calledBack, ["helper-ro"]);
});
