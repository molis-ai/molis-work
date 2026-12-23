import assert from "node:assert/strict";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionClient, retainActionAuthority, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProviderRegistration, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";

const caller: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["fixture:write", "fixture:consume", "fixture:configure"] };
const empty = { type: "object" };
const effect: ActionDefinition = { capability_id: "fixture.tail.effect", operation: "command", action: {
  title: "Commit", description: "A real dispatcher effect", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["fixture:write"],
  subject_kinds: [], input_schema: empty, output_schema: { type: "integer" },
} };

test("W3-09-AUTH-02 async validators remain valid but the final synchronous authority check rejects a Promise", async () => {
  let writes = 0, final = false, authority = 0, permissions = 0;
  const service = new ActionService(undefined, { beforeEffect: async () => { await Promise.resolve(); final = true; } });
  const dispose = service.registerProvider({ provider: { provider_id: "effects", title: "Effects", kind: "system" }, definitions: [effect],
    handlers: [{ ...effect, handle: async context => { await context.beforeEffect(); return ++writes; } }] });
  const asyncCaller: ActionCallContext = { ...caller,
    validate_authority: async () => { await Promise.resolve(); authority++; },
    validate_permissions: async () => { await Promise.resolve(); permissions++; },
    assert_authority_current: () => undefined,
  };
  try {
    assert.equal(await service.invoke(asyncCaller, effect, {}), 1);
    assert.equal(authority, 2); assert.equal(permissions, 1);
    final = false;
    // A Promise-returning function is assignable to a TS void callback; the runtime must still reject it.
    await assert.rejects(service.invoke({ ...asyncCaller, assert_authority_current: () => final ? Promise.reject(new Error("Queued asynchronous tail")) : undefined }, effect, {}),
      { code: "actions.async_required" });
    final = false;
    await assert.rejects(bindActionClient(service, () => asyncCaller).invoke(effect, {}, {
      beforeEffect: async () => {}, assert_authority_current: async () => {},
    }), { code: "actions.async_required" }, "a control callback cannot hide an asynchronous final check");
    const retained = retainActionAuthority({ ...asyncCaller, assert_authority_current: async () => {} }, { ...effect, provider_id: "effects" });
    assert.throws(() => retained.assert_authority_current?.(), { code: "actions.async_required" });
    assert.equal(writes, 1);
  } finally { dispose(); }
});

for (const throughControl of [false, true]) test(`W3-09-AUTH-03 ${throughControl ? "bind/control" : "retained authority"} keeps the original parent's registration after the child's final await`, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const child = { ...effect, capability_id: "fixture.tail.child" };
  let held = true, writes = 0;
  const service = new ActionService(undefined, { beforeEffect: async (_caller, target) => {
    if (held && target.capability_id === child.capability_id) { entered.resolve(); await release.promise; }
  } });
  const removeChild = service.registerProvider({ provider: { provider_id: "child", title: "Child", kind: "system" }, definitions: [child],
    handlers: [{ ...child, handle: async context => { await context.beforeEffect(); return ++writes; } }] });
  const registration: ActionProviderRegistration = { provider: { provider_id: "origin", title: "Origin", kind: "system" }, definitions: [effect], handlers: [{ ...effect,
    handle: (context: ActionExecutionContext) => throughControl
      ? bindActionClient(service, () => caller).invoke(child, {}, context)
      : service.invoke(retainActionAuthority(context, { ...effect, provider_id: "origin" }, context.beforeEffect), child, {}),
  }] };
  let removeOrigin = service.registerProvider(registration);
  try {
    const pending = service.invoke(caller, effect, {}), rejected = assert.rejects(pending, { code: "actions.provider_changed" });
    await Promise.race([entered.promise, pending.then(() => { throw new Error("Child settled before its final policy wait"); })]);
    removeOrigin(); removeOrigin = service.registerProvider(registration);
    held = false; release.resolve(); await rejected;
    assert.equal(writes, 0);
    assert.equal(await service.invoke(caller, effect, {}), 1);
  } finally { held = false; release.resolve(); removeOrigin(); removeChild(); }
});

