import { type ActionHandlerBinding, type ActionLocale, ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse, isCodedFailure, cardInputValues, dismissActionCard, isTimeZone, runActionCard, mergePromptCommands, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginRouteBinding, PluginStartContext, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingMemoryLearning } from "./start-round.js";
import { codingCharacters, type CodingCharacters } from "./characters.js";
import { codingGoalTitles, type CodingGoalTitles } from "./goal-titles.js";
import { startCodingActivation, type CodingActivation, selected } from "./route-activation.js";
import { changesetsRoutes } from "./routes-changesets.js";
import { codingExecutor } from "./executor.js";
import { codingDrafts } from "./drafts.js";
import { excerptRoutes } from "./excerpts.js";
import { codingRoundGoal } from "./goal-context.js";
import { codingOnboarding } from "./onboarding-take.js";
import { goalsRoutes, setupRoutes, worktreesRoutes } from "./routes-setup.js";
import { sessionsRoutes } from "./routes-sessions.js";
import { timelineRoutes, codingCardErrors, codingCardPorts, landRoundOffers, sessionCards } from "./routes-timeline.js";
import type { CodingSessionStore, CodingSessionRecord } from "./store.js";
import { bodyOf, codingActions, type CodingBeforeWrite, codingActionControl } from "./route-entry.js";
import { agentHostCapabilities as agent, type AgentSubagentCommand } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalPromptCommandsCapability, projectPromptCommandsCapability, type PromptCommandFile } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { rethrowIfCancelled } from "./errors.js";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { filled, text } from "./run-inputs.js";
import { codingErrors } from "./words.js";
import { readCitedSource } from "./materials.js";
import { setTimeout } from "node:timers/promises";
import { readCodingSessions } from "./session-observation.js";
import { besideRoutes } from "./routes-beside.js";
import type { CodingSessionState } from "./projection.js";

export { planContinuesAfterTalk } from "./routes-timeline.js";


/**
 * What every route and background loop of one activation runs with. Nothing in it is lent by the Host: the session store is opened from
 * `services.database` (its own library in the partition), models come from `services.model`, and Goal titles and Characters are read through the public actions
 * Goals and Characters answer (PG-047, PG-086, PG-091).
 */
export interface CodingExecution {
  readonly sessions: CodingSessionStore;
  readonly models: ReturnType<typeof codingModels>;
  readonly goalTitles: CodingGoalTitles;
  readonly characters: CodingCharacters;
  savedHistoryView?(json:string):import('@molis-ai/molis-work-contracts/services/agent-host').AgentSavedHistoryView;
  /** The language of the page this call came from (route calls only): what a handler sends back to show is worded in it. */
  readonly locale?: ActionLocale;
}

// A refused answer's problems (or structured recovery details such as unreadable materials), for the Host/page to show.
const problemsOf = (error: unknown) => {
  const { problems, questions, details } = error as { problems?: unknown; questions?: unknown; details?: unknown };
  if (Array.isArray(problems)) return { details: { problems, ...(Array.isArray(questions) ? { questions } : {}) } };
  if (isRecord(details)) {
    return { details: Array.isArray(questions) ? { ...details, questions } : details };
  }
  return {};
};

// Every coded failure answers through the SDK's `actionErrorResponse` edge: uncoded internal errors stay 500 without leaking raw details.
const failure = (error: unknown) => {
  const response = actionErrorResponse(error);
  if (!isCodedFailure(error)) return response;
  const extra = problemsOf(error);
  return extra.details && !response.body.details
    ? { status: response.status, body: { ...response.body, ...extra } }
    : response;
};

/**
 * Routes for the workbench, and the owner-bound actions the Runtime instance redeems for Coding's business surface.
 * Coding owns intent and organization; execution is always obtained through Host capabilities. Each resource's routes
 * are in their own file (routes-*.ts) and share one activation (route-activation.ts). `goalTitles` is the one cache the page's
 * synchronous directory and the routes share (plugin.ts); a caller with none gets its own.
 */
