import { CODING_PLUGIN_ID } from "./contract.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type OverviewBackgroundTaskRow, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindOwnerPluginAction, defineBackgroundTasksAction, type ActionHandlerBinding, type BackgroundTask, type BackgroundTaskCollection, type BackgroundTaskPhrase } from "@molis-ai/molis-work-plugin-sdk";
import type { StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodingBackgroundSession, CodingSessionStore } from "./store.js";
import { sessionTitleFor } from "./session-title.js";

const PENDING_REVIEW_SESSIONS_PER_QUERY = 500;

/**
 * Coding's part of the table of background tasks (PG-043, S-49, specs/work-line §6): the Host asks this query in every open
 * project and shows what it answers; it knows nothing about Coding. The sessions come from the recorded states Coding keeps
 * current while a round runs, so nothing here opens a runtime, calls a model or writes. A session is the event its rounds are
 * done for, so each row serves its own session.
 */
const rawCodingBackgroundTasks = defineBackgroundTasksAction("coding.background.tasks", ["coding_session"], "Coding 后台任务", ["artifact:read"]);
export const codingBackgroundTasks = { ...rawCodingBackgroundTasks, action: { ...rawCodingBackgroundTasks.action, owner_only: true as const, title_text: { key: "coding.action.background-tasks.title" }, description: "Read active or waiting Coding session states in this project for the background tasks list.", description_text: { key: "coding.action.background-tasks.description" } } };

/** The standing of a session whose round is under way or waiting, in the words the page has translations for. */
export const CODING_STANDING: Readonly<Record<string, string>> = { running: "coding.home-background.in-progress", paused: "coding.home-background.paused", "waiting-answer": "coding.home-background.waiting-for-your-answer", "waiting-approval": "coding.home-background.waiting-for-your-review", "reconcile-required": "coding.home-background.needs-checking", queued: "coding.home-background.queued" };
export const codingStanding = (state: string) => CODING_STANDING[state] ? uiText.text(CODING_STANDING[state]!) : undefined;
/** The standings in which the session waits on the person, not on the model. */
const WAITING = new Set(["paused", "waiting-answer", "waiting-approval", "reconcile-required", "queued"]);
/** The state ring's value for each standing; a round that ended with steps still held shows as ended. */
export const CODING_RING: Readonly<Record<string, StateRingState>> = { running: "running", paused: "paused", "waiting-answer": "answer", "waiting-approval": "approval", "reconcile-required": "verify", queued: "queued" };

/**
 * The session's row in the partition's overview (specs/unified-partition-plugins §6.1「主库摘要表」, V17, batch 108), written by the store in
 * the same transaction as the session: the ring's state, whether it waits on the person, and where it opens. The step words, the stop
 * commands and the held reviews are not in it; opening the row reads them in the project. A round recorded as under way before the Home
 * started again was cut off: the overview reads that from the row's time, as it does for every plugin's rows.
 */
export function codingOverviewRow(session: CodingBackgroundSession): OverviewBackgroundTaskRow {
  const mine = session.steps?.mine ?? 0;
  const base = session.untitled
    ? tryUiText("coding.session.new-title")
    : session.title.trim() || tryUiText("coding.session.untitled");
  const title = (base && session.delegated ? tryUiText("coding.session.delegated-title", { title: base }) ?? base : base) || session.session_id;
  return { row_id: session.session_id, title, state: mine && session.state !== "running" ? "answer" : CODING_RING[session.state] ?? "round-ended",
    waiting: WAITING.has(session.state) || mine > 0, updated_at: session.updated_at,
    ...(/^[A-Za-z0-9._:-]{1,200}$/.test(session.session_id) ? { open: { surface: CODING_PLUGIN_ID, id: session.session_id } } : {}) };
}

/**
 * `startedAt` is when the Home process started. A round does not survive that: one recorded as under way before then was cut off, so
 * its session is really waiting to be checked, and opening it shows what happened. Stopping and starting Coding again does not cut a
 * round: that stops only this activation's background jobs (the follower and the wake loop, PG-038, S-52) while the round stays in the
 * Home-level agent host, so an activation that started later says nothing about a round (plugin.ts takes the process's start). A queued
 * round has not started, so it was not cut off.
 */