test("W3-09-AUTH-03 a bound child uses its own caller's exact grant while control retains only the real parent's authority", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let held = false, parentGranted = true, writes = 0;
  const parent = { ...effect, capability_id: "fixture.tail.parent", action: { ...effect.action, permissions: ["fixture:parent"] } };
  const child = { ...effect, capability_id: "fixture.tail.bound-child", action: { ...effect.action, permissions: ["fixture:child"] } };
  const service = new ActionService(undefined, { beforeEffect: async (_caller, target) => {
    if (held && target.capability_id === child.capability_id) { entered.resolve(); await release.promise; }
  } });
  const principal = (actor: string, action: ActionDefinition, provider: string, active: () => boolean): ActionCallContext => {
    const reference = { capability_id: action.capability_id, provider_id: provider };
    const check = (target?: ActionReference, permissions: readonly string[] = []) => {
      if (!active()) throw new ActionError("fixture.parent_revoked", "The original parent's grant was revoked", { text_key: "" });
      if (target && (target.capability_id !== reference.capability_id || target.provider_id !== reference.provider_id)) {
        throw new ActionError("actions.forbidden", "This caller has no grant for another caller's target", { text_key: "" });
      }
      if (!permissions.every(permission => action.action.permissions.includes(permission))) throw new ActionError("actions.forbidden", "This caller has no other permissions", { text_key: "" });
    };
    return { ...caller, actor_id: actor, permissions: action.action.permissions, allowed_actions: [reference],
      validate_authority: async target => { await Promise.resolve(); check(target); },
      validate_permissions: async permissions => { await Promise.resolve(); check(undefined, permissions); }, assert_authority_current: check,
    };
  };
  const parentCaller = principal("parent", parent, "parent", () => parentGranted);
  const childCaller = principal("child", child, "child", () => true);
  const removeChild = service.registerProvider({ provider: { provider_id: "child", title: "Child", kind: "system" }, definitions: [child],
    handlers: [{ ...child, handle: async context => { await context.beforeEffect(); return ++writes; } }] });
  const removeParent = service.registerProvider({ provider: { provider_id: "parent", title: "Parent", kind: "system" }, definitions: [parent],
    handlers: [{ ...parent, handle: context => bindActionClient(service, () => childCaller).invoke(child, {}, context) }] });
  try {
    assert.equal(await service.invoke(parentCaller, parent, {}), 1, "neither caller needs the other caller's exact grant or permissions");
    held = true;
    const pending = service.invoke(parentCaller, parent, {}), rejected = assert.rejects(pending, { code: "fixture.parent_revoked" });
    await Promise.race([entered.promise, pending.then(() => { throw new Error("Bound child settled before its final wait"); })]);
    parentGranted = false; held = false; release.resolve(); await rejected;
    assert.equal(writes, 1, "the authorized child cannot borrow its own grant to keep the revoked parent alive");
    parentGranted = true;
    assert.equal(await service.invoke(parentCaller, parent, {}), 2);
  } finally { held = false; release.resolve(); removeParent(); removeChild(); }
});

test("MEM-V0-C2 bound nested calls intersect both live source checks and reject asynchronous final checks", async () => {
  const service = new ActionService(); let writes = 0, original = true, nested = true;
  const refs = [{ event_id: "original", version: "1", session_id: "session" }];
  const current = (allowed: boolean) => { if (!allowed) throw new ActionError("actions.forbidden", "source archived", { text_key: "" }); };
  const dispose = service.registerProvider({ provider: { provider_id: "effects", title: "Effects", kind: "system" }, definitions: [effect],
    handlers: [{ ...effect, handle: async context => { await context.beforeEffect(); context.assert_memory_sources_current?.(refs); return ++writes; } }] });
  const client = bindActionClient(service, () => ({ ...caller, assert_memory_sources_current: sources => { assert.deepEqual(sources, refs); current(original); } }));
  const control = { beforeEffect: async () => {}, assert_memory_sources_current: () => current(nested) };
  try {
    assert.equal(await client.invoke(effect, {}, control), 1);
    original = false;
    await assert.rejects(client.invoke(effect, {}, control), { code: "actions.forbidden" });
    original = true; nested = false;
    await assert.rejects(client.invoke(effect, {}, control), { code: "actions.forbidden" });
    nested = true;
    await assert.rejects(client.invoke(effect, {}, { ...control, assert_memory_sources_current: async () => {} }), { code: "actions.async_required" });
    assert.equal(writes, 1, "neither child control nor Promise-returning checker can bypass the original source fence");
  } finally { dispose(); }
});

