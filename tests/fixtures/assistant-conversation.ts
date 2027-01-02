/** A conversation with the Assistant over real HTTP, catalog, permissions and Agent Host on a Home of its own; only the model's replies are written by the test. */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { setProjectDefaultFolder } from "./project-directories-http.js";
import { recordingTextModel, type ModelWire } from "./recording-text-model.js";
import { closeInOrder, type CleanupStep } from "./ordered-cleanup.js";
import { openTestHome } from "./test-home.js";

export type Call = { name: string; input: object };
export type Reply = string | Call | ((said: string) => string | Call | Promise<string | Call>);

export const waitFor = (path: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path } }], onFailure: "continue", reason: `The file ${path}` } });
export const withdraw = (wait_id: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.withdraw", provider_id: "system.assistant.rules", input: { wait_id } } });
export const boardOf = (said: string) => /Conversation board: ([\w-]+)/u.exec(said)![1]!;
export const lists = (said: string, ...ids: string[]): Call => ({ name: "board-plan", input: { board: boardOf(said), nodes: ids.map(id => ({ id, title: `Step ${id}` })) } });
export const takesUp = (node: string): Call => ({ name: "board-open", input: { node } });
export const reports = (said: string, node: string, version: number, state = "succeeded"): Call => ({ name: "board-report", input: { board: boardOf(said), version, node, state, note: "Done." } });
/** What the round's own opening says it waits for, latest last; it stands there as JSON within JSON. */
export const versionOf = (said: string) => Number([...said.matchAll(/board(?: [\w-]+)? at version (\d+)/gu)].at(-1)![1]);
export const listed = (said: string) => [...said.matchAll(/wait_id\\*":\\*"([^"\\]+)\\*",\\*"for\\*":\\*"([^"\\]+)/gu)].map(([, id, what]) => ({ id: id!, what: what! }));

export async function until<T>(what: string, read: () => T | Promise<T>, stands: () => unknown = () => "", within = 40_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + within; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Never came: ${what} ${JSON.stringify(await stands())}`);
}

/**
 * `helper`: what a helper or a part sent off with HELPER_TASK in its instruction answers or calls; its calls are not the conversation's. `judge`: what the one short judgment of
 * what came while it waits answers, given all that was sent for it. `plugins`: what is in the project.
 */
export async function conversation(t: TestContext, script: Reply[], helper?: () => Promise<string | Call>, { judge, plugins = [], own_location = false }: { judge?: (said: string) => Record<string, string> | Promise<Record<string, string>>; plugins?: readonly string[]; /** The project works in its own default location and not in `work`. */ own_location?: boolean } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "assistant-keeps-waits-"))), folder = join(home, "work");
  // node:test runs after hooks in registration order. Close every Host before its model and temporary Home.
  const steps: CleanupStep[] = [["Home", () => rm(home, { recursive: true, force: true })]];
  const scope = (name: string) => ({ after(release: () => unknown) { steps.unshift([name, release]); } });
  t.after(() => closeInOrder("Assistant conversation", steps));
  const seen: string[] = [];
  await recordingTextModel(scope("model"), home, async (body: ModelWire) => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const said = JSON.stringify(body.messages);
    if (judge && said.includes("waits_for") && (body.tools as unknown[]).length < 4) return cogniaScriptedResponse({ name: (body.tools as { name: string }[])[0]!.name, input: await judge(said) });
    // A helper's or a part's own conversation was given the task; the one that sent it off gave it.
    const has = (role: string) => JSON.stringify((body.messages as { role: string }[]).filter(one => one.role === role)).includes("HELPER_TASK");
    if (helper && has("user") && !has("assistant")) { const reply = await helper(); return typeof reply === "string" ? cogniaModelResponse(reply) : cogniaScriptedResponse(reply); }
    const next = script.shift() ?? "Done.";
    seen.push(said);
    const reply = typeof next === "function" ? await next(said) : next;
    return typeof reply === "string" ? cogniaModelResponse(reply) : cogniaScriptedResponse(reply);
  });
  await mkdir(folder);
  const opened = async () => {
    const f = await openTestHome(scope("Host"), { homeDirectory: home, host: { completeText: undefined } }), { agentHost, ready } = ensureSystemAgentService(f.host, home);
    await ready;
    return { f, agentHost };
  };
  let { f, agentHost } = await opened();
  const project = await f.createProject("Reports", plugins), at = `/projects/${project.project_id}/api/assistant`;
  if (!own_location) await setProjectDefaultFolder(f.web, project.project_id, folder);
  let work_id: string | undefined;
  const read = () => f.web.get<AssistantWorkView>(`${at}/works/${work_id}`);
  const state = async () => { const view = await read(); return { state: view.work.state, rounds: view.rounds.map(round => round.phase), left: script.length }; };
  const say = async (text: string) => { work_id = (await f.web.post<AssistantSendResult>(`${at}/send`, { text, request_id: randomUUID(), ...(work_id ? { work_id } : {}) })).work.work_id; };
  /** The conversation once it has had so many rounds and stands so. */
  const stands = (rounds: number, as: string) => until(`${rounds} rounds, ${as}`, async () => {
    const view = await read();
    return view.rounds.length === rounds && view.rounds.at(-1)!.phase === "completed" && view.work.state === as ? view : undefined;
  }, state, 90_000);
  const waits = async () => {
    const [view] = await agentHost.adapter("prologue").collaboration!.read(project.project_id, (await read()).work.session_id!);
    return openWaits(view).map(({ wait }) => ({ id: wait.wait_id, for: wait.reason, state: wait.state }));
  };
  /** What the latest look at the first thing it waits for came to. */
  const look = async () => (await agentHost.adapter("prologue").collaboration!.read(project.project_id, (await read()).work.session_id!))[0]?.wait?.conditions[0]?.last;
  /** The helper the conversation sent off first. */
  const helperId = async () => {
    const { work, rounds } = await read();
    return (await agentHost.adapter("prologue").subagents!.list({ session_id: work.session_id!, run_id: rounds[0]!.run_id }))[0]!.subagent_id;
  };
  /** Everything of the platform is closed and started again on the same Home, with no page open. Answers the new one. */
  const restarts = async (meanwhile?: (home: string) => void) => { await f.close(); await f.host.close(); meanwhile?.(home); ({ f, agentHost } = await opened()); return f; };
  return { f, project, at, agentHost, restarts, look, seen, read, say, stands, waits, helperId, arrives: async (path: string, text = "HERE\n") => { await mkdir(dirname(join(folder, path)), { recursive: true }); await writeFile(join(folder, path), text); }, id: () => work_id!, stopReply: async () => { const { rounds } = await read(); await f.web.post(`${at}/works/${work_id}/control`, { kind: "stop", reply_run_id: rounds.at(-1)!.run_id }); }, another: () => { work_id = undefined; } };
}
