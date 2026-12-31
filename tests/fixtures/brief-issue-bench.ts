import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContribution, PluginNotificationPost, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DueRepeat, RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { assistantScheduledActions, type AssistantScheduledRunInput, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { definePresentationOverviewAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { defineSubjectContextAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createWorkBriefPlugin, WORK_BRIEF_PLUGIN_ID, workBriefActions } from "@molis-ai/molis-work-plugin-work-brief";
import type { BriefView } from "@molis-ai/molis-work-plugin-work-brief";
import { DueTimer, openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { issueActions, type IssueDraft, type IssuesView, type RhythmView } from "../../plugins/native/work-brief/dist/issue-actions.js";
import { ownerSyncFixture } from "./plugin-sync-stores.js";
import { chinesePagePacks } from "./page-text-packs.js";

export const PROJECT = "personal";
/** Weekdays at 08:30, as the page proposes at first. 2026-12-17 is a Thursday. */
export const weekdays = (time = "08:30", start = "2026-12-01"): RecurrenceTiming => ({ rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5] }, start, time, time_zone: "Asia/Shanghai" });
export const fridays = (time = "17:00"): RecurrenceTiming => ({ rule: { unit: "week", every: 1, weekdays: [5] }, start: "2026-12-01", time, time_zone: "Asia/Shanghai" });
/** 08:30 in Shanghai on that day of December 2026. */
export const morning = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:30:00.000Z`;

/** Another plugin of the project, whose overview and objects issues are written from. */
export const SHOP = "0a5e1f3c-7d2b-4c1a-9e8f-3b6d5c4a2f10", MAIL = "0a5e1f3c-7d2b-4c1a-9e8f-3b6d5c4a2f11";

/**
 * Work Brief as the Host starts it, over its own library, with the platform's due registry and timer under it. Stand-ins: the Assistant (`works`), what
 * the person is told (`told`) and the other plugins of the project (`sources`). The clock is the test's.
 */
export async function briefIssueBench(t: TestContext, startAt = "2026-12-16T02:00:00.000Z") {
  const home = await mkdtemp(join(tmpdir(), "brief-issues-")), owner = ownerSyncFixture(home, createWorkBriefPlugin(), PROJECT), clock = { now: Date.parse(startAt) }, realNow = Date.now;
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("work-brief") }));
  const due = openDueRegistry(home, { now: () => new Date(clock.now) }), of = { install_id: "brief-install", plugin_id: WORK_BRIEF_PLUGIN_ID, partition_id: PROJECT };
  Date.now = () => clock.now;
  const works = new Map<string, AssistantScheduledWork & { input: AssistantScheduledRunInput }>(), told: PluginNotificationPost[] = [], hushed: string[] = [], stopped: string[] = [], failures: unknown[] = [];
  const world = {
    open: async (): Promise<void> => {}, authority: () => {}, withheld: new Set<string>(),
    /** The other plugins that stand behind the calls made now, and what those may not read of the person's own. */
    behind: [] as string[], lacks: [] as string[],
    /** What the shop's things are read by. */
    reads_by: [] as string[],
    /** What happens right after how the conversations stand was answered. */
    answered: (): void => {},
    /** As soon as the conversation is there, before Work Brief hears of its id. */
    opened: (_work: AssistantScheduledWork): void => {},
    /** Actions Work Brief may not call now. */
    refused: new Set<string>(),
    /** Others that offer something to look up and no overview of their own. */
    offers: ["system.connectors"],
    sources: new Map<string, { name: string; read: () => { subjects: { kind: string; id: string }[] } }>([[SHOP, { name: "待办", read: () => ({ subjects: [{ kind: "thing", id: "a" }] }) }]]),
  };
  const overviews = (id: string) => ({ ...definePresentationOverviewAction(`s${id.slice(-2)}.overview`, "概况", []), id });
  const reader = defineSubjectContextAction("shop.subject.read", "thing", "thing", []);
  /** Who asks, as the Host tells it: a plugin by itself is given no overviews, only what is offered to Agents. */
  const asking = new AsyncLocalStorage<string>();
  const lookup = (id: string) => ({ ...reader, capability_id: `${id}.look`, action: { ...reader.action, subject_kinds: [] } });
  const stands = (read: () => unknown) => { try { read(); return { available: true as const }; } catch (error) { const { code, message, text_key } = error as ActionError; return { available: false as const, code, reason: message, text_key: text_key! }; } };
  /** As the Host refuses it: the directory is asked inside a call, so not by what runs as the plugin starts. */
  const inCall = () => { if (!asking.getStore()) throw new ActionError("actions.forbidden", "Plugin directory access requires an active call", { text_key: "common.error.forbidden" }); };
  const directory = {
    discover: async () => (inCall(), [...world.offers.map(id => ({ ...lookup(id), provider: { provider_id: id, kind: "system" as const, title: id }, availability: { available: true } })),
      ...[...world.sources].flatMap(([id, source]) => {
        const provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: source.name, title_text: { literal: source.name } };
        return [{ ...lookup(id), provider, availability: stands(source.read) }, { ...overviews(id), provider, availability: { available: true } }];
      }),
      { ...reader, action: { ...reader.action, permissions: world.reads_by }, provider: { provider_id: SHOP, plugin_id: SHOP, kind: "plugin" as const, title: "待办" }, availability: { available: true } }].filter(view => asking.getStore() !== "plugin" || view.action.audiences.some(audience => audience === "plugin" || audience === "agent"))),
    invoke: async (ref: { capability_id: string; provider_id?: string }, input: { subject_id?: string }) => {
      inCall();
      if (ref.capability_id === reader.capability_id) return { subject: { kind: "thing", id: input.subject_id }, revision: "1", title: `事 ${input.subject_id}`, content: "" };
      const { subjects } = world.sources.get(ref.provider_id!)!.read();
      return { summary: { key: "shop.overview" }, items: subjects, start: [], next_cursor: null };
    },
    check: async () => {},
  };
  const invoke = async (definition: ActionDefinition, input: Record<string, unknown>) => {
    if (definition.capability_id === assistantScheduledActions.run.capability_id) {
      const asked = input as unknown as AssistantScheduledRunInput, kept = [...works.values()].find(work => work.input.request_id === asked.request_id);
      if (kept) return { work_id: kept.work_id };
      await world.open();
      const work_id = `work-${works.size + 1}`;
      const without = [...asked.without ?? [], ...(asked.for_plugins ?? []).length ? world.lacks : []];
      works.set(work_id, { work_id, state: "running", reply: null, input: asked, ...(without.length ? { without } : {}) });
      world.opened(works.get(work_id)!);
      return { work_id };
    }
    if (definition.capability_id === assistantScheduledActions.behind.capability_id) return { plugins: ((input.plugins as string[] | undefined) ?? world.behind).map(plugin_id => ({ plugin_id, name: `Plugin ${plugin_id}` })) };
    if (world.refused.has(definition.capability_id)) throw new ActionError("actions.forbidden", "Taken back", { text_key: "common.error.forbidden" });
    if (definition.capability_id === assistantScheduledActions.read.capability_id) try { return { works: (input.work_ids as string[]).map((id): AssistantScheduledWork => works.get(id) ?? { work_id: id, state: "gone", reply: null }).map(({ work_id, state, reply, problem, reads, taken_back, without }) => ({ work_id, state, ...(taken_back ? { taken_back } : {}), ...(without ? { without } : {}), reply, ...(problem ? { problem } : {}), ...(reads ? { reads } : {}) })) }; } finally { world.answered(); }
    if (definition.capability_id === assistantScheduledActions.stop.capability_id) { stopped.push(input.work_id as string); return { stopped: true }; }
    if (definition.capability_id === "work-brief.times.wake" || definition.capability_id === "work-brief.times.tell") return call(definition, input, itself("plugin"));
    throw new ActionError("actions.missing", `No stand-in for ${definition.capability_id}`, { text_key: "common.error.unavailable" });
  };
  const itself = (audience: "plugin" | "agent"): Partial<ActionExecutionContext> => ({ audience, principal: { kind: "plugin", plugin_uuid: WORK_BRIEF_PLUGIN_ID } });
  const page = (found: { items: readonly { entry_key: string; due_at: string }[]; next_cursor: string | null }) => ({ next_cursor: found.next_cursor, items: found.items.map(({ entry_key, due_at }) => ({ entry_key, due_at })) });
  let reconciled = Promise.resolve(), instance!: PluginContribution;
  const services = { database: owner.client, actions: { invoke, directory }, ui: { invalidate: () => {} },
    due: { register: (entry: { entry_key: string; due_at: string }) => due.register(of, entry), repeat: (key: string, timing: DueRepeat) => due.repeat(of, key, timing), cancel: (key: string) => due.cancel(of, key),
      watch: (key: string, watch: { subject: { plugin_uuid: string; kind: string; id: string }; quiet_ms?: number }) => due.watch(of, key, { quiet_ms: 1, most_ms: 60_000, ...watch }),
      list: (request = {}) => page(due.entries({ ...request, partition_id: PROJECT })), missed: (request: { entry_key?: string } = {}) => { const all = page(due.expired({ ...request, partition_id: PROJECT })); return { ...all, items: all.items.filter(one => !request.entry_key || one.entry_key === request.entry_key) }; } },
    notifications: { settle: async ({ id }: { id: string }) => { hushed.push(id); }, send: async (post: PluginNotificationPost) => { const at = told.findIndex(one => one.key === post.key); if (at < 0) told.push(post); else told[at] = post; } },
    background: { keep: (_job: string, run: (control: object) => Promise<void>) => { reconciled = run({ signal: new AbortController().signal, beforeEffect: async () => { world.authority(); }, assert_authority_current() {} }); } } };
  const timer = new DueTimer(due, { now: () => new Date(clock.now), failed: (_entry, error) => { failures.push(error); },
    wake: async entry => { await instance.onDue!({ entry_key: entry.entry_key, due_at: entry.due_at, source: entry.source, late: false }, { project_id: PROJECT, plugin_id: WORK_BRIEF_PLUGIN_ID, install_id: of.install_id, signal: new AbortController().signal, beforeEffect: () => world.authority() }); } });
  const start = async () => {
    instance = await createWorkBriefPlugin().start({ project_id: PROJECT, services, requireGrant: (permission: string) => { if (world.withheld.has(permission)) throw new Error("not held"); } } as unknown as PluginStartContext) as PluginContribution;
    await reconciled;
    // What it found under way is looked at a moment later, in a wake.
    clock.now += 1000;
    await timer.fire(new Date(clock.now));
  };
  const call = async <O>(definition: Pick<ActionDefinition, "capability_id">, input: unknown, caller: Partial<ActionExecutionContext> = {}): Promise<O> =>
    await asking.run(caller.audience ?? "user", async () => await (instance.actions as ActionHandlerBinding[]).find(entry => entry.capability_id === definition.capability_id)!.handle({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: [], signal: new AbortController().signal, beforeEffect: async () => { world.authority(); }, ...caller } as unknown as ActionExecutionContext, input)) as O;
  await start();
  t.after(async () => { Date.now = realNow; await timer.close(); due.close(); owner.close(); await rm(home, { recursive: true, force: true }); });
  const last = () => [...works.values()].at(-1)!;
  return {
    owner, due, works, world, told, hushed, stopped, failures, start, call, last, clock,
    view: (input: object = {}) => call<IssuesView>(issueActions.read, input),
    rhythm: async (input: object = {}) => (await call<{ rhythm: RhythmView }>(issueActions.save, { repeat: weekdays(), length: "three", ...input })).rhythm,
    get: (brief_id: string) => call<BriefView>(workBriefActions.get, { brief_id }),
    /** As the round of that conversation hands in, with what the platform fills in itself. */
    handIn: (draft: Omit<IssueDraft, "run_id" | "changed"> & { changed?: boolean } = { claims: [{ text: "门票卖了 206 张。", cites: [{ kind: "thing", id: "a" }] }] }, work = last()) => call(issueActions.take, { changed: draft.claims.length > 0, ...draft, ...work.input.report!.input }, itself("agent")),
    /** The conversation ended, as the platform tells of it. */
    async ends(state: AssistantScheduledWork["state"] = "succeeded", more: Partial<AssistantScheduledWork> = {}, work = last()) {
      Object.assign(work, { state, ...more });
      due.changed(PROJECT, { plugin_uuid: WORK_BRIEF_PLUGIN_ID, kind: "assistant_scheduled_work", id: work.work_id });
      clock.now += 1000;
      await timer.fire(new Date(clock.now));
    },
    /** Somebody who asks and can leave: from then on nothing is written or called for them. */
    leaves() { const gone = new AbortController(); return { leave: () => gone.abort(new ActionError("actions.cancelled", "The page closed", { text_key: "common.error.cancelled" })), caller: { signal: gone.signal, beforeEffect: async () => { gone.signal.throwIfAborted(); } } as Partial<ActionExecutionContext> }; },
    async at(at: string) { clock.now = Date.parse(at); await timer.fire(new Date(clock.now)); },
    set(at: string) { clock.now = Date.parse(at); },
  };
}
