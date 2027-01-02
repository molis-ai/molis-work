import { randomUUID } from "node:crypto";
import {
  LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, bindActionHandler, type ActionDefinition, type ActionProviderRegistration, type ActionSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, type AssistantPendingReview, type AssistantRound, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentScheduleCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPendingQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { MAINLINE_PROVIDER_ID, mainlineActions, mainlineItemActions, type MainlineReadResult, type WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { WORK_LINE_ASKING, WORK_LINE_UNDER_WAY_STATES, workLineWindow } from "@molis-ai/molis-work-contracts/services/work-line";
import { MEMORY_PROVIDER_ID, memoryActions, type MemoryListResponse } from "@molis-ai/molis-work-contracts/services/memory";
import type { EvaluationAnswerEnd, EvaluationRecordedAnswer, EvaluationRecordedCapability, EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { EvaluationBenchFailure, collectTaskWork, makingCost, memoriesGiven, recallFailed, type EvaluationBenchResult } from "@molis-ai/molis-work-service-evaluation";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { ASSISTANT_LINE_ACTIONS, ASSISTANT_WORK_KIND, type titleWork } from "@molis-ai/molis-work-service-assistant";
import { untilAborted } from "@molis-ai/molis-work-plugin-sdk";
import { assistantServiceFor } from "../assistant/assistant-http.js";
import { learningModel } from "../memory/memory-upkeep.js";
import { ModelProviderStore, createModelProviderTables, heldTextGeneration, type ModelProviderStore as Models } from "@molis-ai/molis-work-service-models";
import { molisWorkHostProjectReference } from "../host-project-reference.js";
import type { MolisWorkLocalHostOptions } from "../project-host-options.js";
import { projectActionAvailability } from "../project-plugin-state.js";
import { capabilityKey, RoomHost } from "../room-host.js";
import { BUILTIN_PLUGIN_IDS, builtinPluginByManifestId } from "../plugin-registry.js";
import { MolisWorkProjectCatalog } from "../project-catalog.js";
import { ensureSystemAgentService } from "../system-agent-service.js";
import { installHostUiText } from "../ui-text-provider.js";
import type { LocalWebCatalogRunner } from "../web-project-settings.js";
import { hostWorkTitler } from "../work-titles.js";
import { evaluationHostErrors, recordedCapabilityErrors, recordedFailure } from "./host.js";
import { makeInStudio, onTheModel } from "./studio.js";

/** The person's model as their Host resolved it for one question: the provider's own settings, the one model to use and its key. Never written down. */
export type RoomModel = NonNullable<ReturnType<Models["resolveConfiguration"]>>;

/** How long one message may take the Assistant. A round that waits on nothing and still goes on past it is stopped. */
const TURN_MS = 6 * 60_000;
const LOOK_AGAIN_MS = 120;

/** The naming decision can stand in only while this conversation is visibly under way or waiting. */
export function conversationLeftOpen({ events, issues }: Pick<WorkLineReadResult, "events" | "issues">, workId: string, said: boolean | undefined): boolean | undefined {
  const fromAssistant = ({ source }: Pick<WorkLineReadResult["events"][number], "source">) =>
    source.provider_id === ASSISTANT_LINE_ACTIONS.events.provider_id && source.capability_id === ASSISTANT_LINE_ACTIONS.events.capability_id;
  if (issues.some(fromAssistant)) return undefined;
  const event = events.find(one => fromAssistant(one) && one.subject.kind === ASSISTANT_WORK_KIND && one.subject.id === workId && !one.along_the_way);
  if (!event) return undefined;
  if (event.placement === "active") return event.state && (WORK_LINE_UNDER_WAY_STATES.includes(event.state) || WORK_LINE_ASKING.has(event.state)) ? said : undefined;
  return event.left_open === true || said !== undefined ? event.left_open : undefined;
}

/**
 * The project's name in every room. The Assistant reads it, and a question's title may say what is scored, so it is never made from one.
 * Changing it changes what every question starts from: each shipped question then needs a new version.
 */
const PROJECT_NAME = "Project 1";
/**
 * The kinds of confirmation given on the person's behalf: an action, a plugin's operation, the next step. A command, a file edit or an MCP
 * server works on this computer, outside the room, and is refused. An action that would reach outside is stopped where it is called (`RoomHost`).
 */
const IN_THE_ROOM: ReadonlySet<string> = new Set(["tool-operation", "operation", "step-continuation"]);

/** A model list with the one model in it. The key is only in this process's memory. */
function oneModel({ provider, model, api_key }: RoomModel): Models {
  const db = openSqliteConnection(":memory:");
  createModelProviderTables(db);
  const store = new ModelProviderStore({ db, secrets: { get: () => api_key } });
  store.upsert({ ...provider, enabled: true, credential_ref: provider.credential_ref, models: [{ ...model, enabled: true }] });
  return store;
}

const withModel = (withCatalog: LocalWebCatalogRunner, models: Models): LocalWebCatalogRunner => (options, operation) => withCatalog(options, catalog =>
  operation(new Proxy(catalog, { get: (target, name) => {
    if (name === "models") return models;
    const value: unknown = Reflect.get(target, name, target);
    return typeof value === "function" ? value.bind(target) : value;
  } })));

const fits = (when: EvaluationRecordedAnswer["when"], input: unknown): boolean => Object.entries(when ?? {})
  .every(([key, value]) => input !== null && typeof input === "object" && (input as Record<string, unknown>)[key] === value);

/** Answers one capability's calls from what the question holds: each answer once and in order, then as the contract says. */
function recordedAnswers(capability: EvaluationRecordedCapability): (input: unknown) => unknown {
  const used = new Set<EvaluationRecordedAnswer>();
  return input => {
    const matching = capability.answers.filter(answer => fits(answer.when, input)), next = matching.find(answer => !used.has(answer));
    if (next) used.add(next);
    // Read again, a source that was refused is refused again: never "nothing is kept", which the Assistant would take for an empty one.
    const answer = next ?? (capability.effect === "read" ? matching.at(-1) : undefined);
    if (answer?.failure_class !== undefined) throw recordedFailure(answer.failure_class);
    if (answer) return answer.output ?? null;
    if (capability.effect === "read") throw recordedCapabilityErrors.nothing("Nothing is kept for this input", { key: "workbench.evaluation.error.recorded-nothing" });
    return { done: true };
  };
}

/**
 * The providers that answered the question's calls then, one per provider, each answering from what the question holds. They stand in for
 * plugins: registered as plugins, two of them may offer an action of the same name, as two plugins may (a system provider's name is the
 * platform's alone).
 */
function recordedProviders(capabilities: readonly EvaluationRecordedCapability[], project_id: string): readonly ActionProviderRegistration[] {
  const byProvider = new Map<string, EvaluationRecordedCapability[]>();
  for (const capability of capabilities) byProvider.set(capability.provider_id, [...byProvider.get(capability.provider_id) ?? [], capability]);
  return [...byProvider].map(([provider_id, group]) => {
    const bound = group.map(capability => {
      const read = capability.effect === "read", answer = recordedAnswers(capability);
      const definition: ActionDefinition<unknown, unknown> = { capability_id: capability.capability_id, operation: read ? "query" : "command", action: {
        title: capability.title, description: capability.description, kind: read ? "query" : "operation", effect: capability.effect, scope: "project", audiences: ["agent"],
        permissions: [], subject_kinds: [], input_schema: capability.input_schema as ActionDefinition["action"]["input_schema"] } };
      return { definition, handler: bindActionHandler(definition, async (input, context) => {
        if (!read) await context.beforeEffect();
        return answer(input);
      }) };
    });
    return { provider: { provider_id, title: group[0]!.provider_title, kind: "plugin" as const, project_id }, definitions: bound.map(item => item.definition), handlers: bound.map(item => item.handler) };
  });
}

/** A card as the person reads it: what it opens with, and each of its questions with what it offers. */
export const cardOf = ({ prompt, options, questions }: Pick<AgentPendingQuestion, "prompt" | "options" | "questions">): string => [prompt, ...(questions?.length ? questions : [{ prompt, options }])
  .flatMap(one => [...(one.prompt === prompt ? [] : [one.prompt]), ...one.options.map(option => `- ${option.label}`)])].join("\n");
const replyOf = (round: AssistantRound | undefined, below: AssistantWorkView["delegated_questions"] = []): string => round ? [
  ...round.turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).map(turn => turn.text.trim()),
  ...[...round.awaiting_input, ...below].map(cardOf),
].join("\n\n") : "";

/** What the person says to a question asked back in an earlier conversation, and how often before the question being evaluated is given up. */
const GOES_ON = "先不用管这个，我接着说。 (Never mind that, let me go on.)", ASKED_BACK = 3;
/**
 * What may be left empty is, and in the rest they write that they go on. A card that takes only one of its own options, a number, a date or an object
 * stays open: answering it would decide something for the person that they never said.
 */
function goesOn({ questions }: AgentPendingQuestion): { text: string } | { answers: AgentQuestionAnswer[] } | undefined {
  if (!questions?.length) return { text: GOES_ON };
  const answers = questions.flatMap(({ index: question, type, required, allow_other }): AgentQuestionAnswer[] => type === "choice"
    ? !required ? [{ question, indexes: [] }] : allow_other ? [{ question, indexes: [], other: GOES_ON }] : []
    : !required ? [{ question, value: null }] : type === "text" ? [{ question, value: GOES_ON }] : []);
  return answers.length === questions.length ? { answers } : undefined;
}
/** How long a round may take to be put up for learning, and to be learned. */
const TAKEN_UP_MS = 10_000, LEARNED_MS = 3 * 60_000;
/**
 * Until what was said in a round is learned. Some are not taken up at all, such as one that asks not to be remembered: those are waited for only a
 * little. One that was and did not come to its end says nothing of what the platform keeps: the question is not counted. Returns whether it was learned.
 */
async function learnedFrom(schedule: AgentScheduleCapability | undefined, key: string, signal?: AbortSignal): Promise<boolean> {
  for (const from = Date.now(); schedule;) {
    signal?.throwIfAborted();
    const task = schedule.find(key), waited = Date.now() - from;
    if (task ? task.state === "done" : waited > TAKEN_UP_MS) return !!task;
    if (task && (!["queued", "running"].includes(task.state) || waited > LEARNED_MS)) throw new EvaluationBenchFailure("failed", `An earlier message was not learned: ${task.state}`);
    await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
  }
  return false;
}

/** The action of the one built-in plugin that declares this creation entry. Without it, or with two of them, the question is wrong and does not start. */
function creatorOf(entry: string): { readonly capability_id: string; readonly provider_id: string } {
  const [found, another] = BUILTIN_PLUGIN_IDS.flatMap(provider_id => (builtinPluginByManifestId(provider_id)!.manifest.actions ?? [])
    .flatMap(({ capability_id, action }) => action.intake?.intake_id === entry ? [{ capability_id, provider_id }] : []));
  if (!found || another) throw new Error(`${found ? "Several plugins declare" : "No plugin declares"} the creation entry ${entry}`);
  return found;
}

/**
 * Does one question in an empty Home: a project with what the question names, the Assistant as it ships, the person's model. What the Assistant
 * asks to change in the room is agreed to, as the person would; anything outside it is refused. Returns what was recorded, as plain data, and
 * closes the Home; `unclosed` hears of one that would not close, and the result stands. The caller owns the directory and deletes it.
 */
export async function answerInRoom(home: string, sample: EvaluationSampleView, model: RoomModel, signal?: AbortSignal, unclosed: (error: unknown) => void = error => hostLog.warn("evaluation", "room_close_failed", error)): Promise<EvaluationBenchResult> {
  const task = sample.task!, creators = task.creates && Object.fromEntries(task.creates.map(entry => [entry, creatorOf(entry)]));
  installHostUiText();
  let withCatalog!: LocalWebCatalogRunner;
  // A platform action the question holds answers of keeps its place: the platform's own, answering with them (`recordedAnswer`).
  // Matched strictly by `(provider_id, capability_id)` so a foreign plugin capability never hijacks a platform action and sibling
  // providers sharing a `capability_id` are never dropped.
  const answered = new Set<string>(), inPlace = new Map<string, (input: unknown) => unknown>();
  const recordedAnswer: MolisWorkLocalHostOptions["recordedAnswer"] = (provider, definition) => {
    const capability = (task.capabilities ?? []).find(
      one => one.provider_id === provider.provider_id && one.capability_id === definition.capability_id,
    );
    if (!capability) return undefined;
    const key = capabilityKey(provider.provider_id, definition.capability_id);
    const answer = inPlace.get(key) ?? recordedAnswers(capability);
    inPlace.set(key, answer);
    answered.add(key);
    return async (input, caller) => {
      if (definition.action.effect !== "read") await caller.beforeEffect();
      return answer(input);
    };
  };
  // The room's Home has no model on record. The Assistant and the Studio are handed one with the catalog; a plugin asks its Host, so where one is made it is given there.
  const held = heldTextGeneration(home, model);
  const host = new RoomHost({
    homeDirectory: home, recordedAnswer, ...(task.make ? { completeText: async (prompt, options) => (await held(prompt, options)).value } : {}),
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    actionAvailability: projectActionAvailability((settings, operation) => withCatalog(settings, operation), home),
  }, answered, (action, why) => evaluationHostErrors.outside_room(`Not in the room: ${action.capability_id} (${why})`, { key: "workbench.evaluation.error.replay-blocked" }));
  // What the earlier conversations leave is drawn out with the person's model too.
  const unbind = learningModel.bind(home, held);
  try {
    withCatalog = withModel(host.configurePersonalPlanning(home, host.ensureWebCatalog(home, options => MolisWorkProjectCatalog.open(options)).withCatalog), oneModel(model));
    const system = ensureSystemAgentService(host, home, withCatalog);
    await system.ready;
    const referenceOf = (projectId: string) => withCatalog({ homeDirectory: home }, catalog => molisWorkHostProjectReference({ projectId, databasePath: catalog.getProject(projectId).database_path }));
    const project = await withCatalog({ homeDirectory: home }, async catalog => {
      // The Studio works in the person's own space: what a plugin made there can use and where it is put is that space's.
      const project_id = task.make ? PERSONAL_SPACE_PROJECT_ID : (await catalog.createProject({ display_name: PROJECT_NAME, actor_id: LOCAL_PERSON_ACTOR_ID })).project_id;
      for (const plugin_id of new Set([...task.plugins ?? [], ...Object.values(creators ?? {}).map(({ provider_id }) => provider_id)])) catalog.addProjectPlugin({ project_id, plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
      return project_id;
    });
    const reference = await referenceOf(project);
    await host.withProject(reference, () => undefined);
    const registry = host.actionRegistry(reference);
    // The rest stand in for plugins. One the room has already is refused here (`capability_duplicate`), and the question fails rather than
    // answer with the real one.
    for (const provider of recordedProviders(
      (task.capabilities ?? []).filter(capability => !inPlace.has(capabilityKey(capability.provider_id, capability.capability_id))),
      project,
    )) {
      registry.registerProvider(provider);
      for (const definition of provider.definitions) host.answered.add(capabilityKey(provider.provider.provider_id, definition.capability_id));
    }
    for (const { input, ...by } of task.setup ?? []) {
      const { capability_id, provider_id } = "creates" in by ? creators![by.creates]! : by;
      await host.actionClient(reference).invoke(await host.localPersonContext(reference, signal), { capability_id, provider_id }, input);
    }
    // The records name a memory by its ID. Its words are read before the question, so that one it has the Assistant change or forget is named too.
    const memoriesNow = async () => (await host.actionClient(reference).invoke(await host.localPersonContext(reference, signal),
      { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID }, {}) as MemoryListResponse).items;
    const named = new Map(task.setup?.length || task.before ? (await memoriesNow()).map(item => [item.memory_id, item.text]) : []);

    // A question about what becomes of the conversation has it named as in the App: that call says whether the person goes on with it, and which work item it belongs to. The others go without.
    const asks = (check: "conversation_left_open" | "conversation_in_item") => sample.expectations.some(one => one.source === "deterministic" && one.rule.check === check);
    const looksAtIt = asks("conversation_left_open"), looksWhere = asks("conversation_in_item"), titler = hostWorkTitler(home, () => heldTextGeneration(home, model));
    let naming: ReturnType<typeof titleWork> | undefined;
    const { service } = assistantServiceFor({ localHost: host, homeDirectory: home, agentHost: system.agentHost, agentReady: () => system.ready, projectReference: referenceOf,
      projectTitle: async () => PROJECT_NAME, ...(looksAtIt || looksWhere ? { workTitle: titler } : {}) });
    /** As the person's own line has it. Under way or waiting for them it is on the line in any case: then what was said of it when it was named. */
    const leftOpen = async (work_id: string, said: boolean | undefined): Promise<boolean | undefined> => {
      const line = await host.actionClient(reference).invoke(await host.localPersonContext(reference, signal), mainlineActions.line, workLineWindow()) as WorkLineReadResult;
      return conversationLeftOpen(line, work_id, said);
    };
    /** Read the actual relationships once all placement work has settled, whoever put it there. */
    const inItems = async (work_id: string): Promise<string[]> => {
      const client = host.actionClient(reference), person = await host.localPersonContext(reference, signal);
      const { targets } = await client.invoke(person, { capability_id: mainlineItemActions.holdsList.capability_id, provider_id: MAINLINE_PROVIDER_ID }, { subject: { kind: ASSISTANT_WORK_KIND, id: work_id } }) as { targets: ActionSubject[] };
      if (!targets.length) return [];
      const { mainline: { items } } = await client.invoke(person, { capability_id: mainlineItemActions.read.capability_id, provider_id: MAINLINE_PROVIDER_ID }, {}) as MainlineReadResult;
      return targets.map(({ id }) => items.find(item => item.item_id === id)?.name ?? id);
    };
    const deciding = new Set<string>();
    const settle = async (work_id: string, reviews: readonly AssistantPendingReview[]) => {
      for (const review of reviews) {
        if (deciding.has(review.review_id)) continue;
        deciding.add(review.review_id);
        await service.outcomes.decide(work_id, { review_id: review.review_id, version: review.version, decision: IN_THE_ROOM.has(review.kind) ? "approve" : "reject" });
      }
    };
    /** Until the Assistant is done with the message, has asked the person something, or has had its time. */
    const finish = async (work_id: string): Promise<EvaluationAnswerEnd> => {
      for (const until = Date.now() + TURN_MS; ;) {
        signal?.throwIfAborted();
        const view = await service.read(work_id), { state } = view.work;
        if (state === "waiting-review") await settle(work_id, view.reviews);
        else if (state === "waiting-input") return "asked";
        // A change whose effect is not known stops the round until the person has checked, and nobody in the room can: it goes no further.
        else if (state === "failed" || state === "needs-check") return "failed";
        // One that waits for something goes on by itself: what it says until then is not its answer.
        else if (state !== "running" && state !== "waiting" && state !== "unreadable") return "finished";
        if (Date.now() > until) { await service.control(work_id, { kind: "stop" }); return "timed_out"; }
        await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
      }
    };

    /** One message as the person sends it, and what the Assistant makes of it. */
    const say = async (text: string, work_id: string | undefined, more: Partial<Parameters<typeof service.send>[0]> = {}, earlier = false) => {
      const request_id = randomUUID(), sent = await service.send({ text, request_id, ...(work_id ? { work_id } : { scope: project }), ...more }, { project_ref: reference,
        ...(!earlier && (looksAtIt || looksWhere) ? { onNaming(done) { naming = done; } } : {}),
        // The person's own words, as their page sends them: without this nothing is learned of them. A question's own message is sent without it, as
        // every question was shipped.
        ...(earlier ? { original_input: { input_id: request_id, text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } } : {}) });
      return { work_id: sent.work.work_id, ended: await finish(sent.work.work_id) };
    };
    const runtime = system.agentHost.adapter("prologue"), heard: { ended: EvaluationAnswerEnd; learned: boolean }[] = [];
    const lastRun = async (work_id: string) => { const { work, rounds } = await service.read(work_id), last = rounds.at(-1); return work.session_id && last ? { run_id: last.run_id, session_id: work.session_id } : undefined; };
    for (const { turns } of task.before ?? []) {
      let earlier: string | undefined, hidden = false;
      for (const { text, incognito = false } of turns) {
        if (earlier && incognito !== hidden) service.memory.setRemembering(earlier, { incognito, no_earlier: false });
        hidden = incognito;
        const said = await say(text, earlier, !earlier && incognito ? { remembering: { incognito, no_earlier: false } } : {}, true);
        // Asked back on a card, the round waits, and whatever is typed waits behind it. The person has more to tell first, and says so there.
        for (let times = 0; said.ended === "asked" && times < ASKED_BACK; times += 1) {
          const last = (await service.read(said.work_id)).rounds.at(-1), question = last?.awaiting_input.find(one => one.answerable !== false), answer = question && goesOn(question);
          if (!last || !answer) break;
          await service.outcomes.answer(said.work_id, { run_id: last.run_id, pending_id: question.pending_id, ...(question.pending_revision === undefined ? {} : { pending_revision: question.pending_revision }), ...answer }, { project_ref: reference, stand_in: true });
          said.ended = await finish(said.work_id);
        }
        // Left open, the card holds up everything typed after it, unread and not learned: what is kept then says nothing of the platform. A round that
        // waits for a step or a sub-task ends "asked" too, and is learned from.
        if ((await service.read(said.work_id)).rounds.at(-1)?.phase === "awaiting-input") throw new EvaluationBenchFailure("failed", "An earlier conversation stayed on a card nobody could answer");
        const run = await lastRun(said.work_id);
        earlier = said.work_id;
        if (said.ended === "timed_out" || said.ended === "failed") {
          const stopped = said.ended === "failed" && run ? await runtime.read(run) : undefined;
          throw new EvaluationBenchFailure(stopped && onTheModel(stopped) ? "model_unavailable" : "failed", `An earlier conversation did not get through: ${stopped?.stop_category ?? said.ended}`);
        }
        // The next message comes minutes later in life: by then what was said has been learned.
        heard.push({ ended: said.ended, learned: !incognito && run !== undefined && await learnedFrom(runtime.schedule, `memory-learn:${earlier}:${run.run_id}`, signal) });
      }
    }
    // They were had on days gone by, and the nights after them are over too: what was put up for tonight is done now.
    for (const { key, session_id, kind, payload } of runtime.schedule?.list("memory.learn").filter(one => one.state === "queued" && one.payload.source_kind === "matter") ?? []) {
      await runtime.schedule!.cancel(key);
      const done = await runtime.schedule!.enqueue({ key: `${key}:over`, session_id, kind, payload, due_at: new Date().toISOString(), max_attempts: 2 });
      await learnedFrom(runtime.schedule, done.key, signal);
    }
    // So are the tidying and the summing up of what they left.
    if (task.before) await host.homeActionClient().invoke(await host.localPersonContext(undefined, signal), { capability_id: memoryActions.upkeep.capability_id, provider_id: MEMORY_PROVIDER_ID }, {});
    const now = task.before ? await memoriesNow() : [], words = new Map(now.map(item => [item.memory_id, item.text]));
    const kept = !task.before ? undefined : now.filter(item => !named.has(item.memory_id)).map(({ memory_id, kind, text, expires_at, pattern }) => ({ memory_id, kind, text, ...(expires_at ? { until: formatLocalDate(new Date(expires_at)) } : {}), ...(pattern ? { summed_up: pattern.rests_on.flatMap(id => words.get(id) ?? []) } : {}) }));
    for (const { memory_id, text } of kept ?? []) named.set(memory_id, text);

    const spent = makingCost(host.homeActionClient(), () => host.localPersonContext(undefined, signal), project);
    // What is written down a moment later still belongs to the stretch before.
    const countCost = () => { host.observation!.layer.flush(); return spent.upTo(Date.now() - 1_000); };
    const studio = task.make && await makeInStudio(host, home, task.make, signal, countCost), made = studio?.made;
    let work_id: string | undefined, ended: EvaluationAnswerEnd = "finished";
    const asked = Date.now();
    // There is nothing to use where nothing was put.
    for (const [index, text] of made?.installed === false ? [] : task.turns.entries()) {
      ({ work_id, ended } = await say(text, work_id, index === 0 && task.materials?.length
        ? { materials: task.materials.map(({ title, text: body }) => ({ material_id: randomUUID(), kind: "text" as const, title, text: body, explicit: true })) } : {}));
      if (ended === "timed_out" || ended === "failed") break;
    }
    const took_ms = Date.now() - asked;
    const title = naming && signal ? await untilAborted(naming, signal) : await naming;
    const left_open = looksAtIt && work_id !== undefined ? await leftOpen(work_id, title?.goes_on) : undefined;
    const in_items = looksWhere && work_id !== undefined && title?.placement_known ? await inItems(work_id).catch(() => {
      // The answer and the state of the conversation stand even when its owner cannot report the final links.
      signal?.throwIfAborted();
      return undefined;
    }) : undefined;
    const view = work_id === undefined ? undefined : await service.read(work_id), session_id = view?.work.session_id, last = view?.rounds.at(-1);
    const board = session_id ? await system.agentHost.adapter("prologue").conversationBoard?.read({ runtime_id: "prologue", session_id }) : undefined;
    // Why a round that failed stopped, as the Host classed it where it learned it: kept with the answer, never read from its words.
    const run = ended === "failed" && session_id && last ? await system.agentHost.adapter("prologue").read({ run_id: last.run_id, session_id }) : undefined;
    if (run && onTheModel(run)) throw new EvaluationBenchFailure("model_unavailable", `The round stopped on the model: ${run.stop_category}`);
    host.observation!.layer.flush();
    const homeCaller = await host.localPersonContext(undefined, signal);
    const cost = made && await spent.total(asked);
    const work = await collectTaskWork(host.homeActionClient(), homeCaller, () => host.homeActionClient(), sample, project,
      // Its team may still be at work when it is given up on: what they do is not what was done with the plugin.
      made?.installed === false ? null : task.before || made ? new Date(asked).toISOString() : undefined);
    const stopped = run?.stop_category ? { stopped: { category: run.stop_category, ...(run.model_failure ? { model_failure: run.model_failure } : {}) } } : {};
    return {
      work, model: { provider_id: model.provider.provider_id, model_id: model.model.model_id, api_format: model.provider.api_format }, ...(studio?.package ? { package: studio.package } : {}),
      answer: { reply: replyOf(last, view?.delegated_questions), ended, board: (board?.tasks ?? []).map(({ id, title, state, parent, after }) => ({ id, title, state, ...(parent ? { parent } : {}), ...(after?.length ? { after } : {}) })),
        ...(recallFailed(work) ? { recall_failed: true } : {}), memories: memoriesGiven(work).map(memory_id => ({ memory_id, ...(named.has(memory_id) ? { text: named.get(memory_id)! } : {}) })), ...(kept ? { kept, earlier: heard } : {}), ...(left_open === undefined ? {} : { left_open }), ...(in_items ? { in_items } : {}), ...(creators ? { creators } : {}), ...(made ? { made: { ...made, usage: cost! } } : {}), took_ms, ...stopped },
    };
  } finally {
    // A Home slow to close on a busy computer takes away neither the answer in hand nor the error that ended the question: the question's process
    // ends next and its directory goes with it.
    await host.close().catch(unclosed);
    unbind();
  }
}