export function codingSurface(context: PluginStartContext, sessions: CodingSessionStore, goalTitles: CodingGoalTitles = codingGoalTitles(context)): {
  routes: PluginRouteBinding[]; actions: ActionHandlerBinding[];
  /** `onContinue`: a round the person queued may begin. */
  startQueued: CodingActivation["waits"]["startByItself"];
} {
  const actions: ActionHandlerBinding[] = [];
  const execution: CodingExecution = { sessions, models: codingModels(context), goalTitles, characters: codingCharacters(context), savedHistoryView: context.services?.savedHistory?.view };
  const activation = startCodingActivation(context, execution, actions, failure);
  const routes = [subtaskConversationRoutes, worktreesRoutes, changesetsRoutes, goalsRoutes, setupRoutes, sessionsRoutes, besideRoutes, timelineRoutes, cardsRoutes, imageRoutes, excerptRoutes, sourceRoutes, commandRoutes].flatMap(group => group(activation));
  // The work-executor roles have no route: they answer through the handlers just made.
  codingExecutor(activation);
  codingDrafts(activation);
  codingOnboarding(activation);
  actions.push(codingRoundGoal(activation));
  codingMemoryLearning(activation);
  startCodingObservation(activation);
  return { routes, actions, startQueued: activation.waits.startByItself };
}

// Merged from routes-cards.ts
/** The zone the person works in, as their page says; a name the platform does not know is none. */
function zoneOf(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 64) return undefined;
  return isTimeZone(value) ? value : undefined;
}

/**
 * Coding routes for a session's cards (specs/ai-interaction-experience D25): the person runs one exactly as shown, with
 * their changes to its open fields, or puts it away. The card is claimed before it runs, so a second click runs nothing.
 */
export function cardsRoutes(a: CodingActivation): PluginRouteBinding[] {
  const card = async (request: PluginRouteRequest, record: CodingSessionRecord, beforeWrite: CodingBeforeWrite) => {
    let cards = sessionCards(a.context, record.session_id);
    if (!cards.some(entry => entry.card_id === request.params.cardId) && record.runtime_session_id) {
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      const runs = await Promise.all(snapshot.runs.map(run => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, run])));
      cards = await landRoundOffers(a.context, record, runs, beforeWrite, true);
    }
    return cards.find(entry => entry.card_id === request.params.cardId) ?? (() => { throw codingCardErrors.card_unknown("Suggestion not found in the session", { key: "coding.error.card-missing" }); })();
  };
  return [
    a.route("coding.card-run", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request), zone = zoneOf(body.time_zone), { revision, values } = body;
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 ||
          values !== undefined && (!values || typeof values !== "object" || Array.isArray(values))) {
        throw codingErrors.invalid("Invalid card confirmation", { key: "common.error.invalid" });
      }
      const held = await card(request, record, beforeWrite);
      return { card: await runActionCard(held, { revision, values: cardInputValues(values, zone, held) }, codingCardPorts(a.context, record, held, beforeWrite, zone)) };
    }),
    a.route("coding.card-dismiss", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), held = await card(request, record, beforeWrite);
      return { card: dismissActionCard(held, codingCardPorts(a.context, record, held, beforeWrite).store) };
    }),
  ];
}

// Merged from routes-commands.ts
/**
 * Prompt commands (Coding A2, docs/design/coding-daily-basics scheme A): the project's, from the round's workspace (`.molis/commands`,
 * then `.claude/commands`, `commands.project.list@1`), and the person's own from their home directory (`commands.personal.list@1`), each
 * read by the Host in one call. On a name clash the project's wins. A command is only prompt text: the page fills it with what was typed
 * and sends it as the task, with no permission, tool or model from the file. A file that cannot be read is listed with why, and the others still work.
 */

export type CodingPromptCommand = PromptCommandFile & { readonly origin: "project" | "mine" };

