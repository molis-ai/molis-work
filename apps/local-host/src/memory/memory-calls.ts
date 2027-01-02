import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryCapability, AgentMemorySourceRef, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { memoryErrors, saidAt, type MemoryCaller, type MemoryCallsApi, type MemoryService, type MemoryServicePorts } from "@molis-ai/molis-work-service-memory";
import { controlledMemoryService, prologueMemoryBackend } from "./memory-effect.js";
import { learnFromWork, pluginOnIn } from "./memory-learning.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";
import { type PluginAsked, pluginAskedLearners } from "./plugin-asked.js";

/** Fewer characters than this say nothing of how the person likes things: a name for a column, a word to look for. The model is not asked. */
const SHORTEST = 6;
/** The same words in one piece of work are asked about once: a plugin may send them to the model twice, and the person may press again. */
const SAME_WORDS_MS = 10 * 60_000;

interface CallLearningPorts {
  homeDirectory: string;
  service: MemoryService; ports: MemoryServicePorts; calls: MemoryCallsApi;
  store(): Promise<AgentMemoryCapability>; ready(): Promise<void>; refreshProjects(): Promise<void>;
  alive(): boolean;
  /** Runs it on its own, in the language this Home is used in: the plugin's call it came from is over by then. */
  inBackground(work: () => Promise<void>): Promise<void>;
  /** Ends with the service. */
  signal: AbortSignal;
  projectExists?(projectId: string): Promise<boolean | null>;
}

export function pluginCallLearning(input: CallLearningPorts) {
  const { calls, service } = input, heard = new Map<string, number>();
  /** Who learns from it: the plugin's AI, in the space the person used it in. */
  const learner = (plugin_id: string, project_id: string, said_at: string): MemoryCaller => {
    const place = project_id === PERSONAL_SPACE_PROJECT_ID ? null : project_id;
    const who: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: place, plugin_id, consumer: "agent", person: false, purpose: "task", said_at, current_scene: pluginMemoryScene(plugin_id, undefined, place, input.homeDirectory) };
    return { ...who, spaces: service.bindableSpaces(who) };
  };
  const learn = async (sources: readonly AgentMemorySourceSnapshot[], signal: AbortSignal): Promise<void> => {
    const noted = sources.map(source => calls.read(source)), first = noted[0]?.said;
    if (!first || noted.some(one => !one)) return;
    await input.ready();
    await input.refreshProjects();
    const { plugin_id, project_id } = first, said = sources.map(source => source.text), caller: MemoryCaller = { ...learner(plugin_id, project_id, saidAt(sources)), operation_id: `memory-learn:call:${sources[0]!.event_id}`, signal }, place = caller.project_id;
    const assert_current = () => {
      if (!input.alive()) throw memoryErrors.unavailable("Memory learning service closed", { key: "common.error.unavailable" });
      if (!pluginOnIn(input.homeDirectory, place, plugin_id)) throw memoryErrors.forbidden("Source plugin is disabled in this project", { key: "workbench.memory.error.source-disabled" });
      if (sources.some(source => !isDeepStrictEqual(calls.read(source)?.source, source)) || !service.worthLearning(caller, said)) throw memoryErrors.off("Source input or learning permission changed before write", { key: "workbench.memory.error.learning-changed" });
    };
    const beforeEffect = async () => {
      if (place && await input.projectExists?.(place).catch(() => null) !== true) throw memoryErrors.forbidden("Source project is gone", { key: "workbench.memory.error.learning-changed" });
      assert_current();
    };
    if (!service.worthLearning(caller, said)) return;
    await beforeEffect();
    const ours = (refs: readonly AgentMemorySourceRef[]) => { if (refs.some(ref => !sources.some(source => source.event_id === ref.event_id))) throw memoryErrors.forbidden("Formation source does not belong to this call", { key: "common.error.forbidden" }); };
    const result = await learnFromWork(controlledMemoryService({ ...input.ports, bindFormationSources: ours }, control => prologueMemoryBackend(input.store, control), { assert_current, beforeEffect }), { caller, said, sources: [...sources] });
    if (result.recording_error || result.formation && !["completed", "skipped"].includes(result.formation.outcome))
      throw memoryErrors.conflict("Memory formation was not fully recorded", { key: "workbench.memory.error.learning-incomplete" }, { formation: result.formation, recording_error: result.recording_error });
  };
  let before: Promise<void> = Promise.resolve();
  /** Being learned from now, or waiting for its turn. */
  const underWay = new Set<string>();
  const attempt = async (sources: readonly AgentMemorySourceSnapshot[], last: boolean, signal: AbortSignal): Promise<void> => {
    try { await input.inBackground(() => learn(sources, signal)); if (input.alive()) for (const source of sources) calls.settle(source); }
    catch (error) { if (signal.aborted) return; hostLog.warn("memory", "call_not_learned", error); if (last && input.alive()) for (const source of sources) calls.settle(source); }
    finally { for (const source of sources) underWay.delete(source.event_id); }
  };
  /** One after the other. What failed stays noted and is tried once more at night. */
  const inTurn = (sources: readonly AgentMemorySourceSnapshot[]): void => { for (const source of sources) underWay.add(source.event_id); before = before.then(() => attempt(sources, false, input.signal)); };
  const asked = ({ plugin_id, project_id, words, origin }: PluginAsked): void => {
    // Only what the person's own page sent, word for word. An AI, another plugin or a schedule that used the same feature said nothing for them.
    if (!input.alive() || origin.audience !== "user" || !origin.sent_by_page) return;
    const now = Date.now(), space = project_id ?? PERSONAL_SPACE_PROJECT_ID;
    for (const [words, at] of heard) if (now - at > SAME_WORDS_MS) heard.delete(words);
    const theirs = [...new Set(words.map(text => text.trim()))].filter(text => {
      const same = JSON.stringify([space, plugin_id, text]);
      if ([...text].length < SHORTEST || heard.has(same) || !origin.sent_by_page!(text)) return false;
      heard.set(same, now);
      return true;
    });
    const at = new Date(now).toISOString();
    // Where nothing may be learned, or they ask not to, the words are not even noted. A key or token recognized in them is neither kept nor sent to another model.
    if (theirs.length && service.worthLearning(learner(plugin_id, space, at), theirs)) inTurn(theirs.map(text => calls.note(LOCAL_PERSON_ACTOR_ID, randomUUID(), { text: redactSecrets(text), plugin_id, project_id: space, at })));
  };
  return {
    unbind: pluginAskedLearners.bind(input.homeDirectory, asked),
    /** At night: what was not learned from when it was said, once more; and what no suggestion waits on any more is no longer kept. What is under way is left to that, and what is stopped with the tidying to the next one. */
    again: async (signal: AbortSignal): Promise<void> => {
      for (const { said, source } of calls.noted(LOCAL_PERSON_ACTOR_ID)) { signal.throwIfAborted(); if (said.learned) calls.settle(source); else if (!underWay.has(source.event_id)) await attempt([source], true, signal); }
    },
  };
}
