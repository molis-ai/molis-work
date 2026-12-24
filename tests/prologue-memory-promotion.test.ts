import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { type PrologueMemoryOptions } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentMemoryCaller, AgentMemoryMeta, AgentMemoryPromotion, AgentMemoryPromotionRequest, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const caller: AgentMemoryCaller = { actor_id: "person-a", project_id: "project-a", consumer: "assistant", current_scene: "assistant", purpose: "management", facts: { plugins: ["assistant"] } };
const meta: AgentMemoryMeta = { kind: "preference", source: "extraction", basis: "explicit", classification: { scenes: ["assistant"], lifecycle: "lasting" },
  namespace: "assistant", applies_when: { spaces: ["project-a"], plugins: ["assistant"], task: "Writing" }, evidence: [{ kind: "quote", text: "Use short paragraphs", at_ms: 1000 }] };
const source: AgentMemorySourceSnapshot = { event_id: "session:input", version: "1", speaker: { kind: "person", id: caller.actor_id }, derivation: "original", occurred_at_ms: 1000, text: "Use short paragraphs" };
async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "molis-promotion-bridge-"));
  let allowed = true, currentSource = true, network = 0;
  const seen = { decide: [] as AgentMemoryPromotionRequest[], callers: [] as AgentMemoryCaller[] };
  const behavior = { decide: async (_request: AgentMemoryPromotionRequest): Promise<"promote" | "hold"> => "promote" };
  const promotion: AgentMemoryPromotion = { policy: "molis.learning", version: 3,
    async decide(who, request) { seen.callers.push(who); seen.decide.push(request); return behavior.decide(request); } };
  const memory: PrologueMemoryOptions = {
    policy: { preset: "assisted", taxonomy: { scenes: { values: [{ id: "assistant", label: "Assistant" }] },
      kinds: { values: [{ id: "preference", label: "Preference" }] }, lifecycles: { values: [{ id: "lasting", label: "Lasting", retention: "persistent" }] } },
      matrix: { default: { formation: [] } } }, promotion,
    sources: {
      async resolve(who, request) { assert.equal(who.actor_id, caller.actor_id); assert.equal(request.app_id, "io.molis.work");
        assert.deepEqual(request.target, { scope: "project", owner: "project-a", namespace: "assistant" });
        return request.refs.every(ref => ref.event_id === source.event_id && ref.version === source.version) ? [structuredClone(source)] : []; },
      async check(who, request) { assert.equal(who.actor_id, caller.actor_id); return currentSource && request.identities.every(identity => identity.event_id === source.event_id && identity.version === source.version); },
    },
    // One question per operation; the answer is rechecked right before the operation commits and returns.
    authorize: async (who, request) => ({ allowed: allowed && who.actor_id === caller.actor_id && who.project_id === caller.project_id
      && request.scopes.every(place => place.scope === "project" && place.owner === "project-a"), current: () => allowed }),
    callerForSession: async () => undefined,
  };
  t.mock.method(globalThis, "fetch", async () => { network++; throw new Error("No model belongs to the promotion bridge"); });
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: root, memory,
    modelConfiguration: async () => { throw new Error("No model needed"); } });
  let adapter = await open();
  t.after(async () => { await adapter.close(); rmSync(root, { recursive: true, force: true }); assert.equal(network, 0); });
  const bound = () => adapter.memory!.withCaller(caller);
  const propose = (id: string) => bound().candidates.propose({ scope: "project", owner: "project-a", text: "Prefer short paragraphs", origin: "learning", meta,
    sources: [{ event_id: source.event_id, version: source.version }], expected_version: 0, operation_id: `propose:${id}` });
  const promote = (candidate: { candidate_id: string; version: number }, id = "promote", signal?: AbortSignal) => bound().candidates.promote({
    scope: "project", owner: "project-a", candidate_id: candidate.candidate_id, expected_version: candidate.version, operation_id: id,
    policy: promotion.policy, version: promotion.version, signal, meta });
  const published = () => adapter.memory!.withCaller({ ...caller, person: true }).list("project", "project-a");
  return { bound, published, propose, promote, seen, behavior, memory, get adapter() { return adapter; }, revoke: () => { allowed = false; }, restore: () => { allowed = true; },
    withdraw: () => { currentSource = false; }, reopen: async () => { await adapter.close(); adapter = await open(); } };
}

test("promotion bridges canonical sources, original identity and complete metadata into the App's decision", async t => {
  const f = await fixture(t), candidate = await f.propose("create"), entry = await f.promote(candidate);
  // One table: the promoted suggestion is the same record, one version on.
  assert.equal(entry.memory_id, candidate.candidate_id); assert.equal(entry.version, candidate.version + 1); assert.equal(entry.meta.approved_by?.by, "policy");
  assert.deepEqual(f.seen.decide[0]?.sources, [source]); assert.deepEqual(f.seen.decide[0]?.proposed, candidate);
  assert.deepEqual(f.seen.decide[0]?.desired, { kind: "create", change: { text: candidate.text, origin: candidate.origin, meta: { ...meta, approved_by: { by: "policy", policy: "molis.learning", version: 3 } } } });
  assert.deepEqual(f.seen.callers, [caller]);
  // The entry sits in the "assistant" namespace, which this caller (no plugin of its own) does not read; the person reads every namespace.
  await f.reopen(); assert.equal((await f.published())[0]?.memory_id, entry.memory_id);
});