export const commandRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  a.route("coding.commands", async (request, _api, _execution, beforeWrite) => {
    const actions = codingActions(a.context, beforeWrite), workspace = typeof request.query?.workspace === "string" ? request.query.workspace : "";
    // An empty folder is a successful read. Keep the other source available without reporting why a read failed.
    const failed = (error: unknown) => { rethrowIfCancelled(error); return null; };
    const [project, mine] = await Promise.all([workspace ? actions.invoke(projectPromptCommandsCapability, { workspace_id: workspace }).then(found => found.commands, failed) : [],
      actions.invoke(personalPromptCommandsCapability, {}).then(found => found.commands, failed)]);
    const commands = mergePromptCommands<CodingPromptCommand>((project ?? []).map(one => ({ ...one, origin: "project" as const })), (mine ?? []).map(one => ({ ...one, origin: "mine" as const })));
    const unread = [...(project ? [] : ["project"]), ...(mine ? [] : ["mine"])];
    return { commands, ...(unread.length ? { unread } : {}) };
  }),
];

// Merged from routes-images.ts
/**
 * Pictures in the composer (Coding A3, docs/design/coding-daily-basics scheme A). A picture pasted or dropped is kept by the platform's
 * material service as this installation's conversation attachment (platform capability audit §6), so it is the same after a restart
 * and can be looked at again like a material; the round gets only its reference, and the Agent Host reads the bytes for the model.
 */

/** The largest picture a round takes; a larger one is shrunk on the page first, at the person's word. */
export const IMAGE_MAX_BYTES = CONVERSATION_ATTACHMENT_LIMITS.image_bytes;
/** Base64 of the largest picture, with room for its padding. */
const DATA_MAX = Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 4; // under the action schema's 7 000 000

export const imageRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  // Keep one picture: the platform reads its type from the bytes; anything that is not a picture the model can be shown is refused.
  a.route("coding.attachments", async (request, _api, execution) => {
    selected(a, request, execution);
    const body = bodyOf(request), attach = a.context.services?.materials?.attach;
    if (!attach) throw codingErrors.invalid("Image service is missing", { key: "common.error.invalid" });
    const name = filled(body.name, "coding.field.image"), data = text(body.data, "coding.field.image", DATA_MAX);
    if (Math.floor(data.length * 3 / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) > IMAGE_MAX_BYTES) throw codingErrors.invalid("Image exceeds the size limit", { key: "coding.server.image-too-large", args: { mb: 5 } });
    const signal = request.execution?.signal;
    const kept = await attach({ file_name: name, data_base64: data }, { signal, expected_kind: "image" });
    if (kept.kind !== "image" || !(CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(kept.media_type)) throw codingErrors.invalid("Unsupported image type", { key: "coding.server.image-only" });
    return { image: { title: kept.title, media_type: kept.media_type, byte_length: kept.byte_length, attachment: kept.ref } };
  }),
  // One read of the round, then its attachments. Agent Host checks which session owns the round.
  a.route("coding.round-images", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), read = a.context.services?.materials?.readAttachment;
    if (!read) throw codingErrors.invalid("Image service is missing", { key: "common.error.invalid" });
    if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
    const run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, { session_id: session.session_id, run_id: request.params.runId! }]);
    const images = [];
    for (const image of run.frozen.image_materials ?? []) {
      try {
        const content = await read(image.attachment, { as: "image" });
        images.push({ material_id: image.material_id, title: image.title, media_type: content.image!.media_type, data: Buffer.from(content.image!.bytes).toString("base64") });
      } catch (error) {
        if (!(error instanceof ActionError) || !["material.attachment.not_found", "material.attachment.unreadable", "material.attachment.not_image"].includes(error.code)) throw error;
      }
    }
    return { images };
  }),
];

// Merged from routes-sources.ts
/**
 * A source an answer cites (91-4 CUI-11), read when the person opens its marker or the list at the answer's end. Only a material the
 * round gave a citation address is read, at the revision the round read; the Agent Host checks which session owns the round.
 */
export const sourceRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  a.route("coding.cited-source", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), id = request.query.material;
    if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
    const run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, { session_id: session.session_id, run_id: request.params.runId! }]);
    // Only a material the Host addressed for this round's answer (its frozen `cite`) is read here.
    const material = run.frozen.text_materials.find(item => item.material_id === id && item.cite);
    if (!material?.material_ref || !material.read_revision) throw codingErrors.invalid("Material is not cited by this round", { key: "coding.citation.not-cited" });
    return { title: material.title ?? "", ...await readCitedSource(a.context, material.material_ref, material.read_revision, codingActionControl(beforeWrite)) };
  }),
];