const reviewDefinition: ActionDefinition = {
  capability_id: "fixture.review.write",
  operation: "command",
  action: {
    title: "Write",
    description: "Write the selected text",
    kind: "operation", effect: "local_write",
    scope: "project",
    audiences: ["agent"],
    permissions: ["fixture:write"],
    subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
};
const reviewCaller: ActionCallContext = { actor_id: "agent", project_id: "p", audience: "agent", principal: { kind: "assistant" }, permissions: ["fixture:write"] };
const reviewGate = () => {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
};

test("APR-07/08: a review pins the original registration, provider and scope without invoking or rediscovering", async () => {
  const service = new ActionService();
  let writes = 0;
  const register = () => service.registerProvider({
    provider: { provider_id: "original", project_id: "p", kind: "plugin", title: "Original" },
    definitions: [reviewDefinition],
    handlers: [{ ...reviewDefinition, handle: () => { writes++; return null; } }],
  });
  const remove = register();
  const offered = service.discover(reviewCaller)[0]!;
  const control = service.prepareReview(reviewCaller, offered, { text: "fixed" });
  const unrelated = service.registerProvider({
    provider: { provider_id: "unrelated", project_id: "p", kind: "plugin", title: "Other" },
    definitions: [{ ...reviewDefinition, capability_id: "fixture.other.write" }],
    handlers: [{ ...reviewDefinition, capability_id: "fixture.other.write", handle: () => null }],
  });
  control.assertCurrent();
  unrelated();
  control.assertCurrent();
  assert.throws(() => service.prepareReview(reviewCaller, { ...offered, provider: { ...offered.provider, provider_id: "forged" } }, { text: "fixed" }), { code: "actions.forbidden" });
  assert.throws(() => service.prepareReview({ ...reviewCaller, project_id: "other" }, offered, { text: "fixed" }), { code: "actions.forbidden" });
  assert.throws(() => service.prepareReview(reviewCaller, offered, { text: 12 }), { code: "actions.input_invalid" });
  remove();
  const removeReplacement = register();
  assert.throws(control.assertCurrent, { code: "actions.provider_changed" });
  await assert.rejects(control.beforeEffect(), { code: "actions.provider_changed" });
  assert.equal(writes, 0);
  removeReplacement();
});

test("APR-08: the same registration guard rejects revocation during asynchronous Host policy checking", async () => {
  const entered = reviewGate();
  const resume = reviewGate();
  let granted = true;
  let writes = 0;
  const service = new ActionService(undefined, { beforeEffect: async () => { entered.release(); await resume.promise; } });
  const remove = service.registerProvider({
    provider: { provider_id: "owner", project_id: "p", kind: "plugin", title: "Owner" },
    definitions: [reviewDefinition],
    handlers: [{ ...reviewDefinition, handle: () => { writes++; return null; } }],
  });
  const context = { ...reviewCaller, assert_authority_current: () => assert.ok(granted, "original grant revoked") };
  const control = service.prepareReview(context, service.discover(context)[0]!, { text: "fixed" });
  const checking = control.beforeEffect();
  await entered.promise;
  granted = false;
  resume.release();
  await assert.rejects(checking, /original grant revoked/);
  assert.equal(writes, 0);
  remove();
});
