import type { ActionHandlerBinding, ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus, isCodedFailure } from "@molis-ai/molis-work-plugin-sdk";
import type { HostAgentContinuationReadyPayload, PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingMemoryLearning } from "./memory-learning.js";
import { codingCharacters, type CodingCharacters } from "./character-source.js";
import { codingGoalTitles, type CodingGoalTitles } from "./goal-titles.js";
import { codingModels } from "./models.js";
import { startCodingActivation } from "./route-activation.js";
import { cardsRoutes } from "./routes-cards.js";
import { changesetsRoutes } from "./routes-changesets.js";
import { delegationsRoutes } from "./routes-delegations.js";
import { codingExecutor } from "./executor.js";
import { bindPlanProposal } from "./plan-proposal.js";
import { codingOnboarding } from "./onboarding-take.js";
import { goalsRoutes } from "./routes-goals.js";
import { commandRoutes } from "./routes-commands.js";
import { imageRoutes } from "./routes-images.js";
import { sessionsRoutes } from "./routes-sessions.js";
import { setupRoutes } from "./routes-setup.js";
import { timelineRoutes } from "./routes-timeline.js";
import { subtaskConversationRoutes } from "./routes-subtask-conversation.js";
import { writersRoutes } from "./routes-writers.js";
import type { CodingSessionStore } from "./store.js";
import { codingText } from "./words.js";
import { startCodingObservation } from "./observation-job.js";

export { planContinuesAfterTalk } from "./routes-timeline.js";
export { DEFAULT_SESSION_TITLE } from "./session-title.js";

export type { CodingModelChoice } from "./models.js";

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
  if (details && typeof details === "object" && !Array.isArray(details)) {
    return { details: Array.isArray(questions) ? { ...details, questions } : details };
  }
  return {};
};

// Every code Coding names carries its kind, so a coded failure answers by kind (D26) as the SDK's edge does. A plain error
// (Coding's own checks of what the page sent) stays a caller's mistake.
const failure = (error: unknown) => {
  const code = (error as { code?: string }).code;
  return { status: isCodedFailure(error) ? actionHttpStatus(error) : 400,
    body: { error: error instanceof Error ? error.message : codingText("coding.server.failed"), ...(code ? { code } : {}), ...problemsOf(error) } };
};

/**
 * Routes for the workbench, and the owner-bound actions the Runtime instance redeems for Coding's business surface.
 * Coding owns intent and organization; execution is always obtained through Host capabilities. Each resource's routes
 * are in their own file (routes-*.ts) and share one activation (route-activation.ts). `goalTitles` is the one cache the page's
 * synchronous directory and the routes share (plugin.ts); a caller with none gets its own.
 */
export function codingSurface(context: PluginStartContext, sessions: CodingSessionStore, goalTitles: CodingGoalTitles = codingGoalTitles(context)): {
  routes: PluginRouteBinding[]; actions: ActionHandlerBinding[];
  /** `host.agent.continuation.ready@1`: one of this installation's sessions may go on; the runtime's wake loop reads again. */
  continuationReady(payload: HostAgentContinuationReadyPayload): void;
} {
  const actions: ActionHandlerBinding[] = [];
  const execution: CodingExecution = { sessions, models: codingModels(context), goalTitles, characters: codingCharacters(context), savedHistoryView: context.services?.savedHistory?.view };
  const activation = startCodingActivation(context, execution, actions, failure);
  const routes = [subtaskConversationRoutes, writersRoutes, changesetsRoutes, goalsRoutes, setupRoutes, sessionsRoutes, timelineRoutes, delegationsRoutes, cardsRoutes, imageRoutes, commandRoutes].flatMap(group => group(activation));
  // The work-executor roles have no route: they answer through the handlers just made.
  codingExecutor(activation);
  codingOnboarding(activation);
  actions.push(bindPlanProposal(context, sessions));
  codingMemoryLearning(activation);
  startCodingObservation(activation);
  return { routes, actions, continuationReady: payload => activation.waits.continuationReady(execution, payload.runtime_id, payload.request_key) };
}
