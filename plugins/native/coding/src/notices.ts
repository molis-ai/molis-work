import type { PluginNotificationPost } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { WorkExecutorNews, WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentRoundOver, endedOnUnknownWrite, stoppedByPerson, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_PLUGIN_ID } from "./contract.js";
import { readRound } from "./rounds.js";
import type { CodingSessionRecord } from "./store.js";
import { type CodingWaitView, heldForThem } from "./waits.js";
import { sessionTitleFor } from "./words.js";

/** The job that tells the person. It alone holds `notifications:write`: a round is followed all the same once that is taken back. */
export const CODING_TELL_JOB = "tell";

type Run = Pick<AgentRunView, "ref" | "phase" | "ended_at" | "awaiting_input" | "stop_reason_code" | "stop_category" | "error_code"> & { readonly frozen?: Pick<AgentRunView["frozen"], "continued_from"> } & Partial<Pick<AgentRunView, "activity">>;
type Host = Pick<PluginStartContext, "services">;

/** The person has to look at it before anything of it goes on. */
const lookFirst = ({ ref }: Pick<Run, "ref">): WorkExecutorNews => ({ what: "unfinished", key: `look-first:${ref.run_id}` });

const about = (session: CodingSessionRecord, key: `coding.notice.${string}`) => {
  const title = sessionTitleFor(session);
  return { title: { key, args: textArgs({ title }) }, open: { surface: CODING_PLUGIN_ID, id: session.session_id, title } };
};

/**
 * What there is to tell of a round as it stands: the question it is stopped on, or how it ended. One the person stopped is no news to them, nor what they
 * said became of a write nobody knew the outcome of: that it ended on one is told as it does. One cut off, to be checked first, has not ended: it ends as
 * `RUN_INTERRUPTED` when they close it. `cancelled` is not the person's stop, which reads `stopped`: the app closed or Coding was turned off while it went on.
 */
function newsOf(run: Run): WorkExecutorNews | undefined {
  const asked = run.phase === "awaiting-input" ? run.awaiting_input[0] : undefined;
  if (asked) return { what: "asks", key: `asks:${run.ref.run_id}:${asked.pending_id}:${asked.pending_revision ?? 0}` };
  if (run.phase === "reconcile-required") return agentRoundOver(run) ? lookFirst(run) : undefined;
  if (!agentRoundOver(run) || stoppedByPerson(run) || endedOnUnknownWrite(run) || run.error_code === "RUN_INTERRUPTED") return undefined;
  return { what: run.phase === "completed" ? "done" : "unfinished", key: `round-done:${run.ref.run_id}` };
}

/**
 * Of a round another handed over through the executor protocol (the Assistant, or a plugin through it), and of what goes on from it, whoever handed it
 * over tells what it said it would (`caller_tells`). The rest is told here, as of a round the person starts in that session. One the platform started has it
 * from the round before until Coding takes it in (`takeInRounds`).
 */
const elsewhere = (context: Host, { ref, frozen }: Pick<Run, "ref" | "frozen">, what: WorkExecutorTelling): boolean => {
  const storage = context.services?.storage, kept = readRound(storage, ref) ?? (frozen?.continued_from && readRound(storage, frozen.continued_from));
  return kept?.caller_tells?.includes(what) === true;
};

/**
 * What there is to tell of the session's latest round and is left to whoever handed it over. `wait`: what it ended to wait for, looked at once it has
 * ended. Held until the person decides, it is told like a question, but for one held as they stopped it themselves and for a round they queued.
 */
