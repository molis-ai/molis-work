import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mock } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities, isTerminalAgentPhase, type AgentStartInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentWorks, type AgentWorkAsked } from "../../apps/local-host/dist/agent-works.js";
import { agentWorkRows } from "../../apps/local-host/dist/agent-works-store.js";
import { agentPrompt, bodiesOf, declarationsOf } from "./agent-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { memorySelectionAnswer } from "./memory-selection-answer.js";
import { systemTextOf } from "./prompt-body.js";
import { recordingTextModel, type ModelWire } from "./recording-text-model.js";
import type { TestContext } from "node:test";

export const CODER = "e55dc738-7398-4f4e-b097-8b5e031a354c";
export const CODER_ROLE = "maker";
type Call = { readonly name: string; readonly input: object };

/** What its own page has the person say in one of its conversations. */
const talk: ActionDefinition = { capability_id: "coder.talk", operation: "command", action: { title: "talk", description: "Say something in a conversation of the coder.", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"],
  permissions: [], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } } } as ActionDefinition;

/** A plugin that takes work and changes files in the project's folder. It declares that and nothing more: the platform runs its conversations. */
export function coderPlugin(uuid = CODER, name = "Coder"): PluginDefinition {
  const prompts = [agentPrompt("coder", "You change files.")];
  return { manifest: { plugin_uuid: uuid, name, publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [{ permission: "agent:run", reason: "Change files" }, { permission: "workspace:read", reason: "Work in the project's folder" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [talk], prompts: declarationsOf(prompts),
    agent: { roles: [{ role_id: CODER_ROLE, name, execution: "operate", prompts: ["coder"], host_tools: ["ask-user", "read-file", "write"] }], conversation: { takes_work: {} } } }, prompt_bodies: bodiesOf(prompts), 
    start: async context => ({ actions: [{ ...talk, handle: async (_caller, input) => context.services!.actions!.invoke(agentHostCapabilities.startRun, ["prologue", input as AgentStartInput]) }] }) };
}

/** What it was given, and what its model does: real rounds of the product's, of which only the model's answers are said here. */
export async function coder(t: TestContext, { home, host, withCatalog }: { readonly home: string; readonly host: Parameters<typeof ensureSystemAgentService>[0]; readonly withCatalog: Parameters<typeof recordingTextModel>[3] }) {
  const system = ensureSystemAgentService(host, home), given: AgentWorkAsked[] = [];
  await system.ready;
  const adapter = system.agentHost.adapter("prologue"), world = { given, /** It takes no work now. */ refuses: false, end, ask, answer, rounds, stopped, forget };
  let does: { calls: Call[]; words: string | undefined } | undefined, latest = 0, more = Promise.withResolvers<void>();
  const next = (turn: typeof does) => { does = turn; more.resolve(); more = Promise.withResolvers(); };
  await recordingTextModel(t, home, async (body: ModelWire) => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const chosen = memorySelectionAnswer(body as never);
    if (chosen) return cogniaScriptedResponse({ name: "submit_answer", input: chosen });
    if (!systemTextOf(body as never).includes("You change files.")) return "Done.";
    // One that was stopped while it waited here says nothing any more.
    for (const mine = ++latest; ;) {
      if (mine !== latest) return "";
      const call = does?.calls.shift();
      if (call) return cogniaScriptedResponse(call);
      if (does?.words !== undefined) return cogniaModelResponse(does.words);
      await more.promise;
    }
  }, withCatalog);
  t.after(() => { latest++; more.resolve(); });
  const start = AgentWorks.prototype.start, spy = mock.method(AgentWorks.prototype, "start", function (this: AgentWorks, ...args: Parameters<typeof start>) {
    if (world.refuses) throw new Error("No work is taken now");
    given.push(args[1]); does = undefined;
    return start.apply(this, args);
  });
  t.after(() => spy.mock.restore());

  /** The rounds of every piece of work it took, oldest first. */
  async function rounds() {
    const sessions = await Promise.all(agentWorkRows(home, "place = ? AND run_id IS NOT NULL ORDER BY begun_at", CODER).map(row => adapter.readSession({ runtime_id: "prologue", session_id: row.session_id }).catch(() => undefined)));
    return Promise.all(sessions.flatMap(session => session?.runs ?? []).map(run => adapter.read(run)));
  }
  async function stopped(): Promise<number> { return (await rounds()).filter(({ phase }) => phase === "stopped" || phase === "cancelled").length; }
  async function until<T>(what: string, read: () => Promise<T>): Promise<NonNullable<T>> {
    for (const last = Date.now() + 30_000; Date.now() < last; await new Promise(resolve => setTimeout(resolve, 25))) { const found = await read(); if (found) return found as NonNullable<T>; }
    assert.fail(`Never came: ${what} ${JSON.stringify((await rounds()).map(({ ref, phase, stop_reason }) => [ref.run_id, phase, stop_reason]))}`);
  }
  const running = () => until("a round of its", async () => (await rounds()).findLast(({ phase }) => !isTerminalAgentPhase(phase)));
  /** The round it is at writes these files and ends; `stopped`: the person stops it there after they are written. `root`: where they are, for those that are read before. */
  async function end(files: Readonly<Record<string, string>> = {}, how: "done" | "stopped" = "done", root = ""): Promise<void> {
    const { ref } = await running(), calls = Object.entries(files).flatMap(([path, text]): Call[] => [...(root && existsSync(`${root}/${path}`) ? [{ name: "read", input: { path } }] : []), { name: "write", input: { path, text } }]);
    next({ calls, words: how === "done" ? "SECRET" : undefined });
    if (how === "stopped") {
      await until("the files", async () => !does?.calls.length && (await adapter.read(ref)).activity.filter(one => one.name === "write" && one.state === "completed").length === Object.keys(files).length);
      await adapter.control(ref, { kind: "stop" });
      does = undefined;
    }
    await until("the end of its round", async () => isTerminalAgentPhase((await adapter.read(ref)).phase));
  }
  /** The round it is at asks the person something, and waits. */
  async function ask(): Promise<void> {
    const { ref } = await running();
    next({ calls: [{ name: "ask-user", input: { purpose: "person", why: "Which one?" } }], words: undefined });
    await until("its question", async () => (await adapter.read(ref)).awaiting_input.length);
  }
  async function answer(text: string): Promise<void> {
    const { ref, awaiting_input: [question] } = await running();
    await adapter.control(ref, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text });
    does = undefined;
  }
  /** The person deletes the conversations it had. */
  async function forget(): Promise<void> { for (const { session_id } of agentWorkRows(home, "place = ?", CODER)) await adapter.sessionLifecycle!.remove({ runtime_id: "prologue", session_id } as never); }
  /** The person says something more in its latest conversation, as on its own page. `actions`: theirs in that project. */
  async function goOn(actions: BoundActionClient, task: string): Promise<void> {
    const { ref, frozen: { directory } } = (await rounds()).at(-1)!;
    does = undefined;
    await actions.invoke({ ...talk, provider_id: CODER } as ActionDefinition, { session: { runtime_id: "prologue", session_id: ref.session_id }, role_id: CODER_ROLE, task, ...(directory ? { directory } : {}) });
  }
  return Object.assign(world, { adapter, agentHost: system.agentHost, person: LOCAL_PERSON_ACTOR_ID, goOn });
}