function codingBackgroundTasksOf(sessions: readonly CodingBackgroundSession[], startedAt: string, reviewIds: ReadonlyMap<string, string[]>): BackgroundTask[] {
  return sessions.map(session => {
    const beforeRestart = session.active && !["reconcile-required", "queued"].includes(session.state) && session.updated_at < startedAt;
    const mine = session.steps?.mine ?? 0, subtasks = session.steps?.subtasks ?? 0, unowned = session.steps?.unowned ?? 0;
    // A step the person holds waits on them even after the round ended.
    const shown = beforeRestart ? "reconcile-required" : session.state;
    const holders: BackgroundTaskPhrase[] = [...mine ? [{ text: uiText.text("coding.home-background.n-steps-with-you", { n: mine }) }] : [], ...subtasks ? [{ text: uiText.text("coding.home-background.n-steps-with-subtasks", { n: subtasks }) }] : [],
      ...unowned ? [{ text: uiText.text("coding.home-background.n-unclaimed-steps", { n: unowned }) }] : []];
    const ended = holders.length || session.commands?.length ? uiText.text("coding.home-background.the-round-ended") : session.state;
    const subject = { kind: "coding_session", id: session.session_id };
    const agentSession = shown === "waiting-approval" ? session.runtime_session_id : undefined;
    const ids = agentSession ? reviewIds.get(agentSession) : undefined;
    const title = sessionTitleFor(session);
    return { subject, title, state: mine && shown !== "running" ? "answer" : CODING_RING[shown] ?? "round-ended", updated_at: session.updated_at,
      waiting: !beforeRestart && (WAITING.has(session.state) || mine > 0),
      step: { text: beforeRestart ? uiText.text("coding.home-background.this-did-not-finish-before-the-service") : codingStanding(session.state) ?? ended }, details: holders,
      executor: { kind: "plugin", label: uiText.text("coding.directory.name") }, serves: [subject], scope: "project",
      // Stopping one is the same reviewed stop the session's own panel offers, as Coding's own action.
      commands: (session.commands ?? []).map(command => ({ role: "stop", action: { capability_id: "coding.background.stop" },
        input: { session_id: session.session_id, task_id: command.task_id }, summary: command.summary })),
      decisions: [],
      ...(agentSession && ids?.length ? { held_reviews: { session_id: agentSession, ids } } : {}),
      open: { kind: "item", surface: CODING_PLUGIN_ID, id: session.session_id, title: title || uiText.text("coding.home-background.open-session"), label: uiText.text("coding.home-background.open-session") } };
  });
}

/** Read all waiting sessions through the review owner's batched lookup. */
export async function pendingReviewsBySession(waiting: readonly string[], read: (sessions: string[]) => Promise<{ session_id: string; ids: string[] }[]>) {
  const reviews = new Map<string, string[]>();
  for (let first = 0; first < waiting.length; first += PENDING_REVIEW_SESSIONS_PER_QUERY) {
    const batch = await read(waiting.slice(first, first + PENDING_REVIEW_SESSIONS_PER_QUERY));
    for (const { session_id, ids } of batch) reviews.set(session_id, ids);
  }
  return reviews;
}

export function codingBackgroundTasksHandler(context: PluginStartContext, sessions: CodingSessionStore, startedAt: string): ActionHandlerBinding {
  return bindOwnerPluginAction(context, codingBackgroundTasks, async (): Promise<BackgroundTaskCollection> => {
    const rows = sessions.backgroundSessions();
    const waiting = rows.flatMap(row => row.state === "waiting-approval" && row.updated_at >= startedAt && row.runtime_session_id ? [row.runtime_session_id] : []);
    const actions = context.services?.actions;
    if (waiting.length && !actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
    const reviews = actions
      ? await pendingReviewsBySession(waiting, batch => actions.invoke(agentHostCapabilities.listPendingReviewIds, [batch]))
      : new Map<string, string[]>();
    return { source: { surface: CODING_PLUGIN_ID, title: uiText.text("coding.directory.name"), icon: "code" },
      tasks: codingBackgroundTasksOf(rows, startedAt, reviews) };
  });
}