test("replacement is decided on the actual target and returns the SDK current version without changing identity", async t => {
  const f = await fixture(t), target = await f.bound().write({ scope: "project", owner: "project-a", text: "Use long paragraphs", origin: "manual", meta, operation_id: "original" });
  const candidate = await f.propose("replace"), change = { text: candidate.text, origin: "revised", meta };
  const entry = await f.bound().candidates.settleInto({ scope: "project", owner: "project-a", candidate_id: candidate.candidate_id,
    candidate_expected_version: candidate.version, operation_id: "replace", by: { by: "policy", policy: "molis.learning", version: 3 },
    target: { memory_id: target.memory_id, expected_version: target.version, change } });
  assert.deepEqual(f.seen.decide[0]?.desired, { kind: "replace", target: { memory_id: target.memory_id, expected_version: target.version }, change: { ...change, meta: { ...meta, approved_by: { by: "policy", policy: "molis.learning", version: 3 } } } });
  assert.equal(entry.memory_id, target.memory_id); assert.equal(entry.version, 2);
});

test("a hold or a failing decision never creates formal memory", async t => {
  const f = await fixture(t), candidate = await f.propose("hold"); f.behavior.decide = async () => "hold";
  await assert.rejects(f.promote(candidate), { code: "MEMORY_PROMOTION_HELD" });
  assert.deepEqual(await f.published(), []);
  f.behavior.decide = async () => { throw new Error("private policy body"); };
  await assert.rejects(f.promote(candidate), error => {
    assert.doesNotMatch(String(error), /private policy body/);
    return error instanceof Error && /MEMORY_|promotion|policy|failed|denied/i.test(String((error as { code?: string }).code ?? error.message));
  });
  await f.reopen(); assert.deepEqual(await f.published(), []);
});

test("a revoke or cancel while the App decides stops the commit, and callback mutation cannot change the bound caller", async t => {
  const f = await fixture(t), candidate = await f.propose("revoke"), abort = new AbortController();
  f.behavior.decide = async () => { f.seen.callers.at(-1)!.facts!.plugins![0] = "foreign"; f.revoke(); return "promote"; };
  await assert.rejects(f.promote(candidate, "revoke", abort.signal), { code: "MEMORY_SCOPE_DENIED" });
  f.restore(); assert.deepEqual(await f.published(), []);
  const next = await f.propose("cancel"); f.behavior.decide = async () => { abort.abort(); return "promote"; };
  await assert.rejects(f.promote(next, "cancel", abort.signal), { code: "CANCELLED" });
  assert.deepEqual(await f.published(), []);
  assert.equal(f.seen.callers[0]?.facts?.plugins?.[0], "foreign");
  assert.deepEqual(caller.facts?.plugins, ["assistant"]);
});

test("unbound and foreign callers cannot invoke the App promotion callbacks", async t => {
  const f = await fixture(t), candidate = await f.propose("bound");
  const input = { scope: "project" as const, owner: "project-a", candidate_id: candidate.candidate_id, expected_version: candidate.version,
    operation_id: "bad-caller", policy: "molis.learning", version: 3, meta };
  await assert.rejects(f.adapter.memory!.candidates.promote(input), { code: "agent.capability_unavailable" });
  await assert.rejects(f.adapter.memory!.withCaller({ ...caller, actor_id: "outsider" }).candidates.promote(input), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal(f.seen.decide.length, 0); assert.deepEqual(await f.published(), []);
});


test("the Runtime keeps the installed policy methods instead of observing later replacement", async t => {
  const f = await fixture(t), candidate = await f.propose("frozen");
  f.memory.promotion!.decide = async () => "hold" as const;
  const entry = await f.promote(candidate);
  assert.equal(entry.version, candidate.version + 1); assert.equal(f.seen.decide.length, 1);
});

test("revoking the original invocation after candidate reservation prevents the formal commit", async t => {
  const f = await fixture(t), candidate = await f.propose("invocation-revoked");
  let current = true, reserved = false;
  const check = f.memory.sources!.check;
  t.mock.method(f.memory.sources!, "check", async (...args: Parameters<typeof check>) => {
    const [who, request] = args;
    const result = await check(who, request);
    if (reserved) current = false;
    return result;
  });
  const controlled = f.bound().withExecution!({ beforeEffect: async () => { reserved = true; }, assert_current: () => {
    if (!current) throw Object.assign(new Error("Invocation revoked"), { code: "actions.forbidden" });
  } });
  await assert.rejects(controlled.candidates.promote({ scope: "project", owner: "project-a", candidate_id: candidate.candidate_id,
    expected_version: candidate.version, operation_id: "revoked-invocation", policy: "molis.learning", version: 3, meta }), { code: "MEMORY_SCOPE_DENIED" });
  assert.deepEqual(await f.published(), [], "current invocation authority guards the SDK commit");
});
