/**
 * The whole Host with stand-ins for the other AI tools of this computer (session-tools.ts) and for the model, for what the Assistant hands to them (115-12).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { codingProductHost, type CodingProviderRequest } from "./coding-product-host.js";
import { writeSessionTools } from "./session-tools.js";

export type Call = { name: string; input: object };
export type Reply = (said: string, request: CodingProviderRequest) => string | Call | Promise<string | Call>;
export const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
export const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
export const hand = (what = "done", more: object = {}): Call => ({ name: "delegate-work", input: { title: "限流", brief: `给报名接口加一个限流。\nDO ${what}`, acceptance: "超过上限时有清楚的提示", role: "tool:claude-code", ...more } });

const problems: unknown[] = [];
export async function until<T>(read: () => Promise<T>, stands: () => unknown = () => ""): Promise<NonNullable<T>> {
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    if (problems.length) throw problems.shift();
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Expected state not reached ${JSON.stringify(await stands())}`);
}

/** One project whose folder has a session of the person's own in Claude Code, which they let Molis read, and the model's replies to the Assistant. */
export async function toolPartsHome(t: TestContext, script: Reply[], coding: Reply[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-outside-"))), user = join(root, "user"), bin = join(root, "bin"), own = randomUUID();
  for (const dir of [join(user, ".claude/projects/p"), bin]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  const lines = async (name: string) => (await readFile(join(user, name), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const seen: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, async request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.length) return cogniaModelResponse("{}");
    const mine = names.includes("check-delegated-work") && !JSON.stringify(request.messages).includes("CODING_ITSELF");
    if (mine) seen.push(request);
    let next: string | Call = "好的。";
    try { next = await (mine ? script : coding).shift()?.(JSON.stringify(request.messages), request) ?? next; } catch (error) { problems.push(error); }
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, sessions: { homeRoot: user, env: { PATH: bin, HOME: user } } });
  t.after(async () => {
    for (const pid of await lines("commands")) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await writeFile(join(user, ".claude/projects/p", `${own}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: own, cwd: f.directory, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: "My own session" } })}\n`);
  const { project_id } = f.project, service = () => f.host.sessions!.service;
  const allow = async (allowed: boolean) => { await service().scopeSet({ sources: [{ entry_id: "claude-code", allowed, directories: { mode: "all" } }] }, PERSON); await service().waitForDiscoveryIdle(); };
  await allow(true);
  const api = async <T>(path: string, body?: unknown) => { const { status, body: answer } = await f.call<T>(project_id, path, body, "zh"); assert.equal(status, 200, JSON.stringify(answer)); return answer; };
  const read = (work: string) => api<AssistantWorkView>(`/api/assistant/works/${work}`), permissions = f.host.permissions!.service;
  const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, permissions: [] };
  const sessions = async () => (await service().list({ view: "all" }, PERSON)).sessions;
  return { f, seen, api, read, allow, lines, user, own, project_id, service, sessions, permissions, person,
    grants: async () => (await permissions.listGrants(person, { capabilityPrefix: "hand:" })).items,
    say: async (text: string, work_id?: string) => (await api<AssistantSendResult>("/api/assistant/send", { text, request_id: randomUUID(), scope: project_id, ...(work_id ? { work_id } : {}) })).work.work_id,
    card: (work: string) => until(async () => (await read(work)).reviews[0], () => read(work)),
    decide: (work: string, review: { review_id: string; version: unknown }, decision: "approve" | "reject", more: object = {}) =>
      f.call<AssistantWorkView>(project_id, `/api/assistant/works/${work}/reviews/${encodeURIComponent(review.review_id)}`, { version: review.version, decision, ...more }, "zh"),
    part: async (work: string) => (await read(work)).delegated?.[0],
    board: async (work: string) => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").conversationBoard!.read({ runtime_id: "prologue", session_id: (await read(work)).work.session_id! }),
    settled: (work: string, rounds: number, state = "completed") => until(async () => { const view = await read(work); return view.rounds.length === rounds && view.work.state === state ? view : undefined; }, async () => { const { work: { state: at }, rounds: had, delegated } = await read(work); return { at, had: had.map(one => one.phase), delegated }; }) };
}
