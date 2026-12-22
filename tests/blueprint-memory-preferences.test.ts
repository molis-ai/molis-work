import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, bindActionClient, type ActionCallContext, type ActionExecutionContext, type ActionReference, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintPart } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import type { SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import { memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { blueprintProvider } from "@molis-ai/molis-work-service-blueprints";
import { memorySettingActions, memorySettingHandlers, MEMORY_SETTING_KEYS, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./fixtures/test-home.js";

test("SPC-04/ONB-22/23: memory adoption preserves per-plugin inheritance and undo returns the project to its live default", async t => {
  const env = await openTestHome(t), project = await env.createProject("Writing"), other = await env.createProject("Research");
  const who = await env.host.localPersonContext(project.reference), whoElse = await env.host.localPersonContext(other.reference);
  const homeCaller = await env.host.localPersonContext();
  const here = bindActionClient(env.host.actionClient(project.reference), () => who);
  const there = bindActionClient(env.host.actionClient(other.reference), () => whoElse);
  const home = bindActionClient(env.host.homeActionClient(), () => homeCaller);
  const key = MEMORY_SETTING_KEYS.project;
  async function read(client: BoundActionClient) {
    const { values: [setting] } = await client.invoke(memorySettingActions.read, { keys: [key] });
    assert.ok(setting?.state === "ok" && setting.value && typeof setting.value === "object" && !Array.isArray(setting.value));
    return { setting, value: setting.value };
  }
  const initial = await read(home);
  assert.equal(initial.setting.source, "provider_default");
  const baseRule = { plugin_id: "notes", allowed: false, kinds: ["fact"] };
  const base = { ...initial.value, plugins: [baseRule] };
  const request = { key, layer: "personal" as const, expected_revision: initial.setting.revision, request_id: "all-projects", change: { set: base } };
  const confirmed = await home.invoke(memorySettingActions.write, request);
  assert.equal((await read(here)).setting.source, "personal");
  const ownRule = { plugin_id: "writing", allowed: true, kinds: ["convention"] };
  const value = { ...base, auto: true, plugins: [ownRule] };
  const title = { literal: "Writing memory" };
  const { draft } = await here.invoke(blueprintActions.draftSave, { expected_revision: null, blueprint: {
    title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
    parts: [{ part_id: "rules", layer: "project", required: true, proposal: { kind: "setting", key, value } },
      { part_id: "outline", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
    steps: [{ step_id: "prepare", title, part_ids: ["rules", "outline"] }],
    example_task: { title, input: title, step_ids: ["prepare"], result: { part_id: "outline", location: title } },
  } });
  const preview = await here.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids: ["rules"] });
  assert.equal(preview.parts[0]?.decision, "update");
  const applied = await here.invoke(blueprintActions.apply, { preview_id: preview.preview_id, part_ids: ["rules"], request_id: "writing-memory" });
  assert.equal(applied.steps[0]?.state, "applied");
  const local = await read(here);
  assert.deepEqual(local.setting.layers?.project, value);
  assert.deepEqual(local.value.plugins, [baseRule, ownRule]);
  const { prefs } = await here.invoke(memoryActions.prefs, { scope: "project" });
  assert.deepEqual(prefs.plugins, { notes: { allowed: false, kinds: ["fact"] }, writing: { allowed: true, kinds: ["convention"] } });
  assert.equal(prefs.auto, true);
  assert.deepEqual((await read(there)).value, base);
  const incoming = await here.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "new_project", display_name: "Editing" }, part_ids: ["rules"] });
  const candidate = incoming.parts[0]?.candidates[0];
  assert.ok(candidate?.kind === "owner" && candidate.current.state === "present");
  assert.equal(candidate.current.setting_source, "personal");
  assert.deepEqual(candidate.current.value, base, "a new project inherits the default, including when the originating project overrides it");
  const reversed = await here.invoke(blueprintActions.revert, { adoption_id: applied.adoption_id, request_id: "undo-writing" });
  assert.equal(reversed.undo.steps[0]?.state, "restored");
  assert.equal((await read(here)).setting.source, "personal");
  assert.deepEqual((await read(here)).value, base);
  await home.invoke(memorySettingActions.write, { ...request, expected_revision: confirmed.values[0]!.revision, request_id: "back-to-provider", change: { inherit: true } });
  assert.equal((await read(here)).setting.source, "provider_default");
  assert.deepEqual(await home.invoke(memorySettingActions.write, request), confirmed);
  assert.equal((await read(there)).setting.source, "provider_default", "replaying the original receipt does not overwrite the later default");
  await assert.rejects(env.host.homeActionClient().invoke({ ...homeCaller, principal: { kind: "assistant" } }, memorySettingActions.read, { keys: [key] }), { code: "memory.forbidden" });
  for (const [label, indirect] of [
    ["scene_binding", { scene_binding: { scene_id: "scene-1", binding_id: "binding-1" } }],
    ["calling_plugin_uuid", { calling_plugin_uuid: "00000000-0000-4000-8000-000000000001" }],
  ] as const) {
    await assert.rejects(
      env.host.homeActionClient().invoke({ ...homeCaller, ...indirect }, memorySettingActions.read, { keys: [key] }),
      { code: "memory.forbidden" },
      `memorySettingActions.read rejects ${label}`,
    );
    await assert.rejects(
      env.host.homeActionClient().invoke({ ...homeCaller, ...indirect }, memorySettingActions.write, { ...request, request_id: `forbid-${label}` }),
      { code: "memory.forbidden" },
      `memorySettingActions.write rejects ${label}`,
    );
    await assert.rejects(
      env.host.actionClient(project.reference).invoke({ ...who, ...indirect }, blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids: ["rules"] }),
      { code: "actions.forbidden" },
      `blueprintActions.preview rejects ${label}`,
    );
    await assert.rejects(
      env.host.actionClient(project.reference).invoke({ ...who, ...indirect }, blueprintActions.library, {}),
      { code: "actions.forbidden" },
      `blueprintActions.library rejects ${label}`,
    );
  }
  for (const [label, indirect] of [
    ["delegated_by", { delegated_by: "00000000-0000-4000-8000-000000000001" }],
    ["plugin principal on user audience", { principal: { kind: "plugin" as const, plugin_uuid: "00000000-0000-4000-8000-000000000001" } }],
  ] as const) {
    await assert.rejects(
      env.host.homeActionClient().invoke({ ...homeCaller, ...indirect }, memorySettingActions.read, { keys: [key] }),
      (error: unknown) => error instanceof ActionError && (error.code === "memory.forbidden" || error.code === "actions.plugin_permission"),
      `host memorySettingActions.read rejects ${label}`,
    );
    await assert.rejects(
      env.host.actionClient(project.reference).invoke({ ...who, ...indirect }, blueprintActions.library, {}),
      (error: unknown) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.plugin_permission"),
      `host blueprintActions.library rejects ${label}`,
    );
  }
  // Directly exercise memorySettingHandlers & blueprintProvider without the host's UPS gate to prove
  // the handlers' own isDirectHuman(caller) checks reject delegated_by, scene_binding, plugin principal, and calling_plugin_uuid.
  const directLedger = openMemoryLedger({ homeDirectory: env.home });
  t.after(() => directLedger.close());
  const directMemoryHandlers = memorySettingHandlers(directLedger, () => {});
  const directBlueprint = blueprintProvider({
    home: env.home,
    locale: () => "zh-CN",
    access: async () => { throw new Error("should not reach access"); },
    packs: () => [],
    projectExists: async () => false,
    ensureProject: async () => { throw new Error("should not reach ensureProject"); },
    notify: () => {},
  });
  const directLibrary = directBlueprint.handlers.find(h => h.capability_id === blueprintActions.library.capability_id)!;
  const directPreview = directBlueprint.handlers.find(h => h.capability_id === blueprintActions.preview.capability_id)!;
  const baseExec: ActionExecutionContext = {
    ...who,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    beforeEffect: async () => {},
  };
  for (const [label, indirect] of [
    ["scene_binding", { scene_binding: { scene_id: "scene-1", binding_id: "binding-1" } }],
    ["delegated_by", { delegated_by: "00000000-0000-4000-8000-000000000001" }],
    ["calling_plugin_uuid", { calling_plugin_uuid: "00000000-0000-4000-8000-000000000001" }],
    ["plugin principal on user audience", { principal: { kind: "plugin" as const, plugin_uuid: "00000000-0000-4000-8000-000000000001" } }],
  ] as const) {
    const caller = { ...baseExec, ...indirect };
    for (const handler of directMemoryHandlers) {
      assert.equal(handler.availability?.(caller)?.available, false, `memorySettingHandlers availability rejects ${label}`);
      await assert.rejects(async () => handler.handle(caller, { keys: [key] }), { code: "memory.forbidden" }, `memorySettingHandlers.handle rejects ${label}`);
    }
    await assert.rejects(async () => directLibrary.handle(caller, {}), { code: "actions.forbidden" }, `blueprintProvider.library rejects ${label}`);
    await assert.rejects(
      async () => directPreview.handle(caller, { source: draft.source, target: { kind: "current_project" }, part_ids: ["rules"] }),
      { code: "actions.forbidden" },
      `blueprintProvider.preview rejects ${label}`,
    );
  }
});

