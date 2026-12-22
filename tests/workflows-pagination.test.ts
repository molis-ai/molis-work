import { emptyFixedVersions } from "./fixtures/published-object.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext, ActionView, WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createIsolatedPluginHarness, IsolatedHostBoundaryError, type IsolatedActionStub } from "@molis-ai/molis-work-test-kit";
import {
  WORKFLOWS_PLUGIN_ID,
  createWorkflowContentPorts,
  createWorkflowsActionHandlers,
  workflowsActions as w,
  type WorkflowsStore,
} from "@molis-ai/molis-work-plugin-workflows";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { noWorkflowModel, workflowChoices } from "./fixtures/workflows-actions.js";

type ActionStepPage = Awaited<ReturnType<typeof invokeActionSteps>>;
type JudgmentPage = Awaited<ReturnType<typeof invokeJudgments>>;
declare function invokeActionSteps(): Promise<typeof w.actionSteps extends ActionDefinition<infer _I, infer O> ? O : never>;
declare function invokeJudgments(): Promise<typeof w.judgments extends ActionDefinition<infer _I, infer O> ? O : never>;

const PROJECT = "isolated-workflows-pagination";

function callerContext(): ActionExecutionContext {
  const controller = new AbortController();
  return {
    actor_id: "isolated-user",
    project_id: PROJECT,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["workflows:read", "workflows:write"],
    signal: controller.signal,
    execution_signal: controller.signal,
    beforeEffect: async () => {},
  };
}

function viewOf(definition: ActionDefinition, providerId: string, providerTitle: string): ActionView {
  return {
    capability_id: definition.capability_id,
    provider_id: providerId,
    operation: definition.operation,
    provider: { provider_id: providerId, title: providerTitle, kind: "plugin", project_id: PROJECT },
    action: definition.action,
    availability: { available: true },
  } as ActionView;
}

function stationStubs(getItems: () => WorkflowStartItem[]): IsolatedActionStub[] {
  const providerId = "stub-notes-plugin";
  const make = (role: "list" | "read" | "receive" | "create", operation: "query" | "command"): ActionView => viewOf({
    capability_id: `stub.notes.${role}`,
    operation,
    action: {
      title: `Notes ${role}`,
      description: `Stub notes ${role}`,
      kind: operation === "query" ? "query" : "operation",
      effect: operation === "query" ? "read" : "local_write",
      scope: "project",
      audiences: ["user", "workflow", "plugin"],
      permissions: [],
      subject_kinds: [],
      workflow_content: { protocol: 1, id: "stub-notes", title: "Notes", icon: "file-text", role },
      input_schema: { type: "object", properties: {} },
      output_schema: { type: "object", properties: {} },
    },
  }, providerId, "Notes");

  return [
    { view: make("list", "query"), invoke: () => ({ items: getItems(), next_cursor: null }) },
    { view: make("read", "query"), invoke: () => ({ title: "", body: "" }) },
    { view: make("receive", "command"), invoke: () => ({ item_id: "x", title: "x" }) },
    { view: make("create", "command"), invoke: () => ({ item_id: "blank", title: "blank" }) },
  ];
}

test("a saved station refuses a replacement action or provider, and reports the missing role in the current language", async () => {
  const ports = (stubs: IsolatedActionStub[]) => createWorkflowContentPorts(
    createIsolatedPluginHarness({ defaultCaller: callerContext(), stubs }).boundActions,
  );
  const station = { plugin: "stub-notes", station_id: "step" };
  const original = stationStubs(() => []);
  const saved = await ports(original).resolveStation(station);
  assert.equal(saved.content?.provider_id, "stub-notes-plugin");
  assert.equal(saved.content?.actions.read?.capability_id, "stub.notes.read");
  const changedAction = ports(original.map(stub => stub.view.action.workflow_content?.role === "read"
    ? { ...stub, view: { ...stub.view, capability_id: "stub.notes.read-new" } } : stub));
  assert.equal((await changedAction.resolveStation(station)).content?.actions.read?.capability_id, "stub.notes.read-new");
  const provider_id = "other-notes-plugin";
  const changedProvider = ports(original.map(stub => ({ ...stub, view: { ...stub.view, provider_id,
    provider: { ...stub.view.provider, provider_id } } })));
  assert.equal((await changedProvider.resolveStation(station)).content?.provider_id, provider_id);

  await assert.rejects(changedProvider.resolveStation(saved), { code: "workflows.unavailable", text_key: "workflows.content-client.saved-role-unavailable" });

  for (const locale of ["zh", "en", "ja"]) {
    const packs = [shippedPagePack("workflows", locale)];
    const words = pageTextForPacks(locale, packs), restore = installTextForTest({ locale, packs });
    try {
      await assert.rejects(changedAction.resolveStation(saved), {
        code: "workflows.unavailable",
        text_key: "workflows.content-client.saved-role-unavailable",
        text_args: { role: words("workflows.content-client.role-read") },
      });
    } finally { restore(); }
  }
});

