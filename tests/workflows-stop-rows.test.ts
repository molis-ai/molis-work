import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workflowsActions as actions, type RunStep, type RunView } from "@molis-ai/molis-work-plugin-workflows";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { memoryWorkflowsStore, workflowsTestService } from "./fixtures/workflows-actions.js";

test("WFPRV-03: the person's list can distinguish changes and unanswered sends, including after stopping", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("workflows") }));
  const person: ActionCallContext = { project_id: "project", actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["workflows:read", "workflows:write"] };
  const store = memoryWorkflowsStore(), { service } = workflowsTestService(store, "project", () => person);
  t.after(() => store.close());
  const step_id = "step-work", action = { capability_id: "desk.write", provider_id: "platform" }, at = "2026-12-01T08:00:00Z";
  const each = { type: "each", step_id: "step-each", uses: [], steps: [{ type: "ability", step_id, action, title: "Write", group: "Desk", input: {} }] } as const;
  const begun = store.beginRun(store.create({ title: "Write", steps: [each] }));
  const run = store.saveRun(begun, { ...begun, state: "waiting", steps: [{ step_id: each.step_id, state: "waiting" }] });
  const send = { action, input: { text: "Draft" }, version: 1 };
  const row = (id: string, state: "done" | "waiting" | "checking", detail: Partial<RunStep>) => ({
    id, title: id, state, value: {}, updated_at: at, steps: [{ step_id, state, ...detail }],
  });
  store.addItems(run, each, [row("write", "done", { changed: true, output: "full result" }), row("undo", "done", { changed: true, undone_at: at }),
    row("sent", "done", { changed: true, sent: true }), row("pending", "checking", { send, attempted_at: at, changed: true }), row("draft", "waiting", { send })]);
  const read = (caller: ActionCallContext) => service.invoke(caller, actions.run, { id: run.run_id }) as Promise<RunView>;
  const visible = (await read(person)).items[each.step_id]!;
  assert.deepEqual(visible.map(one => [one.id, !!one.changed, !!one.sending, one.letter]), [
    ["write", true, false, undefined], ["undo", false, false, undefined], ["sent", false, false, "sent"],
    ["pending", false, true, undefined], ["draft", false, false, undefined],
  ]);
  assert.deepEqual(visible[0]!.steps, [{ step_id, state: "done" }], "the short row does not include the full result");
  const other = (await read({ ...person, audience: "agent", principal: { kind: "assistant" } })).items[each.step_id]!;
  assert.ok(other.every(one => !one.changed && !one.changing && !one.sending));
  await service.invoke(person, actions.stop, { id: run.run_id });
  const after = await read(person);
  assert.equal(after.run.state, "stopped");
  assert.equal(after.items[each.step_id]![3]!.sending, true);
  assert.equal(store.item(run.run_id, each.step_id, "pending").state, "checking");
  assert.equal(store.item(run.run_id, each.step_id, "draft").state, "stopped");
});

for (const audience of ["user", "agent", "mcp"] as const) test(`WFPRV-03: undo returns the same item summary as reading the run (${audience})`, async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("workflows") }));
  const caller: ActionCallContext = { project_id: "project", actor_id: audience, audience, permissions: ["workflows:read", "workflows:write"],
    principal: audience === "user" ? { kind: "human", entry: "workbench" } : audience === "agent" ? { kind: "assistant" } : { kind: "mcp_client", client_id: audience } };
  const store = memoryWorkflowsStore(), { service } = workflowsTestService(store, "project", () => caller);
  t.after(() => store.close());
  const removed: string[] = [], back = createActionDefinition<{ id: string }, { ok: boolean }>("desk.remove", "local_write", {
    title: "Remove", description: "Remove a row", scope: "project", audiences: ["workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent",
    input_schema: objectSchema({ id: { type: "string" } }), output_schema: objectSchema({ ok: { type: "boolean" } }),
  });
  service.registerProvider({ provider: { provider_id: "desk", title: "Desk", kind: "system" }, definitions: [back],
    handlers: [bindActionHandler(back, async ({ id }) => { removed.push(id); return { ok: true }; })] });
  const step_id = "step-add", action = { provider_id: "desk", capability_id: "desk.add" };
  const each = { type: "each", step_id: "step-each", uses: [], steps: [{ type: "ability", step_id, action, title: "Add", group: "Desk", input: {} }] } as const;
  const begun = store.beginRun(store.create({ title: "Write", steps: [each] }));
  const run = store.saveRun(begun, { ...begun, state: "done", steps: [{ step_id: each.step_id, state: "done" }] });
  store.addItems(run, each, ["first", "second"].map(id => ({
    id, title: id, state: "done", value: {}, updated_at: run.updated_at, steps: [{ step_id, state: "done", changed: true,
      undo: { reference: { provider_id: "desk", capability_id: back.capability_id }, input: { id } } }],
  })));
  const id = run.run_id, receipt = await service.invoke(caller, actions.undoStep, { id, step: step_id, item: "first" }) as RunView;
  assert.deepEqual(removed, ["first"]);
  assert.ok(store.item(id, each.step_id, "first").steps[0]!.undone_at);
  const read = await service.invoke(caller, actions.run, { id }) as RunView;
  assert.deepEqual(read.items[each.step_id]!.map(one => !!one.changed), [false, audience === "user"]);
  assert.deepEqual(receipt.items, read.items);
});
