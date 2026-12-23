import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryCaller } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryClassRestriction, MemoryPrefs } from "@molis-ai/molis-work-contracts/services/memory";
import { defaultPrefs } from "@molis-ai/molis-work-service-memory";
import { memoryRuntimePolicy } from "@molis-ai/molis-work-app-local-host";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// The App is asked once per memory operation, with the scopes it touches and the entries it names, never their classes.
// Read switches come back as restrictions the SDK applies to each entry; a class's forming switch is checked by the memory
// service before it writes (memory-class-formation.test.ts, MEM-34), and a Run's own proposal is admitted here only where
// no forming row for its consumer and scene is closed.
type Policy = ReturnType<typeof memoryRuntimePolicy>;
type Request = Parameters<Policy["authorize"]>[1];
type Restriction = NonNullable<Awaited<ReturnType<Policy["authorize"]>>["restrictions"]>[number];
const caller: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant", purpose: "task" };
const person: AgentMemoryCaller = { ...caller, person: true, purpose: "management" };
const scopes = [{ scope: "project" as const, owner: "project-a" }];
const row = (read: MemoryClassRestriction["read"], form: MemoryClassRestriction["form"], kind?: MemoryClassRestriction["selector"]["kind"]): MemoryClassRestriction => ({
  selector: { consumer: "assistant", current_scene: "assistant", ...(kind ? { kind } : {}) }, read, form,
});
function request(operation: Request["operation"], options: { origin?: Request["origin"]; id?: string | null } = {}): Request {
  const id = options.id === undefined ? "one" : options.id;
  return { appId: "io.molis.work", action: operation === "read" || operation === "manage-read" ? "read" : operation === "accept" || operation === "promote" ? "approve" : "write",
    operation, origin: options.origin ?? "app", context: { consumer: "assistant", currentScene: "assistant", purpose: "task" }, scopes,
    ...(id ? { refs: [{ kind: "memory", id, revision: 1 }] } : {}) } as Request;
}
async function fixture(t: TestContext) {
  const home = await memoryServiceHome(t, { projects: ["project-a"] }), service = await home.open();
  let prefs = defaultPrefs("project");
  const policy = memoryRuntimePolicy(() => ({ alive: () => true,
    forgettingPhase: () => service.forgettingPhase(), prefsFor: () => prefs, owners: () => [], candidateOwners: () => [],
    projectExists: async id => id === "project-a", deletingProject: () => undefined }));
  const decide = (who: AgentMemoryCaller, one: Request) => policy.authorize(who, one);
  return { policy, decide, allowed: async (who: AgentMemoryCaller, one: Request) => (await decide(who, one)).allowed,
    prefs: () => prefs, set: (next: Partial<MemoryPrefs>) => { prefs = { ...prefs, ...next }; } };
}
const within = (restrictions: readonly Restriction[] | undefined) => (restrictions ?? []).map(one => ({ ...one, scopes: (one as { scopes?: unknown }).scopes }));

// MEM-CLASS-01 / MEM-24: read and form switches act independently; the person's management stays.
test("canonical read and form restrictions preserve personal management and original grants", async t => {
  const f = await fixture(t);
  assert.equal("version" in f.policy.policy, false);
  assert.equal("version" in f.policy.policy.taxonomy, false);
  f.set({ class_restrictions: [row("off", "inherit")] });
  assert.equal(await f.allowed(caller, request("read")), false, "a row closing every class closes the space to that consumer");
  assert.equal(await f.allowed(caller, request("propose", { origin: "model" })), true, "reading off does not stop forming");
  assert.equal(await f.allowed(person, request("manage-read")), true);
  assert.equal(await f.allowed(person, request("delete")), true);
  f.set({ class_restrictions: [row("inherit", "off")] });
  assert.equal(await f.allowed(caller, request("read")), true);
  assert.equal(await f.allowed(caller, request("propose", { origin: "model" })), false, "a Run's own proposal is refused where forming is closed");
  assert.equal(await f.allowed(person, request("save")), true);
  assert.equal(await f.allowed(person, request("accept")), true);
  f.set({ enabled: false });
  assert.equal(await f.allowed(person, request("save")), false);
  assert.equal(await f.allowed(person, request("promote")), false);
  assert.equal(await f.allowed(person, request("manage-read")), true);
});

// MEM-CLASS-01: a row naming one class narrows reads of that class only, for the SDK to apply to each entry.
test("a class row comes back as a restriction on that class within its space", async t => {
  const f = await fixture(t);
  f.set({ class_restrictions: [row("off", "inherit", "fact")] });
  const decision = await f.decide(caller, request("read", { id: null }));
  assert.equal(decision.allowed, true);
  assert.deepEqual(within(decision.restrictions), [{ kinds: ["fact"], read: "none", scopes }]);
  f.set({ class_restrictions: [row("explicit-only", "inherit", "fact")] });
  assert.deepEqual(within((await f.decide(caller, request("read", { id: null }))).restrictions), [{ kinds: ["fact"], read: "none", scopes }],
    "a Run's task reads cannot name: explicit-only is closed to them");
  // Expected change with the SDK swap: the SDK's `explicit` now admits only entries the operation names, so a Run's own
  // explicit call that names nothing (its list or recall, how it finds what to name) gets no narrowing; a named one keeps it.
  assert.deepEqual(within((await f.decide({ ...caller, run_explicit: true }, request("read", { id: null }))).restrictions), [],
    "a Run's own explicit list or recall sees it");
  assert.deepEqual(within((await f.decide({ ...caller, run_explicit: true }, request("read"))).restrictions), [{ kinds: ["fact"], read: "explicit", scopes }],
    "a Run's own explicit memory call reads it by name");
});