test("SPC-04/ONB-28/30: one adoption writes both memory layers and another project can keep the personal default it reused", async t => {
  const env = await openTestHome(t), one = await env.createProject("Writing"), two = await env.createProject("Research");
  const key = MEMORY_SETTING_KEYS.project;
  async function person(project: typeof one) {
    const caller = await env.host.localPersonContext(project.reference);
    return bindActionClient(env.host.actionClient(project.reference), () => caller);
  }
  const writing = await person(one), research = await person(two), title = { literal: "Remember editorial conventions" };
  async function read(client: BoundActionClient) {
    const [current] = (await client.invoke(memorySettingActions.read, { keys: [key] })).values;
    assert.ok(current?.state === "ok" && current.value && typeof current.value === "object" && !Array.isArray(current.value));
    return { current, value: current.value };
  }
  const initial = await read(writing);
  const personal = { ...initial.value, auto: true, plugins: [{ plugin_id: "notes", allowed: false, kinds: ["fact"] }] };
  const local = { ...initial.value, auto: false, plugins: [{ plugin_id: "writing", allowed: true, kinds: ["convention"] }] };
  async function adopt(client: BoundActionClient, id: string, both: boolean) {
    const { draft } = await client.invoke(blueprintActions.draftSave, { expected_revision: null, blueprint: {
      title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title }, parts: [
        { part_id: "base", layer: "personal", required: true, proposal: { kind: "setting", key, value: personal } },
        { part_id: "local", layer: "project", required: false, proposal: { kind: "setting", key, value: local } },
        { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
      steps: [{ step_id: "prepare", title, part_ids: ["base", "local", "note"] }],
      example_task: { title, input: title, step_ids: ["prepare"], result: { part_id: "note", location: title } },
    } });
    const part_ids = both ? ["base", "local"] : ["base"];
    const { preview_id } = await client.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids });
    return client.invoke(blueprintActions.apply, { preview_id, part_ids, request_id: id });
  }
  const first = await adopt(writing, "both-layers", true);
  assert.deepEqual(first.steps.map(step => step.state), ["applied", "applied"]);
  assert.deepEqual((await read(writing)).current.layers?.project, local);
  assert.deepEqual((await read(research)).value, personal);
  assert.ok((await writing.invoke(blueprintActions.read, { adoption_id: first.adoption_id })).apply_steps.every(step => step.state === "applied" && !step.current));
  const undone = await writing.invoke(blueprintActions.revert, { adoption_id: first.adoption_id, request_id: "undo-both" });
  assert.deepEqual(undone.undo.steps.map(step => step.state), ["restored", "restored"]);
  assert.equal((await read(writing)).current.source, "provider_default");
  assert.equal((await read(research)).current.source, "provider_default");

  // A real user edit lands after the personal write and before the project write of the same adoption.
  const normalClient = env.host.actionClient.bind(env.host);
  const manual = { ...initial.value, plugins: [{ plugin_id: "research", allowed: false, kinds: ["fact"] }] };
  const editProject = async () => writing.invoke(memorySettingActions.write, { key, layer: "project",
    expected_revision: (await read(writing)).current.revision, request_id: "manual-between-layers", change: { set: manual } });
  let injected = false;
  const interruption = t.mock.method(env.host, "actionClient", (...args: Parameters<typeof env.host.actionClient>): ReturnType<typeof env.host.actionClient> => {
    const client = normalClient(...args);
    return { ...client, async invoke(ctx: ActionCallContext, ref: ActionReference, input: unknown) {
      const answer = await client.invoke(ctx, ref, input);
      if (!injected && ref.capability_id === memorySettingActions.write.capability_id && (input as SettingsWriteInput).layer === "personal") {
        injected = true; await editProject();
      }
      return answer;
    } };
  });
  const interrupted = await adopt(writing, "between-layers", true);
  interruption.mock.restore();
  assert.equal(injected, true);
  assert.deepEqual(interrupted.steps.map(step => step.state), ["applied", "failed"]);
  assert.deepEqual((await read(writing)).current.layers?.project, manual);
  let lost = false;
  const droppedReply = t.mock.method(env.host, "actionClient", (...args: Parameters<typeof env.host.actionClient>): ReturnType<typeof env.host.actionClient> => {
    const client = normalClient(...args);
    return { ...client, async invoke(ctx: ActionCallContext, ref: ActionReference, input: unknown) {
      const answer = await client.invoke(ctx, ref, input);
      if (!lost && ref.capability_id === memorySettingActions.write.capability_id && (input as SettingsWriteInput).request_id.endsWith(":undo:base")) {
        lost = true; throw new Error("owner reply interrupted after commit");
      }
      return answer;
    } };
  });
  const undo = { adoption_id: interrupted.adoption_id, request_id: "undo-interrupted" };
  const pending = await writing.invoke(blueprintActions.revert, undo);
  droppedReply.mock.restore();
  assert.equal(lost, true);
  assert.equal(pending.undo.steps[0]?.state, "pending_verification");
  await writing.invoke(memorySettingActions.write, { key, layer: "project", expected_revision: (await read(writing)).current.revision,
    request_id: "later-project-edit", change: { inherit: true } });
  const afterManual = await read(writing);
  const replayed = await writing.invoke(blueprintActions.revert, undo);
  assert.equal(replayed.undo.steps[0]?.state, "restored");
  assert.deepEqual(await read(writing), afterManual, "lost undo replies replay the original full revision, preserving the intervening project edit");

  // An undo that never reached the owner may retry after another layer changed the full revision.
  const confirmed = await adopt(writing, "before-undo-dispatch", false);
  assert.equal(confirmed.steps[0]?.state, "applied");
  const beforeDispatch = t.mock.method(env.host, "actionClient", (...args: Parameters<typeof env.host.actionClient>) => {
    const client = normalClient(...args);
    return { ...client, async invoke(ctx: ActionCallContext, ref: ActionReference, input: unknown) {
      if (ref.capability_id === memorySettingActions.write.capability_id && (input as SettingsWriteInput).recovery)
        throw new Error("interrupted before the owner received the undo");
      return client.invoke(ctx, ref, input);
    } };
  });
  const resume = { adoption_id: confirmed.adoption_id, request_id: "resume-undo" };
  assert.equal((await writing.invoke(blueprintActions.revert, resume)).undo.steps[0]?.state, "pending_verification");
  beforeDispatch.mock.restore();
  await writing.invoke(memorySettingActions.write, { key, layer: "project", expected_revision: (await read(writing)).current.revision,
    request_id: "change-other-layer-during-undo", change: { set: manual } });
  // P1-06 / D6: another layer moving the full revision does not reject the untouched personal layer's recovery undo.
  assert.equal((await writing.invoke(blueprintActions.revert, resume)).undo.steps[0]?.state, "restored");
  const restored = await read(writing);
  assert.equal(restored.current.layers?.personal, undefined);
  assert.deepEqual(restored.current.layers?.project, manual);
  assert.equal((await writing.invoke(blueprintActions.remove, { ...resume, request_id: "remove-restored" })).undo.steps[0]?.state, "restored");
  assert.deepEqual(await read(writing), restored);
  await writing.invoke(memorySettingActions.write, { key, layer: "project", expected_revision: restored.current.revision,
    request_id: "clear-project-before-shared-adoption", change: { inherit: true } });

  const again = await adopt(writing, "both-again", true);
  const byOther = await adopt(research, "keep-personal", false);
  assert.deepEqual(byOther.steps[0], { part_id: "base", state: "applied", outcome: "reused" });
  const after = await writing.invoke(blueprintActions.remove, { adoption_id: again.adoption_id, request_id: "remove-both" });
  assert.deepEqual(after.undo.steps.find(step => step.part_id === "base"), { part_id: "base", state: "skipped", reason: "shared" });
  assert.equal(after.undo.steps.find(step => step.part_id === "local")?.state, "restored");
  assert.deepEqual((await read(writing)).value, personal);
  assert.deepEqual((await read(research)).value, personal);
});

