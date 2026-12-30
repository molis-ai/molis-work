import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryCaller } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryPrefs } from "@molis-ai/molis-work-contracts/services/memory";
import { bindableSpaces, defaultPrefs, switchesOf } from "@molis-ai/molis-work-service-memory";
import { memoryRuntimePolicy } from "@molis-ai/molis-work-app-local-host/testing";
import { memoryServiceHome, STORE } from "./fixtures/memory-service-home.js";

// The App is asked once per memory operation: whether this caller may still read every space it was bound to, or write where it works.
// Which memory is used in which space is the store's own match on the memory's tags (security-invariants-memory-spaces.test.ts), never asked here.
type Policy = ReturnType<typeof memoryRuntimePolicy>;
type Request = Parameters<Policy["authorize"]>[1];
const PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const caller: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant", purpose: "task", spaces: ["*", "project-a"] };
const person: AgentMemoryCaller = { ...caller, person: true, purpose: "management", spaces: undefined };
function request(operation: Request["operation"], options: { origin?: Request["origin"]; id?: string | null } = {}): Request {
  const id = options.id === undefined ? "one" : options.id;
  return { appId: "io.molis.work", action: operation === "read" || operation === "manage-read" ? "read" : operation === "accept" || operation === "promote" ? "approve" : "write",
    operation, origin: options.origin ?? "app", context: { consumer: "assistant", currentScene: "assistant", purpose: "task" }, scopes: [STORE],
    ...(id ? { refs: [{ kind: "memory", id, revision: 1 }] } : {}) } as Request;
}
async function fixture(t: TestContext) {
  const home = await memoryServiceHome(t, { projects: ["project-a"] }), service = await home.open();
  const prefs = { personal: defaultPrefs(), project: defaultPrefs() }, off = new Set<string>(), known = new Map<string, { spaces: string[]; kind?: string }>();
  let linked = false;
  const access = { mayUse: (space: string) => !off.has(space), crosses: () => linked, projects: () => ["project-a"] };
  const prefsIn = (space: string) => prefs[switchesOf(space).scope];
  const policy = memoryRuntimePolicy(() => ({ skipped: () => [], alive: () => true, forgettingPhase: () => service.forgettingPhase(), prefsIn,
    cards: () => ({ access: () => "usual", inFull: false }), lastKnown: id => known.get(id) ?? { spaces: [] }, bindableSpaces: (who, automatic) => bindableSpaces(who, { prefsFor: (_actor, scope) => prefs[scope], access, gives: () => true }, automatic),
    projectExists: async id => id === "project-a", deletingProject: () => undefined }));
  return { policy, off, known, decide: (who: AgentMemoryCaller, one: Request) => policy.authorize(who, one),
    allowed: async (who: AgentMemoryCaller, one: Request) => (await policy.authorize(who, one)).allowed,
    link: (on: boolean) => { linked = on; }, set: (which: "personal" | "project", next: Partial<MemoryPrefs>) => { prefs[which] = { ...prefs[which], ...next }; } };
}

// MR-20, C-09: every space a round was bound to is asked again at every operation, and one closed ends it before it returns or commits.
test("a round reads while every space it was bound to is still allowed; closing one ends its reads and reopening does not widen it", async t => {
  const f = await fixture(t), read = request("read", { id: null });
  const decision = await f.decide(caller, read);
  assert.deepEqual([decision.allowed, decision.current!()], [true, true]);
  f.off.add("project-a");
  assert.equal(decision.current!(), false, "closing acts on an operation already answered");
  assert.equal(await f.allowed(caller, read), false);
  assert.equal(await f.allowed({ ...caller, spaces: ["*"] }, read), true, "a round not bound to it goes on");
  f.off.clear(); assert.equal(await f.allowed(caller, read), true);
  // The personal space and a project not linked with it: named by a caller, still not allowed.
  assert.equal(await f.allowed({ ...caller, spaces: ["*", "personal"] }, read), false);
  f.link(true); assert.equal(await f.allowed({ ...caller, spaces: ["*", "personal"] }, read), true);
  f.link(false); assert.equal(await f.allowed({ ...caller, spaces: ["*", "personal"] }, read), false);
  for (const spaces of [undefined, [], ["project-b"]]) assert.equal(await f.allowed({ ...caller, spaces, session_id: "round" }, read), false, "nothing bound, nothing read");
  for (const which of ["project", "personal"] as const) { f.set(which, { enabled: false }); assert.equal(await f.allowed(caller, read), false); f.set(which, { enabled: true }); }
});