// MEM-CLASS-02 / MEM-27: current restrictions and original Run restrictions are an intersection.
test("current closure acts immediately and reopening does not relax the frozen Run", async t => {
  const f = await fixture(t), propose = request("propose", { origin: "model" });
  const frozen = { ...caller, session_id: "session-a", class_restrictions: { policy_version: 1 as const, taxonomy_version: 1 as const,
    personal: [], project: [row("off", "off")] } };
  assert.equal(await f.allowed(frozen, request("read")), false);
  assert.equal(await f.allowed(frozen, propose), false);
  const openRun = { ...frozen, class_restrictions: { ...frozen.class_restrictions, project: [] } };
  assert.equal(await f.allowed(openRun, request("read")), true);
  const decision = await f.decide(openRun, request("read"));
  f.set({ class_restrictions: [row("off", "off")] });
  assert.equal(decision.current!(), false, "closing acts on an operation already answered, before it returns or commits");
  assert.equal(await f.allowed(openRun, request("read")), false);
  assert.equal(await f.allowed(openRun, propose), false);
  f.set({ class_restrictions: [] });
  assert.equal(await f.allowed(frozen, request("read")), false);
  assert.equal(await f.allowed(openRun, request("read")), true, "reopening may restore the original permission, never exceed it");
  assert.equal(await f.allowed(openRun, propose), true);
  assert.equal(await f.allowed({ ...caller, session_id: "old-run" }, request("read")), false, "a Run without its frozen recipe reads nothing");
});

// MEM-CLASS-01: pending formation context uses its own formation gate, not the formal read restriction.
test("candidate context can form without formal reads, and only the exact receipt is read", async t => {
  const f = await fixture(t), pending = request("manage-read");
  const learning = { ...caller, purpose: "management" as const, source_use: "learning" as const,
    candidate_access: { purpose: "formation-receipt" as const, scope: "project" as const, owner: "project-a", candidate_id: "one", version: 1 },
    session_id: "original-run", class_restrictions: { policy_version: 1 as const, taxonomy_version: 1 as const,
      personal: [], project: [row("off", "inherit")] } };
  const explicit = { ...learning, source_use: "explicit" as const };
  f.set({ class_restrictions: [row("off", "inherit")] });
  assert.equal(await f.allowed({ ...learning, candidate_access: undefined }, pending), false,
    "source use alone cannot grant candidate reads outside the confirmed formation receipt");
  assert.equal(await f.allowed(learning, pending), true);
  const decision = await f.decide(explicit, pending);
  assert.equal(decision.allowed, true); assert.equal(decision.current!(), true);
  assert.equal(await f.allowed(explicit, request("manage-read", { id: "formal" })), false, "the receipt reads its one suggestion, never another entry");
  assert.equal(await f.allowed(explicit, request("manage-read", { id: null })), false, "nor a listing");
  for (const operation of ["accept", "delete"] as const) assert.equal(await f.allowed(explicit, request(operation)), false);
  f.set({ learn_from_work: false });
  assert.equal(await f.allowed(learning, pending), false);
  assert.equal(await f.allowed(explicit, pending), true, "an explicit proposal does not require work learning");
  assert.equal(decision.current!(), true);
  const missingSnapshot: AgentMemoryCaller = { ...explicit, class_restrictions: undefined };
  assert.equal(await f.allowed(missingSnapshot, pending), false, "a Run's caller without its frozen recipe reads nothing, its receipt included");
  for (const scope of [[{ scope: "project" as const, owner: "project-b" }], [{ scope: "user" as const, owner: LOCAL_PERSON_ACTOR_ID }]])
    assert.equal(await f.allowed(explicit, { ...pending, scopes: scope }), false);
  f.set({ consumers: { ...f.prefs().consumers, assistant: false } });
  assert.equal(await f.allowed(explicit, pending), false);
  assert.equal(decision.current!(), false);
  f.set({ consumers: { ...f.prefs().consumers, assistant: true }, learn_from_work: true, form: false });
  assert.equal(await f.allowed(learning, pending), false);
  assert.equal(await f.allowed(explicit, pending), false);
});

// MEM-CLASS-01: a fully closed recall is refused before the SDK scans; the person's explicit reads are not widened.
test("a recall checks the combined restrictions without widening explicit intent", async t => {
  const f = await fixture(t), recall = request("read", { id: null });
  f.set({ class_restrictions: [row("explicit-only", "inherit")] });
  assert.equal(await f.allowed(caller, recall), false);
  assert.equal(await f.allowed({ ...caller, run_explicit: true }, recall), true);
  assert.deepEqual(within((await f.decide(person, recall)).restrictions), [{ read: "explicit", scopes }]);
  f.set({ class_restrictions: [row("off", "inherit")] });
  assert.equal(await f.allowed(person, recall), false);
});

// MEM-CLASS-01: a plugin's own explicit save is not stopped by a closed forming row; a Run's proposal is.
test("plugin explicit saving keeps its grant while a Run's proposals stay restricted", async t => {
  const f = await fixture(t), plugin = { ...caller, consumer: "plugin", current_scene: "common", plugin_id: "writer" };
  f.set({ class_restrictions: [{ selector: { consumer: "plugin", current_scene: "common" }, read: "off", form: "off" }] });
  assert.equal(await f.allowed(plugin, request("save")), true);
  assert.equal(await f.allowed(plugin, request("propose", { origin: "model" })), false);
});
