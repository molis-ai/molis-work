import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginContribution, PluginNotificationPost, PluginNotificationSettle, PluginSqlValue, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { assistantScheduledActions, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { createSchedulePlugin, SCHEDULE_DATABASE, SCHEDULE_PLUGIN_ID, scheduleActions, scheduledOperationActions, scheduleManifest, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { DueTimer, openDueRegistry } from "@molis-ai/molis-work-service-scheduler";

export const PROJECT = "bench-project", OWNER = "c0e291ad-8f48-464e-b0b8-d86e558306a8";
export const weekly = (weekdays: number[], time = "09:00", start = "2026-12-01"): RecurrenceTiming => ({ rule: { unit: "week", every: 1, weekdays }, start, time, time_zone: "Asia/Shanghai" });
export const daily = (time = "23:00", start = "2026-12-01"): RecurrenceTiming => ({ rule: { unit: "day", every: 1 }, start, time, time_zone: "Asia/Shanghai" });

/**
 * Schedule as the Host starts it, with the platform's own due registry and timer under it and stand-ins for what it asks of others: the
 * Assistant (`works`), another plugin's action (`operation`) and what the person is told (`told`). The clock is the test's.
 */
export async function scheduleBench(t: TestContext, startAt = "2026-12-14T02:00:00.000Z") {
  const home = mkdtempSync(join(tmpdir(), "schedule-bench-")), db = new DatabaseSync(":memory:"), clock = { now: Date.parse(startAt) };
  db.exec(SCHEDULE_DATABASE.schema);
  const due = openDueRegistry(home, { now: () => new Date(clock.now) });
  const owner = { install_id: "schedule-install", plugin_id: SCHEDULE_PLUGIN_ID, partition_id: PROJECT };
  const page = (found: { items: readonly { entry_key: string; due_at: string }[]; next_cursor: string | null }) => ({ next_cursor: found.next_cursor, items: found.items.map(({ entry_key, due_at }) => ({ entry_key, due_at })) });
  const works = new Map<string, AssistantScheduledWork & { input: Record<string, unknown> }>();
  const world = {
    /** What asking the Assistant to open a conversation does. */
    open: async (_input: Record<string, unknown>): Promise<void> => {},
    operation: async (input: unknown, _execution: ActionExecutionContext): Promise<unknown> => input,
    owner: "running" as "running" | "stopped" | "uninstalled",
    /** Its actions are withdrawn, as they are while it is being stopped. */
    withdrawn: false,
    /** The owner's installation; another one is a replacement. */
    install: "owner-install",
    modelReady: true,
    /** Whether the caller may still act: thrown right before a write. */
    authority: () => {},
  };
  /** What the running action declares; none for the plugin's own job. */
  const declared = new AsyncLocalStorage<readonly string[]>();
  const told: PluginNotificationPost[] = [], invalidated: unknown[] = [];
  const now = Date.now;
  Date.now = () => clock.now;
  const read = { get: (sql: string, values: readonly PluginSqlValue[] = []) => db.prepare(sql).get(...values) as never ?? null, all: (sql: string, values: readonly PluginSqlValue[] = []) => db.prepare(sql).all(...values) as never };
  const target = { capability_id: `plugin.${OWNER}.summarize`, operation: "command", provider: { provider_id: OWNER, plugin_install_id: "owner-install" }, availability: { available: true },
    action: { title: "汇总", local_id: "summarize" } } as unknown as ActionView;
  const invoke = async (definition: ActionDefinition, input: Record<string, unknown>) => {
    if (definition.capability_id === assistantScheduledActions.read.capability_id) return { works: (input.work_ids as string[]).map(id => { const work = works.get(id); return work ? { work_id: id, state: work.state, reply: input.with_reply ? work.reply : null } : { work_id: id, state: "gone", reply: null }; }) };
    if (definition.capability_id === assistantScheduledActions.run.capability_id) {
      const kept = [...works.values()].find(work => work.input.request_id === input.request_id);
      if (kept) return { work_id: kept.work_id };
      await world.open(input);
      const work_id = `work-${works.size + 1}`;
      works.set(work_id, { work_id, state: "running", reply: null, input });
      return { work_id };
    }
    if (definition.capability_id === "schedule.times.wake") return call(definition, input, { audience: "plugin", principal: { kind: "plugin", plugin_uuid: SCHEDULE_PLUGIN_ID } });
    throw new ActionError("actions.missing", `No stand-in for ${definition.capability_id}`, { text_key: "common.error.unavailable" });
  };
  const installations = () => [{ install_id: world.install, plugin_id: OWNER, name: "定时笔记", state: world.owner }];
  const services = {
    database: { ...read, transaction: async (run: (tx: unknown) => unknown, options?: { before?: () => Promise<void> }) => {
      await options?.before?.();
      db.exec("BEGIN");
      try { const value = run({ ...read, run: (sql: string, values: readonly PluginSqlValue[] = []) => db.prepare(sql).run(...values) }); db.exec("COMMIT"); return value; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    } },
    due: {
      register: (entry: { entry_key: string; due_at: string }) => due.register(owner, entry), repeat: (key: string, timing: RecurrenceTiming) => due.repeat(owner, key, timing), cancel: (key: string) => due.cancel(owner, key),
      list: (request = {}) => page(due.entries({ ...request, partition_id: PROJECT })), missed: (request = {}) => page(due.expired({ ...request, partition_id: PROJECT })),
    },
    actions: { invoke, dependencies: { check: async (_reference: unknown, input: { text?: unknown }) => { if (input.text === undefined) throw new ActionError("actions.input_invalid", "text is required", { text_key: "common.error.invalid" }); }, discover: async () => world.owner === "running" ? [target] : [], discoverOne: async () => world.owner === "running" && !world.withdrawn ? target : undefined,
      invoke: (_reference: unknown, input: unknown, execution: ActionExecutionContext) => world.operation(input, execution) } },
    installations: { list: installations, get: (id: string) => installations().find(row => row.install_id === id) ?? null },
    notifications: { settle: async ({ id, key_prefix = "" }: PluginNotificationSettle) => { for (const over of told.filter(sent => sent.open?.id === id && sent.key.startsWith(key_prefix))) told.splice(told.indexOf(over), 1); }, send: async (input: PluginNotificationPost) => {
      if (declared.getStore()?.includes("notifications:write") === false) throw new ActionError("actions.forbidden", "The action declares no notifications:write", { text_key: "common.error.forbidden" });
      const at = told.findIndex(sent => sent.key === input.key); if (at < 0) told.push(input); else told[at] = input; } },
    ui: { invalidate: (event: unknown) => { invalidated.push(event); } }, model: { availability: () => ({ available: world.modelReady }) },
    background: { keep: (_job: string, run: (control: object) => Promise<void>) => { reconciled = run({ signal: new AbortController().signal, beforeEffect: async () => {}, assert_authority_current() {} }); } },
  };
  let reconciled = Promise.resolve(), instance!: PluginContribution, plugin = createSchedulePlugin();
  const start = async () => {
    plugin = createSchedulePlugin();
    instance = await plugin.start({ project_id: PROJECT, services } as unknown as PluginStartContext) as PluginContribution;
    await reconciled;
  };
  const failures: unknown[] = [];
  const timer = new DueTimer(due, { now: () => new Date(clock.now), failed: (_entry, error) => { failures.push(error); },
    wake: async entry => { await instance.onDue!({ entry_key: entry.entry_key, due_at: entry.due_at, source: entry.source, late: false }, { project_id: PROJECT, plugin_id: SCHEDULE_PLUGIN_ID, install_id: owner.install_id, signal: new AbortController().signal, beforeEffect: () => world.authority() }); } });
  await start();
  t.after(async () => { Date.now = now; await timer.close(); due.close(); db.close(); rmSync(home, { recursive: true, force: true }); });

  const call = async <O>(definition: Pick<ActionDefinition, "capability_id">, input: unknown, caller: Partial<ActionExecutionContext> = {}): Promise<O> => {
    const handler = (instance.actions as ActionHandlerBinding[]).find(entry => entry.capability_id === definition.capability_id)!;
    const permissions = scheduleManifest.actions!.find(action => action.capability_id === definition.capability_id)!.action.permissions;
    return await declared.run(permissions, async () => await handler.handle({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"], beforeEffect: async () => { world.authority(); }, ...caller } as ActionExecutionContext, input)) as O;
  };
  const asOwner = { audience: "plugin", plugin_install_id: "owner-install" } as Partial<ActionExecutionContext>;
  return {
    db, due, works, world, told, invalidated, failures, timer, start, call,
    handlers: () => instance.actions as ActionHandlerBinding[],
    list: () => call<{ items: ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>(scheduleActions.list, {}),
    item: async (id: string) => (await call<{ item: ScheduleItem }>(scheduleActions.get, { id })).item,
    create: async (input: object) => (await call<{ item: ScheduleItem }>(scheduleActions.create, { title: "周一简报", instructions: "把这周的进展写成三句话的简报。", ...input })).item,
    schedule: (input: object) => call<{ scheduleId: string }>(scheduledOperationActions.add, { operation: "summarize", input: { text: "今天" }, ...input }, asOwner), asOwner,
    /** How many runs are written down. */
    kept: () => (db.prepare("SELECT count(*) AS n FROM schedule_runs").get() as { n: number }).n,
    /** Lets the clock reach `at` with everything running. */
    async at(at: string) { clock.now = Date.parse(at); await timer.fire(new Date(clock.now)); },
    /** The time as it is, for a change made while nothing fires. */
    set(at: string) { clock.now = Date.parse(at); },
    entries: () => due.entries({ partition_id: PROJECT }).items.filter(entry => entry.entry_key !== OVERVIEW_REFRESH_ENTRY_KEY).map(entry => [entry.entry_key.replace(/:.*/u, ""), entry.due_at]),
  };
}