for (const operation of ["revert", "remove"] as const)
test("SPC-07/ONB-28/30: " + operation + " keeps a shared personal Memory layer after an interrupted adoption and project edit", async t => {
  const env = await openTestHome(t);
  const project = await env.createProject("Writing"), other = await env.createProject("Research");
  const caller = await env.host.localPersonContext(project.reference), otherCaller = await env.host.localPersonContext(other.reference);
  const person = bindActionClient(env.host.actionClient(project.reference), () => caller);
  const elsewhere = bindActionClient(env.host.actionClient(other.reference), () => otherCaller);
  const key = MEMORY_SETTING_KEYS.project;
  const read = async (client = person) => {
    const [setting] = (await client.invoke(memorySettingActions.read, { keys: [key] })).values;
    assert.ok(setting?.state === "ok" && setting.value && typeof setting.value === "object" && !Array.isArray(setting.value));
    return { setting, value: setting.value };
  };
  const baseline = (await read()).value;
  const personal = { ...baseline, auto: true, plugins: [{ plugin_id: "notes", allowed: false, kinds: ["fact"] }] };
  const projectOverride = { ...baseline, auto: false, plugins: [{ plugin_id: "writing", allowed: true, kinds: ["convention"] }] };
  const memory: BlueprintPart = { part_id: "memory", layer: "personal", required: true, proposal: { kind: "setting", key, value: personal } };
  const wheel: BlueprintPart = { part_id: "wheel", layer: "personal", required: false, proposal: { kind: "setting", key: "shelf.drop_wheel", value: false } };
  async function prepare(name: string, settings: BlueprintPart[]) {
    const title = { literal: name }, part_ids = settings.map(part => part.part_id);
    const { draft } = await person.invoke(blueprintActions.draftSave, { expected_revision: null, blueprint: {
      title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
      parts: [...settings, { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
      steps: [{ step_id: "prepare", title, part_ids: [...part_ids, "note"] }],
      example_task: { title, input: title, step_ids: ["prepare"], result: { part_id: "note", location: title } },
    } });
    const preview = await person.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids });
    return { preview_id: preview.preview_id, part_ids, request_id: name };
  }
  const first = await prepare("First scene", [memory, wheel]);
  const controller = new AbortController();
  const originalClient = env.host.actionClient.bind(env.host);
  const interrupted = t.mock.method(env.host, "actionClient", (...args: Parameters<typeof env.host.actionClient>) => {
    const client = originalClient(...args);
    return { ...client, async invoke(ctx: ActionCallContext, ref: ActionReference, input: unknown) {
      const result = await client.invoke(ctx, ref, input);
      if (ref.capability_id === shelfManifest.settings_entries!.write.capability_id)
        controller.abort(new Error("interrupted after both owners committed"));
      return result;
    } };
  });
  try {
    const cancelled = bindActionClient(originalClient(project.reference), () => ({ ...caller, signal: controller.signal }));
    await assert.rejects(cancelled.invoke(blueprintActions.apply, first), { message: "interrupted after both owners committed" });
  } finally {
    interrupted.mock.restore();
  }
  assert.equal(controller.signal.aborted, true);
  const [record] = (await person.invoke(blueprintActions.library, { preview_id: first.preview_id })).adoptions;
  assert.ok(record);
  const target = { adoption_id: record.adoption_id };
  const { apply_steps } = await person.invoke(blueprintActions.read, target);
  assert.deepEqual(apply_steps.map(step => step.state), ["pending_verification", "pending_verification"]);
  const reused = await person.invoke(blueprintActions.apply, await prepare("Second scene", [memory]));
  assert.deepEqual(reused.steps, [{ part_id: "memory", state: "applied", outcome: "reused" }]);
  const { setting: before } = await read();
  assert.deepEqual(before.layers?.personal, personal);
  await person.invoke(memorySettingActions.write, { key, layer: "project", expected_revision: before.revision,
    request_id: "manual-project-override", change: { set: projectOverride } });
  const { setting: edited } = await read();
  assert.notEqual(edited.revision, before.revision);
  assert.ok(before.layer_revisions?.personal);
  assert.equal(edited.layer_revisions?.personal, before.layer_revisions.personal);
  assert.deepEqual((await read(elsewhere)).value, personal);
  await env.host.shelf!.ready();
  await env.host.shelf!.close();
  const invokeUndo = (requestId: string) => operation === "revert"
    ? person.invoke(blueprintActions.revert, { ...target, request_id: requestId })
    : person.invoke(blueprintActions.remove, { ...target, request_id: requestId });
  // P1-E2: while any pending_verification step still has an online owner (memory), undo must refuse until reconciled.
  await assert.rejects(
    invokeUndo("undo-before-reconcile"),
    (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "blueprints.step_conflict"),
  );
  // Reconcile via apply: online memory settles cleanly while offline wheel stays pending_verification.
  const reconciled = await person.invoke(blueprintActions.apply, first);
  assert.equal(reconciled.steps[0]?.state, "applied");
  assert.equal(reconciled.steps[1]?.state, "pending_verification");
  const result = await invokeUndo("undo-first");
  assert.deepEqual(result.undo.steps, [
    { part_id: "memory", state: "skipped", reason: "shared" },
    { ...apply_steps[1], current: "owner_unavailable" },
  ]);
  assert.deepEqual((await read()).setting, edited, "undo keeps both layer values and their versions");
  assert.deepEqual((await read(elsewhere)).value, personal);
});