test("a person's memories are kept in one place, and an operation on any other is refused, the person's own included", async t => {
  const f = await fixture(t);
  for (const scopes of [[], [{ scope: "user", owner: LOCAL_PERSON_ACTOR_ID }], [{ scope: "project", owner: "project-a" }], [STORE, { scope: "project", owner: "project-a" }]])
    for (const who of [caller, person]) for (const operation of ["read", "manage-read", "save", "delete"] as const)
      assert.equal(await f.allowed(who, { ...request(operation), scopes } as Request), false);
});

// Only spaces narrow a task read, so a management read, which nothing narrows, is not an AI's to make.
test("an AI's management read is refused unless the memory service marked it as its own", async t => {
  const f = await fixture(t), listing = request("manage-read", { id: null }), managing = { ...caller, purpose: "management" as const };
  assert.equal(await f.allowed(managing, listing), false);
  assert.equal(await f.allowed({ ...managing, screened: true }, listing), true);
  f.off.add("project-a");
  assert.equal(await f.allowed({ ...managing, screened: true }, listing), false, "it still asks whether the caller's spaces are allowed");
  assert.equal(await f.allowed(person, listing), true, "what an AI may use says nothing about what the person sees");
});

test("reading and forming are switched apart, and the person's own management stays", async t => {
  const f = await fixture(t), propose = request("propose", { origin: "model" });
  f.set("project", { form: false });
  assert.equal(await f.allowed(caller, request("read")), true);
  assert.equal(await f.allowed(caller, propose), false, "a round's own proposal is refused where forming is closed");
  assert.equal(await f.allowed({ ...caller, change: "disable" }, request("save")), true, "switching a memory off only narrows its use");
  for (const operation of ["save", "accept", "manage-read", "delete"] as const) assert.equal(await f.allowed(person, request(operation)), true);
  f.set("project", { form: true, task_recall: false });
  assert.equal(await f.allowed(caller, propose), true);
  assert.equal(await f.allowed(caller, request("read")), true, "kept from coming up by itself, it is still read when named");
  f.off.add("project-a");
  assert.equal(await f.allowed({ ...caller, spaces: undefined }, propose), false, "a reader switched off here keeps nothing here either");
});

// MEM-CLASS-01: pending formation context is the receipt of the one suggestion formed, never another entry or a listing.
test("only the exact receipt of a suggestion is read back by who formed it", async t => {
  const f = await fixture(t), pending = request("manage-read");
  const learning = { ...caller, purpose: "management" as const, source_use: "learning" as const, session_id: "original-run",
    candidate_access: { purpose: "formation-receipt" as const, candidate_id: "one", version: 1 } };
  const explicit = { ...learning, source_use: "explicit" as const };
  assert.equal(await f.allowed({ ...learning, candidate_access: undefined }, pending), false, "source use alone grants no reading");
  assert.equal(await f.allowed(learning, pending), true);
  const decision = await f.decide(explicit, pending);
  assert.deepEqual([decision.allowed, decision.current!()], [true, true]);
  assert.equal(await f.allowed(explicit, request("manage-read", { id: "formal" })), false);
  assert.equal(await f.allowed(explicit, request("manage-read", { id: null })), false, "nor a listing");
  for (const operation of ["accept", "delete"] as const) assert.equal(await f.allowed(explicit, request(operation)), false);
  f.set("project", { learn_from_work: false });
  assert.equal(await f.allowed(learning, pending), false);
  assert.equal(await f.allowed(explicit, pending), true, "an explicit proposal does not require work learning");
  assert.equal(await f.allowed({ ...explicit, spaces: undefined }, pending), false, "a round without its spaces reads nothing, its receipt included");
  f.off.add("project-a");
  assert.equal(await f.allowed(explicit, pending), false); assert.equal(decision.current!(), false);
  f.off.clear(); f.set("project", { learn_from_work: true, form: false });
  assert.deepEqual([await f.allowed(learning, pending), await f.allowed(explicit, pending)], [false, false]);
});