function stepStub(id: string, title: string, providerId: string, providerTitle: string, effect: "local_write" | "destructive" = "local_write"): IsolatedActionStub {
  return {
    view: viewOf({
      capability_id: id,
      operation: "command",
      action: {
        title,
        description: `Step ${title}`,
        kind: "operation",
        effect,
        scope: "project",
        audiences: ["user", "workflow", "plugin"],
        permissions: [],
        subject_kinds: [],
        input_schema: { type: "object", properties: { title: { type: "string", title: "Title" } }, required: ["title"] },
        output_schema: { type: "object", properties: { ok: { type: "boolean" } } },
      },
    }, providerId, providerTitle),
    invoke: () => ({ ok: true }),
  };
}

function judgmentStub(id: string, title: string, choices: string[]): IsolatedActionStub {
  return {
    view: viewOf({
      capability_id: id,
      operation: "command",
      action: {
        title,
        description: `Rule ${title}`,
        kind: "judgment",
        effect: "local_write",
        scope: "project",
        audiences: ["user", "workflow", "plugin"],
        permissions: [],
        subject_kinds: [],
        input_schema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] },
        output_schema: { type: "object", properties: { data: { type: "object", properties: { choice: { type: ["string", "null"], enum: [...choices, null] } } } } },
      },
    }, "stub-functions", "Rules"),
    invoke: () => ({ status: "ok", function_key: id, data: { choice: choices[0] ?? null }, confidence: 0.9 }),
  };
}

function mountWorkflows(options: {
  getItems?: () => WorkflowStartItem[];
  getDynamicViews?: () => readonly ActionView[];
}) {
  const unusedStore = {} as WorkflowsStore;
  const stubs = stationStubs(options.getItems ?? (() => []));
  const workflowsViews = [w.stationItems, w.actionSteps, w.judgments].map(def => viewOf(def, WORKFLOWS_PLUGIN_ID, "Workflows"));
  const handlers = new Map<string, (caller: ActionExecutionContext, input: unknown) => Promise<unknown>>();

  const harness = createIsolatedPluginHarness({
    defaultCaller: callerContext() as unknown as ActionCallContext,
    plugins: [{
      id: WORKFLOWS_PLUGIN_ID,
      actions: workflowsViews,
      invoke: async (reference, input, caller, runtime) => {
        if (!handlers.size) {
          const allViews = async () => [...await runtime.actions.discover(), ...(options.getDynamicViews?.() ?? [])];
          const bindings = createWorkflowsActionHandlers(PROJECT, {
            ...ownPartitionStores(run => run(unusedStore)), fixedVersions: emptyFixedVersions,
            content: () => createWorkflowContentPorts(runtime.actions),
            actions: () => ({
              discover: allViews,
              invoke: (ref, args) => runtime.actions.invoke(ref as unknown as ActionDefinition<unknown, unknown>, args),
              check: async () => {},
            }),
            textModel: () => noWorkflowModel,
          });
          for (const binding of bindings) {
            handlers.set(binding.capability_id, binding.handle as (c: ActionExecutionContext, i: unknown) => Promise<unknown>);
          }
        }
        const handle = handlers.get(reference.capability_id);
        assert.ok(handle, `missing handler for ${reference.capability_id}`);
        return await handle(caller as unknown as ActionExecutionContext, input);
      },
    }],
    stubs,
  });
  return harness;
}

