import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, bindActionHandler, defineSelfRunningAction, type ActionCallContext, type ActionHandlerBinding, type SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { automaticActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { readAutomatic, stopAutomatic } from "@molis-ai/molis-work-service-mainline";
import { mainlineProvider } from "../apps/local-host/dist/mainline-actions.js";

const PROJECT = "project-1", person: ActionCallContext = { actor_id: "person", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "notes:write"] };
const row = (id: string, change: Partial<SelfRunning> = {}): SelfRunning => ({ id, title: id, when: { every_minutes: 30 }, next_at: "2026-12-25T01:00:00.000Z", state: "on", open: { kind: "item", surface: "notes", id, title: id, label: "Notes" }, ...change });

/** Plugins that each say what they run by themselves, under one action service, as any plugin nobody has heard of would. */
function world(owners: Record<string, () => SelfRunning[]>) {
  const service = new ActionService(), stopped: string[] = [];
  const stop = createActionDefinition<{ id: string }, { ok: true }>("notes.stop", "local_write", { title: "Stop", description: "Stop", scope: "project", audiences: ["user", "agent"], permissions: ["notes:write"], subject_kinds: [],
    input_schema: objectSchema({ id: { type: "string" } }), output_schema: objectSchema({ ok: { const: true } }) });
  for (const [name, items] of Object.entries(owners)) {
    const running = defineSelfRunningAction(`${name}.running`, name, ["notes:read"]);
    service.registerProvider({ provider: { provider_id: name, plugin_id: name, title: name, kind: "plugin", project_id: PROJECT, icon: "rss" }, definitions: [running, stop],
      handlers: [bindActionHandler(running, () => ({ items: items() })), bindActionHandler(stop, ({ id }) => { stopped.push(`${name}/${id}`); return { ok: true as const }; })] as ActionHandlerBinding[] });
  }
  return { service, stopped };
}
const stopOf = (id: string, provider_id?: string): SelfRunning["stop"] => ({ action: { capability_id: "notes.stop", ...(provider_id ? { provider_id } : {}) }, input: { id } });

test("R-46 what runs by itself is one list from everyone who says so: what waits for the person first, then the soonest, then what watches, then what is off", async () => {
  const { service } = world({ alpha: () => [row("late", { next_at: "2026-12-26T01:00:00.000Z" }), row("off", { state: "off", next_at: null })], beta: () => [row("watch", { when: { watches: "报名表" }, next_at: null }), row("ask", { state: "waiting" }), row("soon")] });
  const read = await readAutomatic(person, service, "2026-12-25T00:00:00.000Z");
  assert.deepEqual([read.items.map(item => `${item.source.provider_id}/${item.id}`), read.issues, read.held_until], [["beta/ask", "beta/soon", "alpha/late", "beta/watch", "alpha/off"], [], "2026-12-25T00:00:00.000Z"]);
  assert.deepEqual(read.items[0]!.origin, { title: "beta", plugin_id: "beta", icon: "rss" });
  const named = await readAutomatic(person, service, null, views => new Map(views.map(view => [view, `名字 ${view.provider.title}`])));
  assert.equal(named.items[0]!.origin.title, "名字 beta");
});

test("R-46 while everything is held back a row says the time it really comes next: a repeat passes over what is in between, the rest waits until then", async () => {
  const rule = { rule: { unit: "day", every: 1 }, start: "2026-12-01", time: "06:00", time_zone: "UTC" } as const, held = "2026-12-25T08:00:00.000Z";
  const { service } = world({ alpha: () => [row("rule", { when: { rule }, next_at: "2026-12-25T06:00:00.000Z" }), row("once", { when: { at: "2026-12-25T07:00:00.000Z" }, next_at: "2026-12-25T07:00:00.000Z" }), row("later", { next_at: "2026-12-25T09:00:00.000Z" }), row("watch", { when: { watches: "x" }, next_at: null })] });
  const next = async (until: string | null) => Object.fromEntries((await readAutomatic(person, service, until)).items.map(item => [item.id, item.next_at]));
  assert.deepEqual(await next(held), { once: held, later: "2026-12-25T09:00:00.000Z", rule: "2026-12-26T06:00:00.000Z", watch: null });
  assert.deepEqual(await next(null), { rule: "2026-12-25T06:00:00.000Z", once: "2026-12-25T07:00:00.000Z", later: "2026-12-25T09:00:00.000Z", watch: null });
});

test("R-46 one source that cannot be read is named and the others are listed all the same", async () => {
  const { service } = world({ alpha: () => { throw new ActionError("actions.unavailable", "down", { text_key: "common.error.unavailable" }); }, beta: () => [row("kept")] });
  const read = await readAutomatic(person, service, null);
  assert.deepEqual([read.items.map(item => item.id), read.issues.map(issue => [issue.title, issue.code])], [["kept"], [["alpha", "actions.unavailable"]]]);
  assert.deepEqual((await readAutomatic({ ...person, permissions: [] }, service, null)).items, [], "what the caller may not read is not in it");
});

