/**
 * One Home with the Assistant and a plugin that takes work: what a part the Assistant hands out comes to, there or in a conversation of its own.
 * The model's replies are the test's.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { agentContinuationStarts, assistantAttachments, AssistantService, AssistantStore, assistantRoundActions, LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, PERSON_SINCE } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { declaredPrompts } from "./agent-prompts.js";
import { personalSpace } from "./assistant-partition.js";
import { answeringTitles } from "./background-calls.js";
import { sameProjectBoards } from "./board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { testPermissionService, withTestPermissions } from "./test-permissions.js";
import { MAKER, TAKER, workTaker } from "./work-taker.js";
import { allStand } from "./knowledge-standing.js";

installHostUiText();

export type Call = { name: string; input: object };
export type Reply = (said: string) => string | Call | Promise<string | Call>;
export const PROJECT = { project_id: "board", storage_key: "memory:project" }, HAND: Call = { name: "delegate-work", input: { title: "按钮", brief: "PAINT_THE_BUTTON 蓝色。", acceptance: "按钮是蓝色的", role: MAKER } };

export async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) { const value = await read(); if (value) return value as NonNullable<T>; }
  throw new Error(`Expected ${what} not reached`);
}

/** One Home with the Assistant and a plugin that takes work, which the person lets it hand work to. `assistant` and `maker` answer the model calls of each. */
export async function bench(t: TestContext, script: { assistant: Reply[]; maker: Reply[] }, { skill, role, handedSession, due, reviews }: { /** What the plugin is handed it reviews. */ reviews?: true; /** The clock its timed rounds come due by. */ due?: ConstructorParameters<typeof AssistantService>[1]["due"]; /** What a session the person handed over says, by its owner. */ handedSession?: ConstructorParameters<typeof AssistantService>[1]["handedSession"]; /** The one Skill there is, which only the person can name. */ skill?: object; /** The role its rounds work as changes nothing. */ role?: { looks: boolean } } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-handover-")));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const endpoint = await loopbackModel(t, answeringTitles(text => cogniaModelResponse(text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { tools?: { name: string }[]; messages: unknown[] };
    const next = await (script[body.tools?.some(tool => tool.name === "check-delegated-work") ? "assistant" : "maker"].shift() ?? (() => "好的。"))((skill ? JSON.stringify((body as { system?: unknown }).system ?? "") : "") + JSON.stringify(body.messages));
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }), undefined, reviews ? { looks: "scripted" } : {});
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), store = new AssistantStore(new DatabaseSync(":memory:")), opened: Array<{ service: AssistantService; adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> }> = [];
  let host!: AgentHost;
  const at = () => ({ host, adapter: opened.at(-1)!.adapter }), { takers, client, taker, goOn, parts: kept } = workTaker(at, home, { project_id: PROJECT.project_id, actor_id: "web-user" });
  taker.reviews = Boolean(reviews);
  const roles = { in_project: false, members: [], defaults: { personal: null, project: null }, effective: { kind: "assistant" }, originals: [{ ref: { kind: "personal", character_id: "editor", version_id: "1" }, title: "编辑", availability: { available: true } }], plugin_roles: [] } as unknown as CharacterRoleCatalog;
  const kept_from_ai = { on: false };
  const open = async () => {
    host = new AgentHost({ prompts: { ...declaredPrompts, inForce: (owner: string, id: string, declared?: never) => declaredPrompts.inForce(owner, id, declared ?? [MATERIALS_NOTICE, PERSON_SINCE].find(one => one.prompt_id === id) as never) } as typeof declaredPrompts, reviews: queue, parts: kept(error => { throw error; }) });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.assistant-handover", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
      checks: { directoryAuthorized: async (_project, path) => path === home, holdWorkspaceDirectory: async (_project, path) => path === home ? { identity: "folder", beforeEffect: async () => {}, assertCurrent: () => {} } : undefined },
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    host.register(adapter);
    agentContinuationStarts(host).servePlugins(goOn, () => {});
    const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host, takers, ...(reviews ? { pluginTitle: () => "Workshop" } : {}), characters: async () => roles,
      // As the platform hands it over: who tells the person what goes with the call that starts the round, not in what is asked of the plugin.
      personActions: async (_work, _use, handed) => ({ ...client, invoke: (async (action: { capability_id: string }, input: object, ...during: never[]) =>
        client.invoke(action as never, (action.capability_id.endsWith("run.start") ? { ...input, caller_tells: handed?.tells, ...(handed?.pieces_of_work?.length ? { pieces_of_work: handed.pieces_of_work } : {}) } : action.capability_id.endsWith("run.control") ? { ...input, relayed: handed?.relayed } : input) as never, ...during)) as typeof client.invoke }), projectTitle: async () => "项目", keptFromAi: () => kept_from_ai.on, attachments: assistantAttachments(home), ...(handedSession ? { handedSession } : {}), ...(due ? { due } : {}), scopeActions: async () => ({ discover: async () => [], invoke: async (_action: unknown, input: unknown) => allStand(input) }) as never,
      ...(skill ? { methods: { roles: async () => [], skills: async () => [{ ref: skill, name: "周报", description: "写周报", resources: [], state: "manual", availability: { available: true }, pack: { plugin_id: "p", title: "p" } }], readRole: () => { throw new Error("no roles"); },
        readSkills: async (_work: unknown, refs: readonly object[]) => refs.map(ref => ({ ok: true, ref, name: "周报", body: "SKILL_BODY" })), recordSkillUse: () => {} } as never } : {}),
      authority: async work => assistantRoundActions(local, work, undefined, undefined, role?.looks ? service.delegation(work)?.looking?.() : service.delegation(work)) }, "web-user");
    opened.push({ service, adapter });
    return service;
  };
  const close = async () => { const { service, adapter } = opened.at(-1)!; service.close(); await adapter.close(); };
  let service = await open();
  t.after(async () => { await close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  /** As the workbench sends it: the Host stamps the person's own words. */
  const send = async (text: string, more: object = {}, caller: object = {}) => {
    const request_id = randomUUID();
    return (await service.send({ text, request_id, ...more } as never, { project_ref: PROJECT, original_input: { input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID }, ...caller } as never)).work.work_id;
  };
  const say = (text: string, work_id?: string) => send(text, work_id ? { work_id } : {});
  const read = (id: string) => service.read(id), part = async (id: string) => (await read(id)).delegated?.[0];
  /** The person says it is fine, for good. */
  const allow = async (id: string) => {
    const [card] = await until(async () => { const { reviews } = await read(id); return reviews.length ? reviews : undefined; }, "the card");
    await service.outcomes.decide(id, { review_id: card!.review_id, version: card!.version, decision: "approve", remember: "permanent" });
  };
  /** What the part's conversation waits for there. */
  const waits = async (work_id: string) => { const { executor } = store.get("web-user", work_id); return (await at().adapter.collaboration!.read(PROJECT.project_id)).flatMap(one => executor.kind === "plugin" && one.session_id === executor.runtime_session_id && one.wait ? [one.wait] : []); };
  /** What the card shows, as [label, value]. */
  const card = async (id: string) => (await until(async () => { const { reviews } = await read(id); return reviews.length ? reviews : undefined; }, "the card"))[0]!.fields!.map(({ label, value }) => [label, value]);
  /** What it let go there for good is taken back. */
  const takeBack = async () => { const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: PROJECT.project_id, actor_id: "web-user", audience: "user" as const, permissions: [] };
    for (const { grantId } of (await queue.permissions.listGrants(person, { capabilityPrefix: "hand:" })).items) await queue.permissions.revoke(person, grantId); };
  return { taker, takers, store, queue, waits, say, send, card, takeBack, kept_from_ai, home, read, part, allow, get service() { return service; }, get adapter() { return opened.at(-1)!.adapter; },
    ended: (id: string, rounds: number) => until(async () => { const view = await read(id); return view.rounds.length === rounds && view.work.state === "completed" ? view : undefined; }, `round ${rounds} of ${id}`),
    async restart() { await close(); service = await open(); await service.notices.attachSchedule(); } };
}

/** The person goes on with a part themselves, on the page of the plugin that has it. */
export const theyAsk = async (b: Awaited<ReturnType<typeof bench>>, work_id: string, task: string) => { const { executor } = b.store.get("web-user", work_id); assert.ok(executor.kind === "plugin");
  await b.takers.start(PROJECT.project_id, { plugin_id: TAKER, session_id: executor.session_id! }, { task, caller_tells: [], pieces_of_work: [], original_input: { input_id: randomUUID(), text: task, written_by: "person", occurred_at: new Date().toISOString() } }, () => {}); };
/** Its rounds, as that plugin has them. */
export const there = async (b: Awaited<ReturnType<typeof bench>>, work_id: string) => { const { executor } = b.store.get("web-user", work_id); assert.ok(executor.kind === "plugin");
  const { runs } = await b.adapter.readSession({ runtime_id: "prologue", session_id: executor.runtime_session_id! }); return Promise.all(runs.map(run => b.adapter.read(run))); };