// Merged from routes-subtask-conversation.ts
/** Coding supplies only its owned parent reference. The Host owns child history, admission and original requests. */
export function subtaskConversationRoutes(a: CodingActivation): PluginRouteBinding[] {
  const target = (request: PluginRouteRequest, execution: CodingExecution) => {
    const record = selected(a, request, execution);
    if (!record.runtime_session_id) throw codingErrors.invalid("Session has no subtasks", { key: "coding.server.no-subtasks" });
    return { sessionId: record.session_id, session: { runtime_id: record.runtime_id, session_id: record.runtime_session_id },
      run: { session_id: record.runtime_session_id, run_id: text(request.params.runId, "coding.field.original-run") },
      child: text(request.params.childId, "coding.field.subtask") };
  };
  return [
    a.route("coding.read-subtask-conversation", async (request, api, execution) => {
      const { session, run, child } = target(request, execution);
      return api.invoke(agent.readSubagentConversation, [session, run, child]);
    }),
    a.route("coding.wait-subtask-conversation", async (request, api, execution) => {
      const { session, run, child } = target(request, execution);
      return api.invoke(agent.waitSubagentConversation, [session, run, child, request.query.since ?? null, Number(request.query.timeout ?? 25_000)]);
    }),
    a.route("coding.check-subtask-request", async (request, api, execution) => {
      const { session, run, child } = target(request, execution);
      return api.invoke(agent.checkSubagentRequest, [session, run, child, text(request.query.request_id, "coding.field.original-run")]);
    }),
    a.route("coding.command-subtask", async (request, api, execution) => {
      const { sessionId, session, run, child } = target(request, execution);
      // The public Host Action validates this payload. Its original input is the protected route envelope, never this cast.
      const command = bodyOf(request) as AgentSubagentCommand, result = await api.invoke(agent.commandSubagent, [session, run, child, command]);
      if (result.state === "applied") a.subtasks.follow(sessionId, session, run, child);
      if (result.state !== "not-applied" || !result.problems || command.kind !== "answer") return result;
      const questions = await api.invoke(agent.readSubagentConversation, [session, run, child]).then(value => value.questions.find(question => question.pending_id === command.pending_id)?.questions).catch(() => undefined);
      return { ...result, details: { problems: result.problems, ...(questions ? { questions } : {}) } };
    }),
  ];
}

// Merged from observation-job.ts
/** The states a round leaves behind: what becomes of the session next begins with a write of Coding's own. */
const AT_REST: ReadonlySet<CodingSessionState> = new Set(["idle", "done", "failed", "stopped", "cancelled"]);

/**
 * Independently refresh derived directory facts, even when no page polls Coding. Queries never keep this job. It looks for as long as
 * something is on its way (a round, a wait, a command left running) and once after Coding itself wrote a session; with everything at rest
 * it only reads Coding's own rows, so a project left alone can go to sleep.
 */
