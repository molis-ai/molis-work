import { join } from "node:path";
import { editedPaths, lookedFrom, type AgentRunRef, type AgentTextReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLooker, AgentLookWish, AgentReviewResult, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { deeperLook, movedSince, reviewedBy, secondLook, settledLook, shownLook, type KeptLook, toldFindings, type LookPorts, type ReadPrinted } from "../checks/second-look.js";
import { helpedAfter, pieceFrom, type WorkPorts } from "../checks/work-rounds.js";
import { agentErrors } from "../errors.js";
import { hostNote, SECOND_LOOK_FOUND } from "../run-prompts.js";
import type { PrologueNodeAdapterOptions, RoundState } from "./prologue-node-kit.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/** Who hears what a look at a round's work has come to so far (the run store, which shows it on its view). */
export type LookListener = (run_id: string, look: AgentSecondLook | undefined) => void;

interface LookDeskDeps {
  readonly index: SessionIndexStore;
  readonly rounds: WorkPorts;
  readonly reviews: PrologueNodeAdapterOptions["reviewQueue"];
  readonly state: Pick<RoundState, "activeRuns" | "liveSessions" | "lookListeners">;
  /** What a command of a round printed, whole. */
  readonly printed: (run: AgentRunRef, call_id: string) => ReturnType<ReadPrinted>;
  /** Runs what outlives the call it was asked in apart from that call, whose leave to write ends with it. */
  readonly detach: <T>(work: () => T) => T;
  /** Whether a conversation is there and was not put away. */
  readonly kept: (session_id: string) => Promise<boolean>;
}
export type LookDesk = ReturnType<typeof createLookDesk>;

/** Where the looks at the conversations' work are made and kept (115-8): before a round ends, and as the person asks once it is over. */
export function createLookDesk({ index, rounds, reviews, state, printed, detach, kept }: LookDeskDeps) {
  /** The looks going on right now: with which round each is kept, what it has come to so far, and for one the person asked for, how it is ended. It may go on beside a later round's own. */
  interface Going { readonly session_id: string; run_id: string; look?: AgentSecondLook | undefined; readonly stop?: AbortController; readonly over?: Promise<void> }
  const going = new Set<Going>(), asksIn = (session_id: string) => [...going].find(one => one.session_id === session_id && one.stop);
  const tell = (run_id: string, look: AgentSecondLook | undefined) => { for (const listen of state.lookListeners) listen(run_id, look); };

  async function portsFor(here: Going): Promise<LookPorts | undefined> {
    const { session_id } = here;
    const project = (await index.read(session_id))?.owner.project_id;
    if (!project || !reviews) return undefined;
    await reviews.refresh(project);
    return { rounds, now: () => new Date().toISOString(),
      looks: async id => new Map((await index.read(id))?.attempts.flatMap(one => one.run_id && one.second_look ? [[one.run_id, one.second_look] as const] : []) ?? []),
      goesOn: run_id => [...going].some(one => one !== here && one.session_id === session_id && one.run_id === run_id),
      async keep(run, look) {
        here.run_id = run.run_id;
        await index.update(run.session_id, saved => { const attempt = saved.attempts.find(one => one.run_id === run.run_id); if (attempt) { if (look) attempt.second_look = look; else delete attempt.second_look; } });
        here.look = look && shownLook(look);
        tell(run.run_id, here.look);
      },
      written: by => reviews.list(project).flatMap(({ document, run, requested_at }) => document.kind === "text-edit" && run && by(run) ? [{ path: wholePath(document), before: document.before_text, at: Date.parse(requested_at) }] : []).sort((a, b) => a.at - b.at) };
  }

  /** With which of its files are not as it saw them any more, and which others were `changed` since. */
  async function moved(folder: string | undefined, { changed_since: _then, ...look }: AgentSecondLook, changed: readonly string[] = []): Promise<AgentSecondLook> {
    const now = folder ? [...new Set([...await movedSince(folder, look), ...changed.filter(path => !look.files.some(file => file.path === path))])] : [];
    return now.length ? { ...look, changed_since: now } : look;
  }

  /** As it stands now: what was going on with a round, or with the Host that is gone, is not any more, and what changed since the last look is said. */
  async function read(run: AgentRunRef, piece?: true): Promise<AgentSecondLook | undefined> {
    const attempts = (await index.read(run.session_id))?.attempts ?? [], ended = attempts.findIndex(one => one.run_id === run.run_id);
    if (ended < 0) return undefined;
    // A piece of work has its look with the round it was made in, and that need not be its last.
    let at = ended;
    if (piece) for (const from = pieceFrom(attempts, ended); at > from && !attempts[at]!.second_look;) at--;
    const look = attempts[at]!.second_look;
    if (!look) return undefined;
    const here = [...going].some(one => one.session_id === run.session_id && one.run_id === attempts[at]!.run_id), live = state.liveSessions.get(run.session_id), now = attempts.findIndex(one => one.run_id === live);
    if (here && (look.state === "looking" || look.deeper?.state === "looking")) return shownLook(look);
    // A review was of files as they were then, whatever came after it in the conversation.
    if (look.review) return moved(attempts[at]!.frozen.directory?.canonical_path, shownLook(look));
    // It still goes on only while a round of the same piece of work does.
    if (now >= 0 && pieceFrom(attempts, now) <= at && look.state !== "looking" && look.deeper?.state !== "looking") return shownLook(look);
    const settled = settledLook(look), folder = attempts[at]!.frozen.directory?.canonical_path;
    // Only of the newest work: later rounds have changed these files for what was asked of them.
    if (now >= 0 || !folder || !settled.files.length || pieceFrom(attempts, attempts.length - 1) > at) return settled;
    // A sub-task may go on past the end of its round, or be sent on by the person: what it changes then the look has not seen, be it in other files.
    const work = attempts.slice(pieceFrom(attempts, attempts.length - 1)), helped = await helpedAfter(rounds, run.session_id, work, lookedFrom(settled) ?? settled.started_at, folder, "worked");
    return moved(folder, settled, helped.flatMap(child => editedPaths(child.run)));
  }

  return {
    read,
    /** What one that goes on with that round has come to so far: for who reads the round back meanwhile, and has not heard it. */
    now: (run_id: string): AgentSecondLook | undefined => [...going].find(one => one.run_id === run_id && one.look)?.look,
    /** What a round that was asked to review hands in: why it does not stand, or how it is kept with the round, in place of what it handed in before. */
    async reviewed(run: AgentRunRef, result: AgentReviewResult): Promise<string | { keep(): Promise<void> }> {
      const [view, saved] = await Promise.all([rounds.read(run), index.read(run.session_id)]), folder = saved?.attempts.find(one => one.run_id === run.run_id)?.frozen.directory?.canonical_path;
      if (!folder) return "This conversation works in no folder, so nothing can be handed in. Say what you found in your answer.";
      const came = await reviewedBy(folder, result, view, call_id => printed(run, call_id), new Date().toISOString());
      if ("problem" in came) return came.problem;
      return { keep: async () => {
        await index.update(run.session_id, kept => { const attempt = kept.attempts.find(one => one.run_id === run.run_id); if (attempt) attempt.second_look = came.look; });
        tell(run.run_id, came.look);
      } };
    },
    /** Whether another AI found something in what this round's work changed that the round is to deal with first. A look that cannot be made leaves the round to end as it would have. */
    async beforeEnding(ref: AgentRunRef, active: NonNullable<ReturnType<LookDeskDeps["state"]["activeRuns"]["get"]>>, signal: AbortSignal): Promise<boolean> {
      const { secondLook: looker } = active;
      if (!looker) return false;
      const here: Going = { session_id: ref.session_id, run_id: ref.run_id };
      going.add(here);
      let cut = false;
      try {
        // Where the person's choice cannot be read, they may have turned it off: then nobody looks.
        if (!looker.wanted()) return false;
        const ports = await portsFor(here), found = ports && await secondLook(ports, ref, looker.look, signal);
        if (found === undefined || found === "waits") return found === "waits";
        const told = await active.steer(hostNote(SECOND_LOOK_FOUND, { source: "second-look", findings: toldFindings(found.findings) }), SECOND_LOOK_FOUND, { reminder: { kind: "second-look", findings: found.findings.length } }).then(() => true, () => false);
        if (!told) await found.untold();
        return told;
      } catch { cut = true; return false; } finally {
        const { run_id } = here;
        going.delete(here);
        // One that was cut off is not going on any more, and nothing more is written of it.
        if (cut || signal.aborted) tell(run_id, await read({ ...ref, run_id }).catch(() => undefined));
      }
    },
    /** A look the person asks for, of work that is over: it goes on by itself once it has begun. */
    async ask(run: AgentRunRef, looker: AgentLooker, wish: AgentLookWish, revoked?: AbortSignal): Promise<void> {
      if (state.liveSessions.has(run.session_id) || [...going].some(one => one.session_id === run.session_id)) throw agentErrors.session_busy("The conversation's work is not over, or is being looked over already", { key: "workbench.prologue.error.session-busy" });
      const stop = new AbortController(), signal = revoked ? AbortSignal.any([stop.signal, revoked]) : stop.signal;
      let begun!: () => void, over!: () => void;
      const beginning = new Promise<void>(resolve => { begun = resolve; }), ending = new Promise<void>(resolve => { over = resolve; });
      const here: Going = { session_id: run.session_id, run_id: run.run_id, stop, over: ending };
      going.add(here);
      const made = detach(async () => {
        try {
          // One put away or deleted as this was asked for is looked at no more.
          const ports = await kept(run.session_id) ? await portsFor(here) : undefined, told = ports && { ...ports, keep: async (at: AgentRunRef, look: KeptLook | undefined) => { await ports.keep(at, look); begun(); } };
          if (told) await (wish.angles ? deeperLook(told, run, looker.look, signal, wish.angles) : secondLook(told, run, looker.look, signal, wish));
        } finally {
          const { run_id } = here;
          going.delete(here);
          // However it ended, also where it could not be kept: it is not going on any more.
          tell(run_id, await read({ ...run, run_id }).catch(() => undefined));
          over();
        }
      });
      // Whoever asked hears why it could not begin; once it has, what becomes of it is on the record.
      if (await Promise.race([beginning.then(() => true), made.then(() => false)]) === false) throw agentErrors.run_unknown("Nothing this round's work changed is there to look at", { key: "workbench.prologue.error.nothing-to-look-over" });
      made.catch(() => undefined);
    },
    /** Ends the one the person asked for, and is done once nothing of it goes on. */
    async stop({ session_id }: Pick<AgentRunRef, "session_id">): Promise<void> {
      const here = asksIn(session_id);
      here?.stop!.abort();
      await here?.over;
    },
    async settle(run: AgentRunRef, finding: string, waived: boolean): Promise<void> {
      let now: AgentSecondLook | undefined, at = run, busy = false;
      await index.update(run.session_id, saved => {
        // Whoever asks may name the last round of the piece of work, and the look is kept with the one it was made in. One that was looked at again holds what the earlier one found too: the latest counts.
        const named = saved.attempts.filter(one => one.run_id === run.run_id), attempt = [...named, ...[...saved.attempts].reverse()].find(one => one.second_look?.findings.some(({ id }) => id === finding)), look = attempt?.second_look;
        if (!look) return;
        // What is being looked at right now is written anew as that ends.
        busy = [...going].some(one => one.session_id === run.session_id && one.run_id === attempt!.run_id);
        if (busy) return;
        at = { ...run, run_id: attempt!.run_id! };
        const was = settledLook(look);
        now = attempt!.second_look = { ...was, findings: was.findings.map(one => one.id !== finding ? one : one.stands === "fixed" ? one : { ...one, stands: waived ? "waived" : "left" }) };
      });
      if (busy) throw agentErrors.session_busy("The conversation's work is being looked over", { key: "workbench.prologue.error.session-busy" });
      if (!now) throw agentErrors.run_unknown("No such finding", { key: "common.error.invalid" });
      tell(at.run_id, await read(at));
    },
    async close(): Promise<void> { await Promise.all([...going].map(async one => { one.stop?.abort(); await one.over; })); },
  };
}

const wholePath = ({ workspace_path, target_path }: AgentTextReviewDocument) => workspace_path ? join(workspace_path, target_path) : target_path;