test("R-46 stopping asks the owner again and runs only the stop it still offers, as the caller and with nobody else's action", async () => {
  let items = [row("one", { stop: stopOf("one") }), row("none"), row("foreign", { stop: stopOf("foreign", "beta") })];
  const { service, stopped } = world({ alpha: () => items, beta: () => [] }), source = { capability_id: "alpha.running", provider_id: "alpha" };
  assert.deepEqual(await stopAutomatic(person, service, { source, id: "one" }), { stopped: true });
  assert.deepEqual(stopped, ["alpha/one"]);
  for (const id of ["none", "foreign", "gone"]) await assert.rejects(stopAutomatic(person, service, { source, id }), { code: "mainline.task_changed" });
  await assert.rejects(stopAutomatic({ ...person, permissions: ["notes:read"] }, service, { source, id: "one" }), { code: "actions.forbidden" });
  await assert.rejects(stopAutomatic(person, service, { source: { capability_id: "alpha.other", provider_id: "alpha" }, id: "one" }), { code: "mainline.source_changed" });
  items = [];
  await assert.rejects(stopAutomatic(person, service, { source, id: "one" }), { code: "mainline.task_changed" });
  assert.deepEqual(stopped, ["alpha/one"]);
});

test("R-46 a paused interval resumes on its own tick, even with a non-UTC first time", async () => {
  const { service } = world({ owner: () => [row("shifted", { next_at: "2026-12-25T13:10:00+08:00" }), row("exact", { next_at: "2026-12-25T06:00:00.000Z" })] });
  const read = await readAutomatic(person, service, "2026-12-25T08:00:00.000Z");
  assert.deepEqual(read.items.map(item => [item.id, item.next_at]), [["exact", "2026-12-25T08:00:00.000Z"], ["shifted", "2026-12-25T08:10:00.000Z"]]);
});

test("automatic times with offset and UTC timestamps sort by the instant the person will see", async () => {
  const { service } = world({ owner: () => [row("utc", { next_at: "2026-12-25T06:00:00Z" }), row("early", { next_at: "2026-12-25T13:10:00+08:00" })] });
  assert.deepEqual((await readAutomatic(person, service, null)).items.map(item => item.id), ["early", "utc"]);
});

test("C-11 automatic.hold allows only the person directly or a person-initiated workflow delegation, rejecting judgment_use and unauthorized callers", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-auto-hold-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = new ActionService(undefined, { pluginPermits: () => true });
  service.registerProvider(mainlineProvider(() => service, { homeDirectory: home, declarations: async () => [] }));
  const holdCaller = (more: Partial<ActionCallContext> = {}): ActionCallContext => ({ ...person, permissions: ["mainline:control"], ...more });
  // The provider reads the real clock and refuses a hold that is already over, so the time stays ahead of it.
  const until = new Date(Date.now() + 3_600_000).toISOString();
  assert.deepEqual(await service.invoke(holdCaller(), automaticActions.hold, { until }), { held_until: until }, "direct human may hold");
  assert.deepEqual(
    await service.invoke(holdCaller({ audience: "workflow", delegated_by: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", delegated_audience: "user" }), automaticActions.hold, { until: null }),
    { held_until: null },
    "plugin delegating the person's own call (e.g. Schedule's page) may hold and release",
  );
  const refused: ReadonlyArray<readonly [string, Partial<ActionCallContext>]> = [
    ["direct human with judgment_use", { judgment_use: { use_id: "j1" } }],
    ["delegated workflow with judgment_use", { audience: "workflow", delegated_by: "p1", delegated_audience: "user", judgment_use: { use_id: "j1" } }],
    ["bare workflow without delegated_by", { audience: "workflow" }],
    ["delegated workflow from agent", { audience: "workflow", delegated_by: "p1", delegated_audience: "agent" }],
    ["delegated workflow from plugin", { audience: "workflow", delegated_by: "p1", delegated_audience: "plugin" }],
    ["delegated workflow from mcp", { audience: "workflow", delegated_by: "p1", delegated_audience: "mcp" }],
    ["workflow principal even when delegated", { audience: "workflow", principal: { kind: "workflow", workflow_id: "w1" }, delegated_by: "p1", delegated_audience: "user" }],
    ["plugin principal even when delegated", { audience: "workflow", principal: { kind: "plugin", plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9" }, delegated_by: "p1", delegated_audience: "user" }],
    ["assistant principal on workflow", { audience: "workflow", principal: { kind: "assistant" }, delegated_by: "p1", delegated_audience: "user" }],
    ["system principal on workflow", { audience: "workflow", principal: { kind: "system" }, delegated_by: "p1", delegated_audience: "user" }],
    ["user audience carrying delegated_by", { delegated_by: "p1" }],
  ];
  for (const [why, more] of refused) {
    await assert.rejects(service.invoke(holdCaller(more), automaticActions.hold, { until }), { code: "actions.person_required" }, why);
  }
  await assert.rejects(
    service.invoke(holdCaller({ audience: "agent", principal: { kind: "assistant" } }), automaticActions.hold, { until }),
    { code: "actions.forbidden" },
    "agent audience refused",
  );
});
