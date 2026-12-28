import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentProvider } from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { functionAuthoringActions as authoring, functionsActions, functionsActionProvider, ruleFunctionProvider, ruleFunctionAction, FunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { withFunctionsServiceAsync } from "./fixtures/functions-service.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { judgeWith } from "./fixtures/judgment-provider.js";

const owner: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:manage", "functions:invoke"] };

for (const stage of ["initial validation", "model", "final validation"] as const) test("a rule remapped during " + stage + " cannot answer for the old mapping", async t => {
  const home = await mkdtemp(join(tmpdir(), "rule-remap-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const change = () => withFunctionsService(home, service => service.update(rule.id, { option_map: { keep: "save" } }));
  let calls = 0;
  const options = { provider: judgeWith(() => { calls++; if (stage === "model") change(); return { choice: "keep" }; }) };
  const rule = withFunctionsService(home, service => service.update(service.createChoice({ name: "Note" }).id, {
    instructions: "Decide", use_id: "demo.note", use_owner: "system.demo", criteria: [{ key: "keep", description: "Keep this" }, { key: "skip", description: "Skip this" }],
  }), options);
  const actions = new ActionService();
  let checks = 0;
  const cleanup = actions.registerProvider(ruleFunctionProvider(rule, {
    run: operation => withFunctionsServiceAsync(home, operation, options), modelAvailable: () => true,
    validateRecommendations: async () => {
      checks++;
      if ((checks === 1 && stage === "initial validation") || (checks === 2 && stage === "final validation")) change();
    },
  }));
  t.after(cleanup);
  await assert.rejects(actions.invoke({ ...owner, judgment_use: { use_id: "demo.note" } }, ruleFunctionAction(rule), { content: "A note" }), { code: "actions.provider_changed" });
  assert.equal(calls, stage === "initial validation" ? 0 : 1);
  assert.deepEqual(withFunctionsService(home, service => service.get(rule.id).option_map), { keep: "save" });
  assert.deepEqual(withFunctionsService(home, service => service.listJudgments()), []);
});

test("AAP-06 Functions discovery reuses its connection, sees external publication and closes once with the Host", async t => {
  const home = await mkdtemp(join(tmpdir(), "functions-connection-"));
  const options = { provider: {
    available: () => true, async evaluate(record) { return { primitive: record.primitive, holds: true, probability: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model" }; },
  } satisfies JudgmentProvider };
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, functions: options });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const closed = t.mock.method(FunctionsService.prototype, "close");
  const actions = host.homeActionClient();
  await actions.discover(owner);
  await actions.discover(owner);
  assert.equal(closed.mock.callCount(), 0, "directory reads keep their database connection");
  const saved = await withFunctionsServiceAsync(home, async service => {
    const record = service.create({ primitive: "noul", function_key: "external_read_test" });
    return service.update(record.id, { instructions: "Evaluate", criteria: { true_description: "Yes", false_description: "No" } });
  }, options);
  assert.equal(closed.mock.callCount(), 1, "the independent writer still closes its own connection");
  assert.ok((await actions.discover(owner)).some(view => view.capability_id === ruleFunctionAction(saved).capability_id),
    "the Host reads the newly saved rule without restarting or caching an older catalog");
  assert.equal(closed.mock.callCount(), 1);
  await host.close();
  assert.equal(closed.mock.callCount(), 2, "the Host closes its one connection");
  await host.close();
  assert.equal(closed.mock.callCount(), 2);
});

test("AAP-06 closing before Home startup finishes never opens a late Functions connection", { timeout: 15_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "functions-start-close-"));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), disposing = Promise.withResolvers<void>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  // Home startup is held at the platform Shelf part's start (batch 113-4 deleted HomePluginHost).
  const ready = host.shelf!.ready.bind(host.shelf);
  t.mock.method(host.shelf!, "ready", async (...args: Parameters<typeof ready>) => { entered.resolve(); await release.promise; return ready(...args); });
  const services = new Set<FunctionsService>(), list = FunctionsService.prototype.list, close = FunctionsService.prototype.close;
  const reads = t.mock.method(FunctionsService.prototype, "list", function(this: FunctionsService) { services.add(this); return list.call(this); });
  t.mock.method(FunctionsService.prototype, "close", function(this: FunctionsService) { services.delete(this); return close.call(this); });
  const closeShelf = host.shelf!.close.bind(host.shelf);
  t.mock.method(host.shelf!, "close", () => { disposing.resolve(); return closeShelf(); });
  t.after(async () => {
    release.resolve(); await host.close();
    for (const service of services) close.call(service);
    await rm(home, { recursive: true, force: true });
  });
  const rejected = assert.rejects(async () => host.homeActionClient().discover(owner), { code: "host.closed" });
  await entered.promise;
  const closing = host.close();
  await disposing.promise;
  assert.equal(host.lifecycle(), "closed");
  release.resolve(); await rejected; await closing;
  assert.equal(reads.mock.callCount(), 0, "a query waiting for Home startup must not reopen Functions after its owner was disposed");
  assert.equal(services.size, 0, "no late connection survives Host close");
});