export async function newsForCaller(context: Host, run: Run, wait: () => Promise<CodingWaitView | undefined>): Promise<WorkExecutorNews | null> {
  // Broken off in the middle of something, it goes on nowhere until the person has looked at it: whoever handed it over tells them.
  if (run.phase === "reconcile-required") return elsewhere(context, run, "end") ? lookFirst(run) : null;
  const news = newsOf(run);
  if (!news) return null;
  if (news.what === "asks") return elsewhere(context, run, "asks") ? news : null;
  const open = await wait();
  if (!open) return elsewhere(context, run, "end") ? news : null;
  // The round that waits, which need not be the latest: the person may have started one beside its sub-tasks.
  const waiting = { ref: { ...run.ref, run_id: open.wait.run_id ?? run.ref.run_id } };
  return heldForThem(open) && elsewhere(context, waiting, "asks") ? { what: "held", key: `held:${open.wait.wait_id}` } : null;
}

/** The question a round is stopped on, while the session itself is marked as waiting for an answer. */
function question(session: CodingSessionRecord, run: Run): PluginNotificationPost | undefined {
  const news = newsOf(run), asked = run.awaiting_input[0];
  if (news?.what !== "asks" || !asked) return undefined;
  // A single question is told as it was asked; several, by why they are asked.
  const words = asked.questions?.length === 1 ? asked.questions[0]!.prompt : asked.prompt;
  return { channel_id: "asks", waits: true, key: news.key, ...about(session, "coding.notice.asking"), ...(words.trim() ? { body: words } : {}) };
}

/** How a round ended. */
function result(session: CodingSessionRecord, run: Run): PluginNotificationPost | undefined {
  const news = newsOf(run);
  if (!news || news.what === "asks") return undefined;
  return { channel_id: "round-done", key: news.key, ...about(session, news.what === "done" ? "coding.notice.finished" : "coding.notice.unfinished") };
}

/**
 * What the person is told of one session: a question it stopped on, that it waits for them to go on, and how its round ended (`notifications.channels`). Approvals are told by
 * the platform, from its queue. `read` answers the session as it is now. A notification that could not be told or taken down never holds up
 * the round: the session's own mark in the list says the same.
 */
export function sessionNotices(context: Host, sessionId: string, read: () => CodingSessionRecord) {
  let asking: string | undefined;
  const quietly = async (work: () => Promise<unknown> | undefined) => { try { await work(); return true; } catch { return false; } };
  const tell = (post: PluginNotificationPost) => quietly(() =>
    context.services!.background!.keep(CODING_TELL_JOB, async () => { await context.services!.notifications!.send(post); }).done);
  /** What was said of the session is over: it was answered, stopped or put away, or another round began. */
  const over = async () => { asking = undefined; await quietly(() => context.services?.notifications?.settle({ id: sessionId })); };
  return {
    over,
    /** What it asked is over; how its round ended, told already, stands. */
    async askedOver(): Promise<void> { await quietly(() => context.services?.notifications?.settle({ id: sessionId, key_prefix: "asks:" })); },
    /** They gave up this one of the things it waits for. */
    async heldOver(waitId: string): Promise<void> { await quietly(() => context.services?.notifications?.settle({ id: sessionId, key_prefix: `held:${waitId}` })); },
    /** Asked again each time the round changes: a new question is told, an answered one taken down. */
    async asks(run: Run): Promise<void> {
      if (elsewhere(context, run, "asks")) return;
      const post = question(read(), run);
      if (post?.key === asking) return;
      if (asking !== undefined) await over();
      if (post && await tell(post)) asking = post.key;
    },
    /** What it waited for is over, and only they can have it go on (`heldForThem`). It is told like a question: once for each wait, however often it comes to that. Whether that is done with. */
    async held(open: CodingWaitView, why: PluginNotificationPost["body"]): Promise<boolean> {
      const { wait_id, run_id } = open.wait;
      if (run_id !== undefined && elsewhere(context, { ref: { session_id: open.session_id, run_id } }, "asks")) return true;
      return tell({ channel_id: "asks", waits: true, key: `held:${wait_id}`, ...about(read(), "coding.notice.held"), ...(why === undefined ? {} : { body: why }) });
    },
    /** The round ended and nothing of it goes on by itself. */
    async ended(run: Run): Promise<void> {
      if (elsewhere(context, run, "end")) return;
      const post = result(read(), run);
      if (post) await tell(post);
    },
  };
}
