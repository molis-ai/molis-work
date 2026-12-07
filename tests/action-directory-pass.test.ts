import assert from "node:assert/strict";
import test from "node:test";
import { ActionService, forgetAcrossDirectoryPasses, forgetInDirectoryPass, inDirectoryPass, inListingPass, rememberAcrossDirectoryPasses, rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionAvailability, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";

const context: ActionCallContext = { actor_id: "alice", project_id: "project-one", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const provider = { provider_id: "notes", title: "笔记", kind: "system" as const, project_id: "project-one" };
const action = (n: number): ActionDefinition => ({
  capability_id: `notes.read-${n}`, version: 1, operation: "query",
  action: { title: `读取 ${n}`, description: "读取笔记", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [],
    subject_kinds: [], input_schema: { type: "object" } },
});

// VUX-35 VUX-36 VUX-37: a project page asks the directory many times; each directory asked every action's provider its own state,
// so a provider with many actions opened its store once per action (Pages: once per action, per directory, per request).
test("VUX-37 a directory asks a provider for its own state once for all its actions, and the next directory asks again", async () => {
  const service = new ActionService();
  let asked = 0, open = true, settings = 0;
  const definitions = [1, 2, 3, 4, 5].map(action);
  service.registerProvider({ provider, definitions,
    availability: () => { asked++; return open ? { available: true } : { available: false, code: "notes.closed", reason: "笔记库已关闭" }; },
    handlers: definitions.map(definition => ({ capability_id: definition.capability_id, version: 1, handle: () => ({ ok: true }),
      // What an action's own check reads (the model settings, say) is shared the same way, by whoever reads it.
      availability: () => rememberInDirectoryPass(context, "settings", () => { settings++; return { available: true as const }; }) })) });

  assert.ok(service.discover(context).every(view => view.availability.available));
  assert.equal(asked, 1, "one directory, one question");
  assert.equal(settings, 1, "a read shared within the directory happens once");

  open = false;
  const after = service.discover(context);
  assert.equal(asked, 2, "the next directory reads afresh");
  assert.ok(after.every(view => !view.availability.available && view.availability.code === "notes.closed"), "what changed in between is seen");

  // Outside a directory nothing is kept: a call asks the provider itself, and a closed provider refuses.
  await assert.rejects(service.invoke(context, definitions[0]!, {}), (error: ActionError) => error.code === "notes.closed");
  assert.equal(asked, 3);
  const read = () => rememberInDirectoryPass(context, "settings", () => { settings++; return { available: true as const }; });
  const before = settings;
  read(); read();
  assert.equal(settings, before + 2, "a read outside a directory is not kept");
});

test("VUX-37 a read that fails inside a directory is not kept for the actions after it", () => {
  const service = new ActionService();
  let reads = 0;
  const definitions = [1, 2].map(action);
  service.registerProvider({ provider, definitions,
    handlers: definitions.map(definition => ({ capability_id: definition.capability_id, version: 1, handle: () => ({ ok: true }),
      availability: () => {
        try { return rememberInDirectoryPass(service, "flaky", () => { reads++; if (reads === 1) throw new Error("busy"); return { available: true as const }; }); }
        catch { return { available: false as const, code: "notes.busy", reason: "稍后再试" }; }
      } })) });
  const views = service.discover(context);
  assert.deepEqual(views.map(view => view.availability.available), [false, true]);
  assert.equal(reads, 2);
});

test("VUX-37 a write within a directory makes the next read in it fresh, and the reads before it stay shared", () => {
  const scope = {};
  let reads = 0;
  const read = () => rememberInDirectoryPass(scope, "install", () => ++reads);
  const seen = inDirectoryPass(() => {
    const first = [read(), read()];
    forgetInDirectoryPass(scope, "install");
    return [...first, read(), read()];
  });
  assert.deepEqual(seen, [1, 1, 2, 2]);
  forgetInDirectoryPass(scope, "install");
  assert.equal(read(), 3, "outside a pass there is nothing to forget, and a read reads");
});

// RAC-1130 – RAC-1134 (BL-814): every plugin action's availability asks the caller's own authority check, and a delegated caller's check
// walks its whole chain of original callers (each one's grant included). A directory asks it once; it keeps only a pass, and only for itself.
const authority = { asked: 0, named: 0, refuse: 0 };
const asking: ActionCallContext = { ...context, assert_authority_current: reference => {
  if (reference) authority.named++; else authority.asked++;
  if (authority.refuse > 0) { authority.refuse--; throw new ActionError("actions.forbidden", "授权已撤销"); }
} };
const askingService = (rows: number, naming = false) => {
  const service = new ActionService(), definitions = Array.from({ length: rows }, (_, n) => action(n + 1));
  Object.assign(authority, { asked: 0, named: 0, refuse: 0 });
  service.registerProvider({ provider, definitions, handlers: definitions.map(definition => ({ capability_id: definition.capability_id, version: 1, handle: () => ({ ok: true }), execution: "sync" as const,
    // As `pluginActionAvailability` does: the plugin's own read runs only while the caller's authority holds.
    availability: (caller: ActionCallContext) => {
      try { caller.assert_authority_current?.(naming ? { capability_id: definition.capability_id, version: 1 } : undefined); }
      catch (error) { return { available: false as const, code: (error as ActionError).code, reason: (error as ActionError).message }; }
      return { available: true as const };
    } })) });
  return { service, definitions };
};

test("RAC-1130 a directory asks the caller's own authority once for all its rows, and the next directory asks again", () => {
  const { service } = askingService(5);
  assert.ok(service.discover(asking).every(view => view.availability.available));
  assert.equal(authority.asked, 1, "five rows, one question");
  service.discover(asking);
  assert.equal(authority.asked, 2, "nothing is kept between directories");
});

test("RAC-1131 a refusal is not kept: the next row asks again, and only a pass is shared", () => {
  const { service } = askingService(5);
  authority.refuse = 1;
  assert.deepEqual(service.discover(asking).map(view => view.availability.available), [false, true, true, true, true]);
  assert.equal(authority.asked, 2, "the refused row's answer was thrown away; the pass after it is shared");
  authority.refuse = Infinity;
  const refused = service.discover(asking);
  assert.ok(refused.every(view => !view.availability.available && view.availability.code === "actions.forbidden"));
  assert.equal(authority.asked, 2 + 5, "a caller refused every time is asked on every row");
});

test("RAC-1132 a check that names an action asks the caller itself on every row", () => {
  const { service } = askingService(5, true);
  service.discover(asking);
  assert.deepEqual([authority.named, authority.asked], [5, 0]);
});

test("RAC-1133 authority taken away in the same round refuses the call after the directory, and the next directory sees it", () => {
  const { service, definitions } = askingService(3);
  inDirectoryPass(() => {
    assert.ok(service.discover(asking).every(view => view.availability.available));
    // A call asks the caller itself (its last check and its own availability), never the directory's answer, even inside the pass.
    assert.deepEqual(service.invokeSync(asking, definitions[0]!, {}), { ok: true });
    assert.deepEqual([authority.named, authority.asked], [2, 3], "dispatch and query delivery each recheck current authority outside the directory answer");
    authority.refuse = Infinity;
    assert.throws(() => service.invokeSync(asking, definitions[0]!, {}), (error: ActionError) => error.code === "actions.forbidden");
    const asked = authority.asked;
    // A directory nested in the round keeps its own answers, not the one before it.
    assert.ok(service.discover(asking).every(view => !view.availability.available));
    assert.equal(authority.asked, asked + 3);
  });
  assert.ok(service.discover(asking).every(view => view.availability.code === "actions.forbidden"));
});

test("RAC-1134 a list of allowed actions answers the same in a directory as one by one", async () => {
  const { service, definitions } = askingService(5);
  const allowed: ActionCallContext = { ...context, allowed_actions: [
    { capability_id: "notes.read-1", version: 1 }, { capability_id: "notes.read-2", version: 1, provider_id: "notes" },
    { capability_id: "notes.read-3", version: 1, provider_id: "other" }, { capability_id: "notes.read-4", version: 2 },
  ] };
  assert.deepEqual(service.discover(allowed).map(view => view.capability_id), ["notes.read-1", "notes.read-2"]);
  const calls = await Promise.allSettled(definitions.map(definition => service.invoke(allowed, definition, {})));
  assert.deepEqual(calls.map(call => call.status), ["fulfilled", "fulfilled", "rejected", "rejected", "rejected"], "a call outside a directory checks the list itself");
});

test("QEA-98 repeated current checks of one action do not enumerate unrelated allowed actions", () => {
  const { service, definitions } = askingService(1);
  let unrelatedReads = 0;
  const allowed = [{ capability_id: definitions[0]!.capability_id, version: 1, provider_id: provider.provider_id },
    ...Array.from({ length: 100 }, (_, i) => ({ get capability_id() { unrelatedReads++; return `unrelated.read-${i}`; }, version: 1 }))];
  const caller = { ...asking, allowed_actions: allowed };
  inDirectoryPass(() => {
    assert.deepEqual(service.invokeSync(caller, definitions[0]!, {}), { ok: true });
    assert.deepEqual(service.invokeSync(caller, definitions[0]!, {}), { ok: true });
    assert.equal(unrelatedReads, 0, "rechecking a known allowed first action does not construct a full index");
    assert.ok(authority.asked >= 4, "dispatch and result delivery still check current authority each time");
    allowed[0]!.provider_id = "other";
    assert.throws(() => service.invokeSync(caller, definitions[0]!, {}), { code: "actions.forbidden" });
    allowed[0]!.provider_id = provider.provider_id;
    allowed[0]!.version = 2;
    assert.throws(() => service.invokeSync(caller, definitions[0]!, {}), { code: "actions.forbidden" });
    allowed[0]!.version = 1;
    assert.deepEqual(service.invokeSync(caller, definitions[0]!, {}), { ok: true });
    allowed.splice(0, 1);
    assert.throws(() => service.invokeSync(caller, definitions[0]!, {}), { code: "actions.forbidden" });
  });
  assert.throws(() => service.invokeSync(caller, definitions[0]!, {}), { code: "actions.forbidden" });
});

test("BFP-04 freezing an allow-list does not freeze its action references", () => {
  const { service, definitions } = askingService(2);
  const allowed = definitions.map(definition => ({
    capability_id: definition.capability_id, version: definition.version, provider_id: provider.provider_id,
  }));
  const caller = { ...context, allowed_actions: Object.freeze(allowed) };
  assert.deepEqual(service.discover(caller).map(view => view.capability_id), definitions.map(definition => definition.capability_id));

  allowed[1]!.provider_id = "other";
  assert.deepEqual(service.discover(caller).map(view => view.capability_id), [definitions[0]!.capability_id]);
  assert.throws(() => service.invokeSync(caller, definitions[1]!, {}), { code: "actions.forbidden" });
});

test("D0012 nested directory passes share a read and restore the outer pass after throws", () => {
  const owner = {}; let reads = 0;
  inDirectoryPass(() => {
    assert.equal(rememberInDirectoryPass(owner, "key", () => ++reads), 1);
    assert.equal(inDirectoryPass(() => rememberInDirectoryPass(owner, "key", () => ++reads)), 1);
    assert.throws(() => inDirectoryPass(() => { throw new Error("nested"); }), /nested/);
    assert.equal(rememberInDirectoryPass(owner, "key", () => ++reads), 1);
  });
  assert.equal(inDirectoryPass(() => rememberInDirectoryPass(owner, "key", () => ++reads)), 2);
});

// Kernel fix A (C-09): the check before an effect reads what is current. A caller's check between its two halves may stop the provider
// synchronously; the last half sees it even when a directory pass is open around the call, and the handler writes nothing.
test("kernel fix A C-09 a provider stopped by a caller's check during the check before an effect refuses the effect, inside a directory pass too", async () => {
  const service = new ActionService();
  let open = true, armed = false, wrote = 0;
  const command = (n: number): ActionDefinition => ({ ...action(n), capability_id: `notes.write-${n}`, operation: "command",
    action: { ...action(n).action, title: `写入 ${n}`, kind: "operation", effect: "local_write" } });
  const later = command(1), now = command(2);
  service.registerProvider({ provider, definitions: [later, now],
    availability: () => open ? { available: true } : { available: false, code: "notes.closed", reason: "笔记库已关闭" },
    handlers: [
      { capability_id: later.capability_id, version: 1, handle: async execution => { armed = true; await execution.beforeEffect(); wrote++; return { ok: true }; } },
      { capability_id: now.capability_id, version: 1, execution: "sync" as const, handle: execution => { armed = true; execution.assert_authority_current?.(); wrote++; return { ok: true }; } },
    ] });
  // The caller's own check is where, say, the installation is switched off: it happens while the effect is being checked.
  const caller: ActionCallContext = { ...context, assert_authority_current: () => { if (armed) open = false; } };

  await assert.rejects(service.invoke(caller, later, {}), (error: ActionError) => error.code === "notes.closed");
  assert.equal(wrote, 0, "beforeEffect refused; the handler wrote nothing");

  open = true; armed = false;
  inDirectoryPass(() => {
    assert.ok(service.discover(caller).every(view => view.availability.available), "the directory kept the provider as open");
    assert.throws(() => service.invokeSync(caller, now, {}), (error: ActionError) => error.code === "notes.closed");
  });
  assert.equal(wrote, 0, "the last check did not take the directory's answer");
});

// Kernel fix A, review: a write made inside the check before an effect (an installation record saved by a caller's check, say) is
// forgotten by the directory pass that check set aside, so the rows read after it in that pass read afresh.
test("kernel fix A a write during the check before an effect is forgotten by the directory pass the call was made in", () => {
  const service = new ActionService(), scope = {};
  let reads = 0, armed = false;
  const write: ActionDefinition = { ...action(1), capability_id: "notes.write-1", operation: "command", action: { ...action(1).action, kind: "operation", effect: "local_write" } };
  service.registerProvider({ provider, definitions: [write], handlers: [{ capability_id: write.capability_id, version: 1, execution: "sync" as const,
    handle: execution => { armed = true; execution.assert_authority_current?.(); return { ok: true }; } }] });
  const caller: ActionCallContext = { ...context, assert_authority_current: () => { if (armed) forgetInDirectoryPass(scope, "install"); } };
  inDirectoryPass(() => {
    assert.equal(rememberInDirectoryPass(scope, "install", () => ++reads), 1);
    assert.deepEqual(service.invokeSync(caller, write, {}), { ok: true });
    assert.equal(rememberInDirectoryPass(scope, "install", () => ++reads), 2, "the record written during the check is read afresh");
    assert.equal(rememberInDirectoryPass(scope, "install", () => ++reads), 2, "and kept again for the rest of the pass");
  });
});

const refusal = (availability: ActionAvailability | undefined) => availability?.available === false ? availability.code : undefined;

// AVC-5 (P line, 113): a fact whose every writer moves a stamp (an installation's record) is kept from one listing of the action directory to
// the next while the stamp holds. Only a listing reuses it: a call's gate, one check of one action, and any other pass read it afresh even when
// the stamp has not moved, so a writer that forgot the stamp can make a listing late but never lets a call through.
test("AVC-5 a kept answer serves only the next listing: a call is refused at its gate though the stamp never moved", async () => {
  const service = new ActionService();
  const scope = {};
  let stamp = 0, kept = 0, own = 0, revoked = false;
  const granted = () => rememberAcrossDirectoryPasses(scope, "record", stamp, () => { kept++; return !revoked; });
  const definitions = [1, 2].map(action);
  service.registerProvider({ provider, definitions,
    handlers: definitions.map(definition => ({ capability_id: definition.capability_id, version: 1, handle: () => ({ ok: true }),
      availability: () => {
        own++;
        return granted() ? { available: true as const } : { available: false as const, code: "notes.revoked", reason: "已撤回" };
      } })) });

  assert.ok(service.discover(context).every(view => view.availability.available));
  const asked = own;
  assert.ok(service.discover(context).every(view => view.availability.available));
  assert.equal(kept, 1, "kept from one listing to the next while the stamp holds");
  assert.ok(own > asked, "the action's own check is asked again in the next listing");

  // Taken away by a writer that did not move the stamp: the next listing still has the kept answer...
  revoked = true;
  assert.ok(service.discover(context).every(view => view.availability.available), "a listing may be late");
  assert.equal(kept, 1);
  // ...and the call is refused at its gate all the same, read afresh, outside any pass and inside a listing.
  await assert.rejects(service.invoke(context, definitions[0]!, {}), (error: ActionError) => error.code === "notes.revoked");
  assert.throws(() => inListingPass(() => service.invokeSync(context, definitions[0]!, {})), (error: ActionError) => error.code === "notes.revoked");
  assert.equal(kept, 3, "each gate read the record itself");
  // One action's own check and a pass that is not a listing never take the kept answer, a listing nested in it neither.
  assert.equal(refusal(service.discoverOne(context, definitions[0]!)?.availability), "notes.revoked");
  assert.equal(inDirectoryPass(() => granted()), false);
  assert.ok(inDirectoryPass(() => service.discover(context)).every(view => refusal(view.availability) === "notes.revoked"));
  assert.equal(granted(), false, "outside a pass it is read every time");
  assert.equal(kept, 7);

  stamp++;
  assert.ok(service.discover(context).every(view => refusal(view.availability) === "notes.revoked"), "a moved stamp reads again");
  assert.equal(kept, 8);
  revoked = false;
  inDirectoryPass(() => forgetInDirectoryPass(scope, "record"));
  assert.ok(service.discover(context).every(view => view.availability.available), "a write's forget makes the next listing read it again");
  assert.equal(kept, 9);
  revoked = true;
  forgetAcrossDirectoryPasses(scope);
  assert.ok(service.discover(context).every(view => refusal(view.availability) === "notes.revoked"), "a scope that is gone keeps nothing");
  assert.equal(kept, 10);
});

test("discoverAsync isolates concurrent passes via AsyncLocalStorage, enforces C-09 on invoke, and detects mid-discovery reloads in sampleRetainedActionDirectoryAsync", async () => {
  const { attachNonBlockingCall, sampleRetainedActionDirectoryAsync } = await import("@molis-ai/molis-work-kernel");
  const service = new ActionService();
  const scope = {};
  let reads = 0;
  const defs = [1, 2, 3].map(action);
  const readShared = () => rememberInDirectoryPass(scope, "shared", () => ++reads);
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  let enteredFirst = false;

  const dispose = service.registerProvider({
    provider,
    definitions: defs,
    handlers: defs.map((definition, index) => {
      const avail = () => ({ available: true as const });
      attachNonBlockingCall(avail, async () => {
        if (index === 0 && !enteredFirst) {
          enteredFirst = true;
          await firstGate;
        }
        // Runs inside the AsyncLocalStorage pass that dispatched this discovery.
        readShared();
        return { available: true as const };
      });
      return { capability_id: definition.capability_id, version: 1, handle: () => ({ ok: true }), availability: avail };
    }),
  });

  // Start two concurrent discoverAsync passes: firstPass rows 1 & 2 finish immediately in firstPass's pass (reads=1),
  // secondPass runs all 3 rows in its own isolated pass (reads=2), and when firstPass row 0 resumes after firstGate it
  // inherits firstPass's AsyncLocalStorage pass and reuses its cached read (reads stays 2, never 3).
  const firstPass = service.discoverAsync(context);
  const secondPass = service.discoverAsync(context);
  assert.ok((await secondPass).every(view => view.availability.available));
  assert.equal(reads, 2, "each concurrent pass ran one isolated read");
  releaseFirst();
  assert.ok((await firstPass).every(view => view.availability.available));
  assert.equal(reads, 2, "resumed firstPass row shared its own pass's cached read");

  // Reloading a provider while discoverAsync is in flight must be caught by sampleRetainedActionDirectoryAsync.
  let releaseReload!: () => void;
  const reloadGate = new Promise<void>(resolve => { releaseReload = resolve; });
  const reloadedService = new ActionService();
  const reloadAvail = () => ({ available: true as const });
  attachNonBlockingCall(reloadAvail, async () => {
    await reloadGate;
    return { available: true as const };
  });
  const withdraw = reloadedService.registerProvider({
    provider,
    definitions: [defs[0]!],
    handlers: [{ capability_id: defs[0]!.capability_id, version: 1, handle: () => ({ ok: true }), availability: reloadAvail }],
  });
  const retainedPromise = sampleRetainedActionDirectoryAsync(
    observe => reloadedService.discoverAsync(context, observe),
    () => Object.assign(async () => undefined, { assertCurrent: () => undefined }),
  );
  withdraw();
  reloadedService.registerProvider({
    provider,
    definitions: [defs[0]!],
    handlers: [{ capability_id: defs[0]!.capability_id, version: 1, handle: () => ({ ok: true }) }],
  });
  releaseReload();
  const retained = await retainedPromise;
  const guard = retained.retain(retained.views);
  assert.throws(() => guard(), (error: unknown) => error instanceof ActionError && error.code === "actions.provider_changed");
  dispose();
});

test("discoverAsync drains already-created rejected async availability promises when a later sync provider throws, and outsideDirectoryPass skips ALS when not in a pass", async () => {
  const { attachNonBlockingCall, outsideDirectoryPass } = await import("@molis-ai/molis-work-kernel");
  // Fast-path: outside any directory pass, outsideDirectoryPass invokes run() directly without adding an AsyncLocalStorage.run frame.
  const directStack = outsideDirectoryPass(() => new Error().stack ?? "");
  assert.equal(/AsyncLocalStorage\.run/.test(directStack), false, "outsideDirectoryPass must not push an extra AsyncLocalStorage.run frame when already outside a pass");

  // Unhandled-rejection guard: when async availability rows reject before a later sync availability throws synchronously,
  // discoveredActionViewsAsync settles all pending promises before rethrowing so zero unhandledRejection events fire.
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const service = new ActionService();
    const asyncDefs = [1, 2, 3].map(action);
    const syncDef = action(4);
    service.registerProvider({
      provider,
      definitions: asyncDefs,
      handlers: asyncDefs.map(definition => {
        const avail = () => ({ available: true as const });
        attachNonBlockingCall(avail, async () => { throw new ActionError("actions.forbidden", "revoked"); });
        return { capability_id: definition.capability_id, version: 1, handle: () => ({ ok: true }), availability: avail };
      }),
    });
    service.registerProvider({
      provider: { ...provider, provider_id: "sync-thrower" },
      definitions: [syncDef],
      handlers: [{
        capability_id: syncDef.capability_id, version: 1, handle: () => ({ ok: true }),
        availability: () => { throw new ActionError("actions.forbidden", "sync revoked"); },
      }],
    });
    await assert.rejects(service.discoverAsync(context), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, [], "sync throw mid-discovery must not leave earlier rejected async availability promises unhandled");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("runScene requireCompatibleAsync uses async non-blocking discovery inside inCheckPassAsync (C-09 fresh, zero sync discover)", async () => {
  const { attachNonBlockingCall, subjectOfferChoiceKey } = await import("@molis-ai/molis-work-kernel");
  const { SUBJECT_OFFERS_INPUT_SCHEMA, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_SCHEMA, SUBJECT_OFFERS_OUTPUT_TYPE } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const service = new ActionService();
  const offerTarget: ActionDefinition = {
    capability_id: "notes.apply", version: 1, operation: "command",
    action: { title: "应用", description: "应用", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [],
      subject_kinds: ["note"], input_schema: { type: "object" } },
  };
  const offerSource: ActionDefinition = {
    capability_id: "notes.offers", version: 1, operation: "query",
    action: {
      title: "推荐项", description: "推荐项", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [],
      subject_kinds: ["note"], input_type: SUBJECT_OFFERS_INPUT_TYPE, output_type: SUBJECT_OFFERS_OUTPUT_TYPE,
      input_schema: SUBJECT_OFFERS_INPUT_SCHEMA, output_schema: SUBJECT_OFFERS_OUTPUT_SCHEMA,
      subject_offer_choices: [{ offer_id: "apply", title: "应用", description: "应用", action: { capability_id: "notes.apply", version: 1 } }],
    },
  };
  const choiceKey = subjectOfferChoiceKey({ capability_id: "notes.offers", version: 1, provider_id: "notes" }, offerSource.action.subject_offer_choices![0]!);
  const judgmentDef: ActionDefinition = {
    capability_id: "notes.judge", version: 1, operation: "command",
    action: {
      title: "判断", description: "判断", kind: "judgment", effect: "read", scope: "project", audiences: ["user"], permissions: [],
      subject_kinds: ["note"], input_schema: { type: "object" },
      output_type: "molis.behavior-recommendation.v1",
      output_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { type: "string", enum: [choiceKey] } } }, required: ["suggested_behavior_ids"] },
    },
  };
  const unrelatedDef = action(99);
  const scope = {};
  let syncDiscoverCalls = 0, unrelatedChecks = 0, offerRevoked = false, liveReads = 0;
  const origDiscover = service.discover.bind(service);
  service.discover = (...args) => { syncDiscoverCalls++; return origDiscover(...args); };

  const offerAvail = () => { throw new Error("sync availability must not be called when non-blocking stub exists"); };
  attachNonBlockingCall(offerAvail, async () => {
    const allowed = rememberAcrossDirectoryPasses(scope, "offer", 1, () => { liveReads++; return !offerRevoked; });
    return allowed ? { available: true as const } : { available: false as const, code: "notes.revoked", reason: "已撤销" };
  });

  const savedBindings: import("@molis-ai/molis-work-contracts/platform/actions").ActionSceneBinding[] = [];
  service.registerProvider({
    provider,
    definitions: [offerTarget, offerSource, judgmentDef, unrelatedDef],
    handlers: [
      { capability_id: offerTarget.capability_id, version: 1, handle: () => ({ ok: true }) },
      { capability_id: offerSource.capability_id, version: 1, handle: () => ({ offers: [] }), availability: offerAvail },
      { capability_id: judgmentDef.capability_id, version: 1, handle: () => ({ suggested_behavior_ids: [choiceKey] }) },
      { capability_id: unrelatedDef.capability_id, version: 1, handle: () => ({ ok: true }), availability: () => { unrelatedChecks++; return { available: true }; } },
    ],
    scenes: [{
      scene_id: "notes.recommend", version: 1, title: "推荐", description: "推荐", trigger: "触发", scope: "project",
      subject_kinds: ["note"], permissions: [], recommendation_source: "subject-offers",
      input_schema: { type: "object" }, result_type: "molis.behavior-recommendation.v1",
      result_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { type: "string" } } }, required: ["suggested_behavior_ids"] },
    }],
    scene_handlers: [{
      scene_id: "notes.recommend", version: 1,
      bindings: () => savedBindings,
      bind: (_caller, binding) => { savedBindings.splice(0, savedBindings.length, binding); },
      consume: (_caller, _input, result) => result,
    }],
  });

  await service.bind(context, {
    binding_id: "b1", scene_id: "notes.recommend", scene_version: 1, project_id: "project-one", enabled: true,
    function: { capability_id: judgmentDef.capability_id, version: 1, provider_id: "notes" }, title: "推荐",
  });
  // `bind` ran inside `inCheckPassAsync` (1 live read, never wrote the listing cache); warm listing cache now.
  const afterBind = liveReads;
  assert.equal(afterBind, 1);
  await service.discoverAsync(context);
  await service.discoverAsync(context);
  assert.equal(liveReads, afterBind + 1, "consecutive listings share the stamp-keyed listing cache");
  unrelatedChecks = 0;

  // Running the scene succeeds via non-blocking async path without touching sync discover() or unrelated plugins.
  const out = await service.runScene(context, { scene_id: "notes.recommend", version: 1, provider_id: "notes" }, "b1", {});
  assert.deepEqual(out, { suggested_behavior_ids: [choiceKey] });
  assert.equal(syncDiscoverCalls, 0, "runScene must never invoke synchronous discover()");
  assert.equal(unrelatedChecks, 0, "subject-offers check must not evaluate unrelated actions");
  assert.ok(liveReads >= afterBind + 3, "inCheckPassAsync reads afresh on every requireCompatibleAsync check despite unchanged listing stamp");

  // Revoking without bumping the listing stamp must still refuse runScene immediately (C-09).
  offerRevoked = true;
  await assert.rejects(
    service.runScene(context, { scene_id: "notes.recommend", version: 1, provider_id: "notes" }, "b1", {}),
    (error: unknown) => error instanceof ActionError && error.code === "actions.binding_invalid",
  );
  assert.equal(syncDiscoverCalls, 0);
});