test("workflows.stations.items cursor-paginates deterministically, preserves can_start_blank, and survives deleted boundary rows", async () => {
  let items: WorkflowStartItem[] = [
    { item_id: "id-5", title: "Echo", caption: "", at: "2026-12-06T00:00:05Z" },
    { item_id: "id-2", title: "Bravo", caption: "", at: "2026-12-06T00:00:02Z" },
    { item_id: "id-1", title: "Alpha", caption: "", at: "2026-12-06T00:00:01Z" },
    { item_id: "id-4", title: "Bravo", caption: "", at: "2026-12-06T00:00:04Z" },
    { item_id: "id-3", title: "Charlie", caption: "", at: "2026-12-06T00:00:03Z" },
  ];
  const harness = mountWorkflows({ getItems: () => items });
  assert.deepEqual(harness.mountedPluginIds, [WORKFLOWS_PLUGIN_ID]);

  // Multi-page traversal with page_size=2 yields sorted [title, item_id] order across 3 pages.
  const pages: Array<Page<WorkflowStartItem> & { can_start_blank: boolean }> = [];
  const collected = await workflowChoices(async cursor => {
    const page = await harness.boundActions.invoke(w.stationItems, { plugin: "stub-notes", cursor, page_size: 2 });
    pages.push(page);
    return page;
  });
  assert.equal(pages.length, 3);
  assert.deepEqual(pages.map(p => p.items.length), [2, 2, 1]);
  assert.ok(pages.every(p => p.can_start_blank === true));
  assert.equal(pages[2]!.next_cursor, null);
  assert.deepEqual(collected.map(row => `${row.title}:${row.item_id}`), [
    "Alpha:id-1", "Bravo:id-2", "Bravo:id-4", "Charlie:id-3", "Echo:id-5",
  ]);

  // Deleting the boundary item (Bravo:id-2) before requesting page 2 still continues cleanly at Bravo:id-4.
  const firstPage = await harness.boundActions.invoke(w.stationItems, { plugin: "stub-notes", page_size: 2 });
  assert.ok(firstPage.next_cursor);
  items = items.filter(row => row.item_id !== "id-2");
  const secondPage = await harness.boundActions.invoke(w.stationItems, { plugin: "stub-notes", cursor: firstPage.next_cursor, page_size: 2 });
  assert.deepEqual(secondPage.items.map(row => row.item_id), ["id-4", "id-3"]);

  // Invalid cursors & page_size fail cleanly with workflows.invalid.
  for (const badCursor of ["not-json", "", "[]", '["only-one"]', '[123, "id-1"]', '{"a":1}']) {
    await assert.rejects(
      harness.boundActions.invoke(w.stationItems, { plugin: "stub-notes", cursor: badCursor }),
      { code: "workflows.invalid", text_key: "common.error.invalid" },
      `bad cursor ${badCursor}`,
    );
  }
  await assert.rejects(
    harness.boundActions.invoke(w.stationItems, { plugin: "stub-notes", page_size: 0 }),
    { code: "actions.input_invalid", text_key: "common.error.invalid" },
  );

  // Unmounted sibling actions stay physically blocked by the isolated harness.
  await assert.rejects(
    () => harness.actions.invoke(callerContext() as unknown as ActionCallContext, { capability_id: "unmounted.other.list" }, {}),
    (error: unknown) => error instanceof IsolatedHostBoundaryError && error.code === "ISOLATED_HOST_CROSS_PLUGIN_DENIED",
  );
});

test("step and rule pickers show shared or workflow words without a provider's diagnostic", async () => {
  const step = stepStub("stub.step.draft", "Draft", "prov-a", "Group A").view;
  const rule = judgmentStub("functions.rule.review", "Review", ["go", "stop"]).view;
  const harness = mountWorkflows({ getDynamicViews: () => [
    { ...step, availability: noWorkflowModel },
    { ...rule, availability: { available: false, code: "fixture.unavailable", reason: "Rule not registered", text_key: "fixture.error.private" } },
  ] });
  const packs = [shippedPagePack("workbench", "ja"), shippedPagePack("workflows", "ja")];
  const words = pageTextForPacks("ja", packs);
  const restore = installTextForTest({ locale: "ja", packs });
  try {
    assert.equal((await harness.boundActions.invoke(w.actionSteps, {})).items[0]!.reason, words(noWorkflowModel.text_key));
    assert.equal((await harness.boundActions.invoke(w.judgments, {})).items[0]!.reason, words("workflows.ready.rule-unavailable"));
  } finally { restore(); }
});