test("B38 P1-E2/P1-E4/P2-5: missing apply receipt converges to detached instead of deadlocking, stale cross-project personal adoption does not block undo, and personal memory receipt survives project scope", async t => {
  const env = await openTestHome(t);
  const projectA = await env.createProject("Scene A");
  const projectB = await env.createProject("Scene B");
  const callerA = await env.host.localPersonContext(projectA.reference);
  await env.host.localPersonContext(projectB.reference);
  await env.host.localPersonContext();
  const clientA = bindActionClient(env.host.actionClient(projectA.reference), () => callerA);

  async function prepare(client: BoundActionClient, name: string, settings: BlueprintPart[]) {
    const title = { literal: name };
    const part_ids = settings.map(part => part.part_id);
    const { draft } = await client.invoke(blueprintActions.draftSave, {
      expected_revision: null,
      blueprint: {
        title,
        purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
        parts: [...settings, { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
        steps: [{ step_id: "prepare", title, part_ids: [...part_ids, "note"] }],
        example_task: { title, input: title, step_ids: ["prepare"], result: { part_id: "note", location: title } },
      },
    });
    const preview = await client.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids });
    return { preview_id: preview.preview_id, part_ids, request_id: name };
  }

  // 1. P1-E2: apply aborted BEFORE owner write leaves pending_verification with no receipt.
  //    Undo started while owner is offline and retried after owner returns converges to detached (no permanent deadlock).
  const wheelPart: BlueprintPart = { part_id: "wheel", layer: "personal", required: true, proposal: { kind: "setting", key: "shelf.drop_wheel", value: false } };
  const crashedApply = await prepare(clientA, "Crashed apply", [wheelPart]);
  const originalClient = env.host.actionClient.bind(env.host);
  const abortBeforeWrite = t.mock.method(env.host, "actionClient", (...args: Parameters<typeof env.host.actionClient>) => {
    const client = originalClient(...args);
    return {
      ...client,
      async invoke(ctx: ActionCallContext, ref: ActionReference, input: unknown) {
        if (ref.capability_id === shelfManifest.settings_entries!.write.capability_id) {
          throw new Error("simulated crash before owner write");
        }
        return client.invoke(ctx, ref, input);
      },
    };
  });
  let crashedAdoptionId = "";
  try {
    const applied = await clientA.invoke(blueprintActions.apply, crashedApply);
    crashedAdoptionId = applied.adoption_id;
    assert.equal(applied.steps[0]?.state, "pending_verification");
  } finally {
    abortBeforeWrite.mock.restore();
  }

  await env.host.shelf!.ready();
  await env.host.shelf!.close();
  const offlineUndo = await clientA.invoke(blueprintActions.revert, { adoption_id: crashedAdoptionId, request_id: "undo-crashed" });
  assert.equal(offlineUndo.undo.steps[0]?.state, "pending_verification");

  // Shelf is a fixed platform part (S-34, 113-4 ①): it comes back when the Host restarts on the same Home.
  await env.close();
  await env.host.close();
  const resumed = await openTestHome(t, { homeDirectory: env.home });
  await resumed.host.shelf!.ready();
  const resumedCallerA = await resumed.host.localPersonContext(projectA.reference);
  const resumedCallerB = await resumed.host.localPersonContext(projectB.reference);
  const resumedHomeCaller = await resumed.host.localPersonContext();
  const resumedClientA = bindActionClient(resumed.host.actionClient(projectA.reference), () => resumedCallerA);
  const resumedClientB = bindActionClient(resumed.host.actionClient(projectB.reference), () => resumedCallerB);
  const resumedHome = bindActionClient(resumed.host.homeActionClient(), () => resumedHomeCaller);
  const resumedUndo = await resumedClientA.invoke(blueprintActions.revert, { adoption_id: crashedAdoptionId, request_id: "undo-crashed" });
  assert.deepEqual(resumedUndo.undo.steps[0], { part_id: "wheel", state: "detached" });

  // 2. P1-E4: pure personal setting without layer_revisions (shelf.drop_wheel) adopted in Project A, then manually changed
  //    and re-adopted in Project B must NOT falsely treat stale Project A adoption as shared during Project B undo.
  const firstWheel = await resumedClientA.invoke(blueprintActions.apply, await prepare(resumedClientA, "Wheel A", [wheelPart]));
  assert.equal(firstWheel.steps[0]?.state, "applied");
  const shelfPrefs = shelfManifest.settings_entries!;
  const rawHome = resumed.host.homeActionClient();
  const readWheel = async () => (await rawHome.invoke(resumedHomeCaller, shelfPrefs.read, { keys: ["shelf.drop_wheel"] }) as { values: Array<{ revision: string; value?: unknown }> }).values[0]!;
  const revAfterA = (await readWheel()).revision;
  await rawHome.invoke(resumedHomeCaller, shelfPrefs.write, {
    key: "shelf.drop_wheel", layer: "personal", change: { set: true }, expected_revision: revAfterA, request_id: "manual-wheel-reset",
  });
  const secondWheel = await resumedClientB.invoke(blueprintActions.apply, await prepare(resumedClientB, "Wheel B", [wheelPart]));
  assert.equal(secondWheel.steps[0]?.state, "applied");
  const undoB = await resumedClientB.invoke(blueprintActions.revert, { adoption_id: secondWheel.adoption_id, request_id: "undo-wheel-b" });
  assert.equal(undoB.undo.steps[0]?.state, "restored", "stale Project A adoption must not falsely block Project B undo");
  assert.equal((await readWheel()).value, true);

  // 2b. P2-4: legacy SettingPlan JSON lacking `personal_only` (and without layer_revisions) stays fail-safe and retains cross-project shared protection,
  //     while an explicit `personal_only: true` plan without `applied_layer_revision` still detects the stale cross-project revision and restores.
  const legacyWheelA = await resumedClientA.invoke(blueprintActions.apply, await prepare(resumedClientA, "Legacy Wheel A", [wheelPart]));
  assert.equal(legacyWheelA.steps[0]?.state, "applied");
  await rawHome.invoke(resumedHomeCaller, shelfPrefs.write, {
    key: "shelf.drop_wheel", layer: "personal", change: { set: true }, expected_revision: (await readWheel()).revision, request_id: "manual-wheel-reset-2",
  });
  const legacyWheelB = await resumedClientB.invoke(blueprintActions.apply, await prepare(resumedClientB, "Legacy Wheel B", [wheelPart]));
  assert.equal(legacyWheelB.steps[0]?.state, "applied");
  {
    const db = new DatabaseSync(homeSqlitePath(env.home, "home"));
    try {
      // Simulate legacy stored SettingPlan JSON written before `personal_only` and without `applied_layer_revision`.
      db.prepare("UPDATE adoption_steps SET plan_json = json_remove(plan_json, '$.personal_only', '$.applied_layer_revision') WHERE plan_json IS NOT NULL").run();
    } finally {
      db.close();
    }
  }
  const undoLegacyB = await resumedClientB.invoke(blueprintActions.revert, { adoption_id: legacyWheelB.adoption_id, request_id: "undo-legacy-wheel-b" });
  assert.deepEqual(
    undoLegacyB.undo.steps[0],
    { part_id: "wheel", state: "skipped", reason: "shared" },
    "legacy SettingPlan without personal_only must default to conservative shared protection (fail-safe)",
  );

  // 3. P2-5: personal-layer memory write from Project A stores its receipt under personal profileKey, so replay from Home sees the exact receipt.
  const personalKey = MEMORY_SETTING_KEYS.personal;
  const beforePersonal = (await resumedHome.invoke(memorySettingActions.read, { keys: [personalKey] })).values[0]!;
  assert.equal(beforePersonal.state, "ok");
  const writeReq: SettingsWriteInput = {
    key: personalKey,
    layer: "personal",
    expected_revision: beforePersonal.revision,
    request_id: "personal-receipt-cross-scope",
    change: { set: { ...(beforePersonal.value as Record<string, unknown>), auto: true } },
  };
  const writtenInProject = await resumedClientA.invoke(memorySettingActions.write, writeReq);
  const replayedFromHome = await resumedHome.invoke(memorySettingActions.write, writeReq);
  assert.deepEqual(replayedFromHome, writtenInProject, "personal-layer receipt is keyed under personal profile and replayed identically from Home");
});
