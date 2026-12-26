import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentContinuationStartAnswer, AgentContinuationStarter, AgentContinuationStartRequest, AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CollaborationHost, ExactRef, Runtime } from "@prologue/sdk";
import { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";

/**
 * Molis's side of the SDK's collaboration: the check the Runtime asks for before each child it dispatches, and the Host's
 * answer when a continuation may start by itself. The boards, their cells, waits and continuations are the SDK's; where a
 * round stands is the conversation board's (prologue-conversation-board.ts).
 */

const STARTS = new WeakMap<Runtime, { readonly claimed: Pick<ReadonlyMap<string, unknown>, "has">; readonly asked: ReadonlyMap<string, AskedContinuation>; still(next: DueContinuation): boolean; stopped(next: DueContinuation): Promise<boolean> }>();
/**
 * The continuations the runtime asked the Host to start and still waits for, by request key: while one is being started its claim is the
 * Host's, so the round started for it binds to it.
 */
export const hostStarting = (runtime: Runtime, key: string) => STARTS.get(runtime)?.claimed.has(key) === true;
/** What the Host is having this very session go on from now, if anything. */
export const goingOnFrom = (runtime: Runtime, sessionId: string) => STARTS.get(runtime)?.asked.get(sessionId);
/** Whether that is still there to go on from: a round of the person's may have taken it up while this one was prepared. */
export const stillThere = (runtime: Runtime, next: DueContinuation) => STARTS.get(runtime)?.still(next) === true;
/** Whether a stop of the person's holds it for them now: they may have stopped a round of the session since the Host asked for this one. */
export const heldByStop = async (runtime: Runtime, next: DueContinuation) => await STARTS.get(runtime)?.stopped(next) === true;

/** Who owns a session: its project and installation (the session index's record). */
type SessionOwnerOf = (sessionId: string) => Promise<{ project_id: string; plugin_id: string; install_id: string } | undefined>;

/** A continuation that may go on by itself now, as the boards hold it. */
export type DueContinuation = Pick<AgentContinuationStartRequest, "session_id" | "request_key" | "wait_id" | "taskboard_id" | "node_id">;
/** One the Host asked about, and the person's pick of a role as it did. */
type AskedContinuation = DueContinuation & { readonly saw_pick: string | undefined };
/** How a session stands as the Host asks: the rounds it went on with alone, whether a stop of the person's came last, and their pick of a role. */
interface Standing { readonly alone: number; readonly stopped: boolean; readonly picked?: string | undefined }

/** What the boards say of a continuation. */
export interface ContinuationKinds {
  /** A round the person queued: it is theirs, not one more alone. */
  queued(next: DueContinuation): boolean;
  /** It waits for the sub-tasks the session has at work in the background, not all of them stopped. */
  subtasks(next: DueContinuation): boolean;
  /** What it is over with waits for the rest of what the same round sent off: they come back together. */
  gathering(next: DueContinuation): boolean;
  /** How it stands on its step; undefined once that goes on from another, or is gone. */
  state(next: DueContinuation): AgentContinuationView["state"] | undefined;
}

/** Why a start was refused: its code, and the dictionary's words for it. */
type Refusal = Extract<AgentContinuationStartAnswer, { refused: unknown }>["refused"];

/** The first and the longest pause before asking again about a session nothing will tell of. */
const AGAIN_MS = { first: 2_000, most: 30_000 };

/**
 * The Host's side of a session going on by itself (specs/work-line/spec.md, result return; S-continuation-start). The composition root
 * serves one starter; until it does, or after it withdraws it, every ask is answered `later` and the continuation stays eligible.
 *
 * The runtime asks when a wait is over and its session is idle, and asks again only after that session's next round. So what waited for
 * the starter itself, for its owner to run again, for a send that never became a round, or for what the round that took it up was not told
 * is asked for from here, the same way and one session at a time. It could ask again by itself after a pause, but only for what it asked about and the
 * board has as still to go on; so that is done here for all of it, and the runtime is never told to.
 */
export function createContinuationStarts(ownerOf: SessionOwnerOf, standing: (sessionId: string) => Promise<Standing>, hasRun: (sessionId: string, runId: string) => Promise<boolean>) {
  let starter: AgentContinuationStarter | undefined, due: ((sessionId?: string) => DueContinuation[]) | undefined, kinds: ContinuationKinds | undefined, closed = false;
  const starting = new Map<string, DueContinuation>(), asking = new Map<string, AskedContinuation>();
  /**
   * What was asked about and is still to go on, by request key: the runtime, told "later", asks for it no more.
   * - `later`: whoever has something new to go on from asks again (`again`).
   * - `untold`: a round took it up without being told all of it. The board has it as taken up, so only this says that it is still to go on.
   * - `refused`: the person's, with why. The runtime is told "later" all the same: its own word for a refusal closes the continuation to every
   *   round but a new wait's, and this one stays ready for the person, for their next round, and for one more try after a restart.
   */
  const kept = new Map<string, { readonly next: DueContinuation; readonly why: "later" | "untold" | Refusal }>();
  const refused = (key: string) => { const why = kept.get(key)?.why; return typeof why === "object" ? why : undefined; };
  /** Taken up, or given up, since. */
  const settled = (next: DueContinuation) => { const state = kinds!.state(next); return state === undefined || state === "started" || state === "cancelled"; };
  const open = (sessionId?: string) => [...due?.(sessionId) ?? [], ...[...kept.values()].flatMap(({ next, why }) => why === "untold" && (sessionId === undefined || next.session_id === sessionId) ? [next] : [])];
  /** By session, the start under way there: the wait it goes on from, and when it has ended. */
  const underway = new Map<string, { readonly wait_id: string; readonly ended: Promise<unknown> }>(), again = new Map<string, ReturnType<typeof setTimeout>>();
  // A stop ends the reply, not the sub-tasks at work, and the person was told that what those bring goes on (2026-12-22). What they queued is theirs, whatever came before it.
  const holds = (next: DueContinuation, stopped: boolean) => stopped && kinds?.queued(next) !== true && kinds?.subtasks(next) !== true;
  /** One start at a time in a session. Nothing that holds the project's line may wait in it: a round its plugin starts here (`onContinue`) needs that line to begin. */
  const oneAtATime = async <T>({ session_id, wait_id }: Pick<DueContinuation, "session_id" | "wait_id">, work: () => Promise<T>): Promise<T> => {
    for (let one = underway.get(session_id); one; one = underway.get(session_id)) await one.ended;
    const done = work(), mine = { wait_id, ended: done.then(() => undefined, () => undefined) };
    underway.set(session_id, mine);
    try { return await done; } finally { if (underway.get(session_id) === mine) underway.delete(session_id); }
  };
  const askLater = (sessionId: string, pause: number) => {
    if (closed || again.has(sessionId)) return;
    const timer = setTimeout(() => { again.delete(sessionId); void takeUp(sessionId, () => true, Math.min(AGAIN_MS.most, pause * 2), true); }, pause);
    timer.unref?.(); again.set(sessionId, timer);
  };
  /** `together`: the waits the runtime merged into this one ask, each of which the round takes up or, refused, is held for the person. */
  const ask = async (next: DueContinuation, pause: number, together: readonly DueContinuation[] = []): Promise<AgentContinuationStartAnswer> => {
    if (!starter || closed) return { later: { code: "agent.continuation_no_starter" } };
    const session = next.session_id, all = [next, ...together];
    /** `soon`: it is asked about again by itself, so one a round took up stays among those. */
    const keep = (why: "later" | Refusal, soon = false) => { for (const one of all) kept.set(one.request_key, { next: one, why: soon && kept.get(one.request_key)?.why === "untold" ? "untold" : why }); };
    // What comes back next, or asks, asks again.
    if (all.every(one => kinds?.gathering(one) === true)) { keep("later", true); return { later: { code: "agent.gathering" } }; }
    const queued = kinds?.queued(next) === true;
    let owner, stands: Standing;
    try { [owner, stands] = await Promise.all([ownerOf(session), standing(session)]); }
    catch { askLater(session, pause); return { later: { code: "agent.storage_busy" } }; }
    if (kinds) for (const [key, one] of kept) if (one.why !== "untold" && settled(one.next)) kept.delete(key);
    if (!owner) { keep({ code: "agent.continuation_unknown" }); return { refused: { code: "agent.continuation_unknown" } }; }
    asking.set(session, { ...next, saw_pick: stands.picked });
    let answer: AgentContinuationStartAnswer;
    try {
      answer = await starter({ runtime_id: PROLOGUE_RUNTIME_ID, project_id: owner.project_id, session_id: session, owner: { plugin_id: owner.plugin_id, install_id: owner.install_id },
        request_key: next.request_key, wait_id: next.wait_id, taskboard_id: next.taskboard_id, node_id: next.node_id,
        ...(queued ? { rounds_alone: 0, queued } : { rounds_alone: stands.alone }), ...(holds(next, stands.stopped) ? { stopped: true as const } : {}) });
    } catch {
      // It broke before anything was decided (storage busy, a permission changing that moment), and whoever serves it has logged it. Thrown
      // on, the runtime would close the continuation to every later round.
      answer = { later: { code: "agent.storage_busy", again: true } };
    } finally { asking.delete(session); }
    // The runtime takes a round's id at its word and lets go of the wait: one this session never had would leave nothing to go on.
    if ("run" in answer && !await hasRun(session, answer.run.run_id).catch(() => true)) answer = { refused: { code: "agent.continuation_failed" } };
    if ("run" in answer) for (const one of all) kept.delete(one.request_key);
    else if ("refused" in answer) keep({ ...answer.refused, ...bounded(answer.refused) });
    else keep("later", answer.later.again);
    if ("later" in answer && answer.later.again) askLater(session, pause);
    return answer;
  };
  /**
   * Asks about what may go on now and was not asked for by the runtime: each still so once it is its session's turn. What the runtime is
   * asking about this moment is looked at once it is answered. `timer`: nothing changed but the time, so what was refused stays the person's.
   */
  const takeUp = async (sessionId: string | undefined, of: (owner: { project_id: string; plugin_id: string; install_id: string }) => boolean, pause = AGAIN_MS.first, timer = false): Promise<void> => {
    for (const one of starting.values()) if (sessionId === undefined || one.session_id === sessionId) askLater(one.session_id, pause);
    for (const next of open(sessionId)) {
      if (timer && refused(next.request_key)) continue;
      try {
        const owner = await ownerOf(next.session_id);
        if (!owner || !of(owner)) continue;
        await oneAtATime(next, async () => {
          if (closed) return;
          // Still being given back by the ask before this one, or gone: looked at once more, and then only if it is there.
          if (!open(next.session_id).some(one => one.request_key === next.request_key)) askLater(next.session_id, pause);
          else await ask(next, pause);
        });
      } catch { askLater(next.session_id, pause); }
    }
  };
  return {
    oneAtATime,
    /** The wait that the start under way in the session goes on from, where there is one. */
    underWay: (sessionId: string): string | undefined => underway.get(sessionId)?.wait_id,
    /** The continuations being started this moment, by request key, whoever asked: the runtime, which claimed it, or the Host. None of them can be given up any more. */
    get starting(): ReadonlySet<string> { return new Set([...starting.keys(), ...[...asking.values()].map(one => one.request_key)]); },
    /** Why the start of this continuation was refused, when it was, in the dictionary's words where it has some. */
    refusal: (key: string): { code: string; note?: string } | undefined => { const held = refused(key), note = held?.text_key && tryUiText(held.text_key, held.text_args); return held && { code: held.code, ...(note ? { note } : {}) }; },
    /** Bound once the runtime exists: its rounds see which continuations are being started. */
    bind(runtime: Runtime): void {
      STARTS.set(runtime, { claimed: starting, asked: asking, still: next => kinds?.state(next) === "claimed" || open(next.session_id).some(one => one.request_key === next.request_key),
        stopped: async next => holds(next, (await standing(next.session_id)).stopped) });
    },
    /** What may go on by itself now, once the boards can be read, and what is known of each. */
    reads(dueNow: (sessionId?: string) => DueContinuation[], known: ContinuationKinds): void { due = dueNow; kinds = known; },
    serve(next: AgentContinuationStarter): () => void {
      starter = next;
      void takeUp(undefined, () => true);
      return () => { if (starter === next) starter = undefined; };
    },
    ownerRuns(owner: { project_id?: string; plugin_id: string; install_id: string }, sessionId?: string): void {
      void takeUp(sessionId, one => (owner.project_id === undefined || one.project_id === owner.project_id) && one.plugin_id === owner.plugin_id && one.install_id === owner.install_id);
    },
    /**
     * A round took this continuation up and was not told all it brought, or it was put off and there is something new to go on from: the session is to go on
     * once more, asked for the same way. One the runtime has still to ask about is left to that, once what comes close together has gathered.
     */
    again(next: DueContinuation): void {
      const why = kept.get(next.request_key)?.why;
      if (why !== "later" && why !== "untold" && due?.(next.session_id).some(one => one.request_key === next.request_key)) return;
      kept.set(next.request_key, { next, why: "untold" });
      void oneAtATime(next, () => ask(next, AGAIN_MS.first)).catch(() => undefined);
    },
    /**
     * The runtime's own ask: it claimed the continuation, and a round started for it binds to that claim from now until the ask is answered,
     * one already being started from here included.
     */
    async asked(next: DueContinuation, together: readonly DueContinuation[] = []): Promise<AgentContinuationStartAnswer> {
      starting.set(next.request_key, next);
      try { return await oneAtATime(next, () => ask(next, AGAIN_MS.first, together)); } finally { starting.delete(next.request_key); }
    },
    close(): void { closed = true; starter = undefined; for (const timer of again.values()) clearTimeout(timer); again.clear(); },
  };
}
export type ContinuationStarts = ReturnType<typeof createContinuationStarts>;

/** The rounds in a row, up to the latest, that the Host started because a wait was over: one the person started ends the run, "start now" included. One that never got a run is none, and one that only told them something is neither. */
export function roundsAlone(attempts: readonly { readonly run_id?: string; readonly by_itself?: true; readonly telling?: true }[]): number {
  let count = 0;
  for (const attempt of [...attempts].reverse()) {
    if (attempt.run_id === undefined || attempt.telling) continue;
    if (!attempt.by_itself) break;
    count++;
  }
  return count;
}

/** The round somebody last started, and the latest (`upTo`: as of that one): the rounds `roundsAlone` counts are those after the first of the two. */
export function lastStarted(attempts: readonly { readonly run_id?: string; readonly by_itself?: true; readonly telling?: true }[], upTo?: string): { started: string; latest: string } | undefined {
  const rounds = attempts.slice(0, upTo === undefined ? attempts.length : attempts.findIndex(attempt => attempt.run_id === upTo) + 1).filter((attempt): attempt is typeof attempt & { readonly run_id: string } => attempt.run_id !== undefined), started = rounds.filter(attempt => !attempt.by_itself && !attempt.telling).at(-1);
  return started && { started: started.run_id, latest: rounds.at(-1)!.run_id };
}

/**
 * Whether the person stopped the session and no round of theirs has run since: what sub-tasks bring back may have run some of its own in
 * between. A stop of the Host's own says why it was (`stop_category`); a round whose plugin was turned off has neither.
 */
export function stoppedByPerson(attempts: readonly { readonly run_id?: string; readonly by_itself?: true; readonly telling?: true; readonly stop_intent?: string; readonly stop_category?: string }[]): boolean {
  for (const { run_id, by_itself, telling, stop_intent, stop_category } of [...attempts].reverse()) {
    if (run_id === undefined) continue;
    if (stop_intent !== undefined && stop_category === undefined) return true;
    if (!by_itself && !telling) return false;
  }
  return false;
}

/** What the Host asks of a parent round before its child is let out: the round's own pre-dispatch check (authority, install, cancel). */
export interface DispatchChecks {
  beforeChildDispatch?: CollaborationHost["beforeChildDispatch"];
  selectPrompt(runId: string): SelectPrompt | undefined;
  forRun(runId: string): import("./prologue-node-kit.js").DispatchGuard | undefined;
  onAdmitted?(request: { parentRunId: string; parentSessionId: string; childSessionId: string; node: string;
    character?: import("@prologue/sdk").ExactRef<"character">; tools: readonly string[] }): void | Promise<void>;
}

/**
 * The Host's answer to the Runtime before each dispatch: the parent round's own check is run again, so a revoked or
 * disabled caller lets no child out. Roles and directories are checked when the child starts (`verifySubagentStart`),
 * before its first model request. A refusal is a code the Runtime records on the attempt; nothing is dispatched.
 */
export function createCollaborationHost(checks: DispatchChecks, starts: ContinuationStarts): CollaborationHost {
  return {
    /**
     * A continuation may go on by itself: the starter the composition root serves decides who starts it. The runtime asks only
     * when the session has no round going or starting, and gives the claim back by the answer (`later` keeps it eligible; a refusal is kept here).
     */
    async startContinuation({ continuation, scope, coalesced }) {
      const due = (one: Pick<Parameters<NonNullable<CollaborationHost["startContinuation"]>>[0], "continuation" | "scope">): DueContinuation => ({ session_id: one.continuation.target.session.id, request_key: one.continuation.requestKey,
        wait_id: one.continuation.wait.ref.id, taskboard_id: one.scope.board, node_id: one.scope.node });
      const answer = await starts.asked(due({ continuation, scope }), coalesced?.map(due));
      if ("run" in answer) return { run: { kind: "run", id: answer.run.run_id, revision: 1 } as ExactRef<"run"> };
      return { later: bounded("refused" in answer ? answer.refused : answer.later) };
    },
    ...(checks.beforeChildDispatch && { beforeChildDispatch: checks.beforeChildDispatch }),
    async admitDispatch(request) {
      const run = request.parent.run.id;
      const check = checks.forRun(run);
      // Both verdict fields appear in the parent's next tool result. An exception can include private operator data.
      if (!check) return { admit: false, code: "agent.collaboration_not_bound", note: toolReply(TOOL_PROMPTS.childDispatch, checks.selectPrompt(run)) };
      try {
        const fence = await check();
        requireSynchronous(fence?.(), "The final dispatch check must be synchronous");
      } catch {
        return { admit: false, code: "agent.dispatch_refused", note: toolReply(TOOL_PROMPTS.childDispatch, checks.selectPrompt(run)) };
      }
      try {
        await checks.onAdmitted?.({
          parentRunId: request.parent.run.id,
          parentSessionId: request.parent.session.id,
          childSessionId: request.child.session.id,
          node: request.node,
          character: request.character,
          tools: request.tools,
        });
      } catch (error) {
        // Its code says what went wrong and carries nothing private; only one with none of its own is a record that could not be kept.
        return { admit: false, code: error instanceof ActionError ? bounded(error).code : "agent.storage_busy", note: toolReply(TOOL_PROMPTS.childSetup, checks.selectPrompt(run)) };
      }
      return { admit: true };
    },
  };
}

/**
 * A reason the runtime records: the code, cut to the runtime's 64-character code (a longer one makes the whole answer unreadable to it,
 * `HOST_FAILED`). It carries no words: whoever shows the held continuation reads the code in its own language.
 */
const bounded = (reason: { code: string }) => ({ code: reason.code.slice(0, 64) });