test("workflows.steps.actions and workflows.judgments.list cursor-paginate and survive deleted boundary choices", async () => {
  let stepViews: ActionView[] = [
    stepStub("stub.step.delta", "Delta", "prov-a", "Group A").view,
    stepStub("stub.step.alpha", "Alpha", "prov-a", "Group A").view,
    stepStub("stub.step.erase", "Erase", "prov-a", "Group A", "destructive").view,
    stepStub("stub.step.charlie", "Charlie", "prov-b", "Group B").view,
    stepStub("stub.step.bravo", "Bravo", "prov-b", "Group B").view,
    stepStub("stub.step.echo", "Echo", "prov-b", "Group B").view,
  ];
  let ruleViews: ActionView[] = [
    judgmentStub("functions.rule.r5", "Rule E", ["yes", "no"]).view,
    judgmentStub("functions.rule.r2", "Rule B", ["pass", "hold"]).view,
    judgmentStub("functions.rule.r1", "Rule A", ["go", "stop"]).view,
    judgmentStub("functions.rule.r4", "Rule D", ["ok", "skip"]).view,
    judgmentStub("functions.rule.r3", "Rule C", ["a", "b"]).view,
  ];
  const harness = mountWorkflows({ getDynamicViews: () => [...stepViews, ...ruleViews] });

  // Action steps: destructive action is excluded; 5 remaining steps span 3 pages at page_size=2 with `fields` on every page.
  const stepPages: ActionStepPage[] = [];
  const allSteps = await workflowChoices(async cursor => {
    const page = await harness.boundActions.invoke(w.actionSteps, { cursor, page_size: 2 });
    stepPages.push(page);
    return page;
  });
  assert.equal(stepPages.length, 3);
  assert.deepEqual(stepPages.map(p => p.items.length), [2, 2, 1]);
  assert.ok(stepPages.every(p => p.fields.includes("title") && p.fields.includes("body")));
  assert.deepEqual(allSteps.map(s => s.title), ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]);

  // Deleting boundary action "Bravo" before fetching page 2 resumes cleanly at "Charlie".
  const firstStepPage = await harness.boundActions.invoke(w.actionSteps, { page_size: 2 });
  assert.ok(firstStepPage.next_cursor);
  stepViews = stepViews.filter(v => v.capability_id !== "stub.step.bravo");
  const nextStepPage = await harness.boundActions.invoke(w.actionSteps, { cursor: firstStepPage.next_cursor, page_size: 2 });
  assert.deepEqual(nextStepPage.items.map(s => s.title), ["Charlie", "Delta"]);

  // Judgment rules: 5 rules span 3 pages at page_size=2.
  const rulePages: JudgmentPage[] = [];
  const allRules = await workflowChoices(async cursor => {
    const page = await harness.boundActions.invoke(w.judgments, { cursor, page_size: 2 });
    rulePages.push(page);
    return page;
  });
  assert.equal(rulePages.length, 3);
  assert.deepEqual(rulePages.map(p => p.items.length), [2, 2, 1]);
  assert.deepEqual(allRules.map(r => r.title), ["Rule A", "Rule B", "Rule C", "Rule D", "Rule E"]);

  // Deleting boundary rule "Rule B" before fetching page 2 resumes cleanly at "Rule C".
  const firstRulePage = await harness.boundActions.invoke(w.judgments, { page_size: 2 });
  assert.ok(firstRulePage.next_cursor);
  ruleViews = ruleViews.filter(v => v.capability_id !== "functions.rule.r2");
  const nextRulePage = await harness.boundActions.invoke(w.judgments, { cursor: firstRulePage.next_cursor, page_size: 2 });
  assert.deepEqual(nextRulePage.items.map(r => r.title), ["Rule C", "Rule D"]);

  // Invalid cursors rejected cleanly on both actionSteps and judgments.
  for (const bad of ["{", '["a","b"]', '["Alpha","prov-a","stub.step.alpha","not-a-number"]']) {
    await assert.rejects(harness.boundActions.invoke(w.actionSteps, { cursor: bad }), { code: "workflows.invalid", text_key: "common.error.invalid" });
    await assert.rejects(harness.boundActions.invoke(w.judgments, { cursor: bad }), { code: "workflows.invalid", text_key: "common.error.invalid" });
  }
});