export function startCodingObservation(a: CodingActivation): void {
  const { context, execution, projectId } = a, api = context.services?.actions;
  if (!api || !context.services?.background) return;
  const watch = (job: string, inspect: () => { snapshot: string | null; commands?: boolean },
    look: (beforeWrite: CodingBeforeWrite, unread: () => void) => Promise<unknown>) => context.services!.background!.keep(job, async control => {
    const beforeWrite = Object.assign(control.beforeEffect, { assert_current: control.assert_authority_current, signal: control.signal });
    let seen: string | null = null;
    let retry: { snapshot: string; interval: number; remaining: number } | undefined;
    while (!control.signal.aborted) {
      await setTimeout(5_000, undefined, { signal: control.signal, ref: false });
      let now: string | null = null, whole = true;
      try {
        const { snapshot, commands } = inspect();
        now = snapshot;
        if (now !== null && now === seen && !commands) continue;
        if (commands || retry?.snapshot !== now) retry = undefined;
        if (retry && retry.remaining > 0) { retry.remaining--; continue; }
        await look(beforeWrite, () => { whole = false; });
      } catch {
        // Leave the last recorded facts intact; a later observation can recover without a page reopening.
        if (control.signal.aborted) return;
        whole = false;
      }
      // Only the starting snapshot was read. A wait can end after its status was read and before the open waits are read.
      seen = whole ? now : null;
      if (whole || now === null) retry = undefined;
      else {
        // Retry once on the next tick. A persistently unreadable idle project backs off to once a minute (12 ticks).
        const interval: number = retry ? Math.min(12, retry.interval * 2) : 1;
        retry = { snapshot: now, interval, remaining: interval - 1 };
      }
    }
  });
  const onItsWay = (record: CodingSessionRecord) => !AT_REST.has(record.state) || a.following.has(record.session_id) || a.busy.has(record.session_id);
  const job = watch("observe", () => {
    const started = execution.sessions.list(projectId).filter(record => record.runtime_session_id);
    if (started.some(onItsWay)) return { snapshot: null };
    // A background command needs a check while present, but its last read already tells us when it has ended.
    return { snapshot: JSON.stringify(started.map(record => [record.session_id, record.updated_at])),
      commands: started.some(record => execution.sessions.backgroundOf(record.session_id) !== null) };
  }, (beforeWrite, unread) => readCodingSessions(a, execution, beforeWrite, true, unread));
  void job.done.catch(() => {}); // The platform ends it on stop or withdrawal; there is no business failure record.
  const goals = () => [...new Set(execution.sessions.list(projectId).flatMap(record => record.goal_id ? [record.goal_id] : []))].sort();
  try {
    // A page reads the titles as they are now; what is kept for the next start is read when a session is attached to another Goal.
    const goalJob = watch("observe-goals", () => ({ snapshot: JSON.stringify(goals()) }), beforeWrite => execution.goalTitles.read(goals(), beforeWrite, true));
    void goalJob.done.catch(() => {});
  } catch {
    // goals:read is optional: Coding keeps observing sessions even when Goals is absent or ungranted.
  }
}

// Merged from models.ts
/** A model the person can pick for a round, as the page lists it. */
export interface CodingModelChoice { provider_id: string; model_id: string; label: string;
  /** The person marked this model as taking a reasoning effort; only then is one offered and sent. */
  reasoning_effort?: boolean;
  /** What the person marked in model settings: true sees pictures, false does not; absent when unmarked (decision 51: sent, with a note). */
  vision?: boolean }

/**
 * The models Coding offers, and whether one can run now: both come from `services.model` (PG-047), which holds the one list the
 * platform keeps for every plugin, so Coding has no list of its own to disagree with it (V-13). Coding declares `model:read` and
 * not `model:invoke`: it lists and checks models for the Agent runtime, which makes the call itself, and `complete()` stays
 * unavailable to it. A Host with no Home lends no model service; the list is then empty and no model can be chosen.
 */
export function codingModels(context: PluginStartContext) {
  const service = () => context.services?.model;
  const list = (): readonly CodingModelChoice[] => (service()?.choices() ?? []).map(({ provider_id, model_id, label, reasoning_effort, vision }) =>
    ({ provider_id, model_id, label, reasoning_effort, ...(vision === undefined ? {} : { vision }) }));
  return {
    list,
    /**
     * The model a new session starts with: the first listed, and none when a call that names none has no model now. While the platform's models
     * are in use and cannot be, the person's own are listed to be picked, never taken by themselves.
     */
    starting: (): CodingModelChoice | null => service()?.availability().available ? list()[0] ?? null : null,
    /** A round that names no model goes by the person's default. While there is none, the platform's own reason is kept: which connection to restore, or that none is set up. */
    requireDefault(): void {
      const state = service()?.availability();
      if (!state) throw new ActionError("actions.model_required", "No model available for the round", { text_key: "common.error.model-required" });
      if (!state.available) throw actionErrorFromAvailability(state);
    },
    /** A queued round and a round starting now use the same choice and keep the platform's refusal intact. */
    requireChoice(providerId: unknown, modelId: unknown): CodingModelChoice {
      const model = list().find(entry => entry.provider_id === providerId && entry.model_id === modelId);
      const state = model && service()?.availability(model);
      if (!model || !state) throw new ActionError("actions.model_required", "No model available for the round", { text_key: "common.error.model-required" });
      if (!state.available) throw actionErrorFromAvailability(state);
      return model;
    },
  };
}