test("AAP-06 closing the Host during Functions preview refuses the result and leaves the draft unchanged", async t => {
  const home = await mkdtemp(join(tmpdir(), "functions-close-"));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const options = { provider: {
    available: () => true, async evaluate(record) { entered.resolve(); await release.promise; return { primitive: record.primitive, holds: true, probability: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model" }; },
  } satisfies JudgmentProvider };
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, functions: options });
  t.after(async () => { release.resolve(); await host.close(); await rm(home, { recursive: true, force: true }); });
  const actions = bindActionClient(host.homeActionClient(), () => owner);
  const { function: draft } = await actions.invoke(authoring.create, { primitive: "noul" });
  const { function: before } = await actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Evaluate", criteria: { true_description: "Yes", false_description: "No" } } });
  const pending = actions.invoke(authoring.preview, { id: draft.id, input: "Pending" });
  const rejected = assert.rejects(pending, { code: "actions.host_closed" });
  await entered.promise;
  const closing = host.close();
  await new Promise<void>(resolve => setImmediate(resolve));
  release.resolve();
  await rejected; await closing;
  assert.deepEqual(withFunctionsService(home, service => service.get(draft.id), options), before);
  assert.deepEqual(withFunctionsService(home, service => service.listJudgments(), options), []);
});

for (const operation of ["preview", "invoke", "published"] as const) {
  for (const reason of ["replaced", "revoked", "cancelled"] as const) test(`Functions ${operation} does not persist after ${reason} during model wait`, { timeout: 15_000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), "functions-effect-"));
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let pause = false, allowed = true;
    const options = { provider: {
      available: () => true, async evaluate(record) {
        if (pause) { entered.resolve(); await release.promise; }
        return { primitive: record.primitive, holds: true, probability: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model" };
      },
    } satisfies JudgmentProvider };
    const service = new ActionService();
    const ports = { read: <T>(op: Parameters<typeof withFunctionsService<T>>[1]) => withFunctionsService(home, op, options),
      run: <T>(op: Parameters<typeof withFunctionsServiceAsync<T>>[1]) => withFunctionsServiceAsync(home, op, options), modelAvailable: () => true, holdEdit: () => () => true };
    let dispose = service.registerProvider(functionsActionProvider(ports));
    const actions = bindActionClient(service, () => owner);
    try {
      let record = (await actions.invoke(authoring.create, { primitive: "noul" })).function;
      record = (await actions.invoke(authoring.update, { id: record.id, patch: { instructions: "Evaluate", criteria: { true_description: "Yes", false_description: "No" } } })).function;
      if (operation === "published") { dispose(); dispose = service.registerProvider(ruleFunctionProvider(record, ports)); }
      const before = ports.read(value => value.get(record.id));
      const history = ports.read(value => value.listJudgments());
      const controller = new AbortController();
      const caller = { ...owner, signal: controller.signal, validate_authority: async () => { if (!allowed) throw new ActionError("fixture.revoked", "Revoked", { text_key: "" }); } };
      pause = true;
      const ref = operation === "preview" ? authoring.preview : operation === "invoke" ? functionsActions.invoke : ruleFunctionAction(record);
      const input = operation === "preview" ? { id: record.id, input: "Pending" } : operation === "invoke" ? { function_key: record.function_key, input: "Pending" } : { content: "Pending" };
      const pending = service.invoke(caller, ref, input);
      const rejected = assert.rejects(pending, { replaced: { code: "actions.provider_changed" }, revoked: { code: "fixture.revoked" }, cancelled: { name: "AbortError" } }[reason]);
      await entered.promise;
      if (reason === "replaced") { dispose(); dispose = service.registerProvider(operation === "published" ? ruleFunctionProvider(record, ports) : functionsActionProvider(ports)); }
      else if (reason === "revoked") allowed = false;
      else controller.abort();
      release.resolve(); await rejected;
      assert.deepEqual(ports.read(value => value.get(record.id)), before);
      assert.deepEqual(ports.read(value => value.listJudgments()), history);
      pause = false;
      await service.invoke(owner, ref, input);
      if (operation === "preview") assert.equal(ports.read(value => value.get(record.id)).last_preview?.input, "Pending");
      else assert.equal(ports.read(value => value.listJudgments()).length, history.length + 1);
    } finally { release.resolve(); dispose(); await rm(home, { recursive: true, force: true }); }
  });
}

test("Functions preview releases the Home queue, and an edit made while the model waits wins over the trial", { timeout: 15_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "functions-preview-queue-"));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: { provider: {
    available: () => true, async evaluate(record) { entered.resolve(); await release.promise; return { primitive: record.primitive, holds: true, probability: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model" }; },
  } } });
  const actions = bindActionClient(host.homeActionClient(), () => owner);
  try {
    const { function: draft } = await actions.invoke(authoring.create, { primitive: "noul" });
    await actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Original", criteria: { true_description: "Yes", false_description: "No" } } });
    const pending = actions.invoke(authoring.preview, { id: draft.id, input: "Old input" });
    // D-16: the trial is not refused; it answers with the rule as it now is and is not kept on it.
    const answered = pending.then(value => value.function);
    await entered.promise;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([actions.invoke(authoring.update, { id: draft.id, patch: { instructions: "Edited while model waits" } }),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Model wait blocked the Home queue")), 2000); })]);
    } finally { clearTimeout(timeout); release.resolve(); }
    const current = (await actions.invoke(authoring.get, { id: draft.id })).function;
    assert.deepEqual(await answered, current);
    assert.equal(current.instructions, "Edited while model waits");
    assert.equal(current.last_preview, null);
  } finally { release.resolve(); await host.close(); await rm(home, { recursive: true, force: true }); }
});