test("a plugin's AI is closed in the store itself to experiences of anywhere but this project, and stores only what it could read back", async t => {
  const f = await fixture(t), agent: AgentMemoryCaller = { ...caller, consumer: "agent", current_scene: "common", plugin_id: PLUGIN };
  assert.deepEqual((await f.decide(agent, request("read", { id: null }))).restrictions, [{ kinds: ["habit", "project-decision"], read: "none" }]);
  assert.equal((await f.decide(caller, request("read", { id: null }))).restrictions, undefined);
  // Named, a memory is judged by where it is used: the person's own background and experiences stay closed though this project's are open.
  const closed = async (...ids: string[]) => { const one = request("read", { id: null }), said = await f.decide(agent, { ...one, refs: ids.map(id => ({ kind: "memory", id, revision: 1 })) } as Request);
    // Closed whole, one a running round carries is taken out of it; every other read that names it is refused (`memory-running-round.test.ts`).
    return said.allowed && !said.restrictions?.some(one => one.read === "none" && !one.kinds) ? said.restrictions?.[0]?.kinds : "refused"; };
  f.known.set("here", { spaces: ["project-a"], kind: "fact" }); f.known.set("own", { spaces: ["*"], kind: "fact" });
  f.known.set("rule", { spaces: ["*"], kind: "convention" }); f.known.set("lesson", { spaces: ["project-a"], kind: "experience" });
  f.known.set("own lesson", { spaces: ["*"], kind: "experience" }); f.known.set("lesson elsewhere", { spaces: ["project-b"], kind: "experience" });
  assert.deepEqual([await closed("here"), await closed("rule"), await closed("unknown")], [["preference", "convention", "experience", "habit", "project-decision"],
    ["preference", "fact", "experience", "habit", "project-decision"], ["fact", "experience", "habit", "project-decision"]]);
  assert.deepEqual(await closed("lesson"), ["preference", "convention", "fact", "habit", "project-decision"]);
  assert.deepEqual([await closed("own"), await closed("own lesson"), await closed("lesson elsewhere"), await closed("rule", "own")], ["refused", "refused", "refused", "refused"]);
  // Several asked for at once: one used everywhere does not close this project's facts beside it.
  assert.deepEqual(await closed("rule", "here"), ["preference", "experience", "habit", "project-decision"]);
  const store = async (who: AgentMemoryCaller, meta: { kind: string; namespace?: string; spaces: string[] }) =>
    (await f.policy.authorize(who, request("save"), undefined, { meta: { kind: meta.kind, ...(meta.namespace ? { namespace: meta.namespace } : {}), applies_when: { spaces: meta.spaces } } } as never)).allowed;
  const plugin: AgentMemoryCaller = { ...agent, consumer: "plugin" };
  assert.equal(await store(plugin, { kind: "preference", namespace: PLUGIN, spaces: ["project-a"] }), true);
  assert.equal(await store(plugin, { kind: "preference", spaces: ["project-a"] }), false, "outside its own namespace");
  assert.equal(await store(plugin, { kind: "experience", namespace: PLUGIN, spaces: ["project-a"] }), true);
  assert.equal(await store(plugin, { kind: "experience", namespace: PLUGIN, spaces: ["*"] }), false, "an experience that is not this project's");
  assert.equal(await store(plugin, { kind: "fact", namespace: PLUGIN, spaces: ["*"] }), false, "a fact that is not this project's");
});
