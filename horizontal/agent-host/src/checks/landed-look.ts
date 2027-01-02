import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { AGENT_CHECK_LIMITS, type AgentCheckRun, type AgentWriteCheckError } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodeIntelligence, LeftErrors } from "@molis-ai/molis-work-service-code-intelligence";

/**
 * The look after a reply's changes (115-7): once all of them are on disk, the language server the round already has looks again at what the round
 * wrote. While each was being written it could not know of the others, so what it said then is settled only now. The model goes on meanwhile; it is
 * told once of each error its work has brought about, in this round or left standing by it before, and the round does not end before it has been. Nothing is run that the person
 * would have to allow, and a round without a server for its files has no such look.
 */
export interface LandedLookDeps {
  /** The look of the round now running in a session; none where it has no language server. */
  readonly lookOf: (session: string) => CodeIntelligence["checkLanded"] | undefined;
  /** What the work before this round left standing, by the last look at each file (`keep`). */
  readonly left: () => Promise<LeftErrors>;
  /** What the files it looked at have standing now, for the round that goes on from here. */
  readonly keep: (now: LookedAt) => Promise<void>;
  readonly record: (run: AgentCheckRun) => Promise<void>;
  readonly tell: (facts: { readonly language_server: string; readonly errors: readonly StandingError[]; readonly more?: number }) => Promise<void>;
}
export interface StandingError extends AgentWriteCheckError { readonly path: string }
/** The files of a round's last look and the errors its work has in them, first to last as far as they are kept. */
export interface LookedAt { readonly files: readonly string[]; readonly errors: readonly StandingError[] }
/** What each file was left with, by the last of these to have looked at it; oldest first. */
export function leftStanding(looks: readonly LookedAt[]): LeftErrors {
  const left = new Map<string, StandingError[]>();
  for (const { files, errors } of looks) {
    for (const file of files) left.delete(file);
    for (const one of errors) left.set(one.path, [...left.get(one.path) ?? [], one]);
  }
  return left;
}

export const LANGUAGE_SERVER_CHECK = "language-server";
/** How many of the files it looked at its record names, as for any check. */
const FILES_NAMED = 50;
const lineOf = ({ path, line, text, code }: StandingError) => `${path}:${line} ${text}${code ? ` (${code})` : ""}`;

/** The first of them, whole, as far as what a check says is kept. */
function listed(errors: readonly StandingError[]): readonly StandingError[] {
  let left: number = AGENT_CHECK_LIMITS.output;
  const end = errors.findIndex(one => (left -= lineOf(one).length + 1) < 0);
  return end < 0 ? errors : errors.slice(0, Math.max(1, end));
}

export function createLandedLook(deps: LandedLookDeps, session: string) {
  /** `replies`: how many have changed something, and `seen`, how many of them have been looked at to the end; `shown`: the record has a result, which each later one replaces. */
  let before: Promise<LeftErrors> | undefined, going: Promise<void> | undefined, replies = 0, seen = 0, shown = false, over = false, call: string | undefined, tells = 0;
  const told = new Set<string>();
  const start = () => {
    const look = deps.lookOf(session);
    if (!look || over) return;
    const at = new Date().toISOString(), from = Date.now(), of = replies;
    const mine: Promise<void> = going = (before ??= deps.left()).then(look).then(async found => {
      // What a later reply has changed since is not in it.
      if (!found || over || going !== mine || replies !== of) return;
      seen = of;
      const errors = found.flatMap(({ path, diagnostics }) => diagnostics.state === "errors" ? diagnostics.errors.map(one => ({ path, ...one })) : []);
      const looked = found.flatMap(({ path, diagnostics }) => diagnostics.state === "unchecked" ? [] : [path]), was = await before!, mended = looked.some(path => was.has(path));
      if (errors.length || shown || mended) await deps.keep({ files: looked, errors: listed(errors) });
      // A server that says nothing of a file is no news to a round it has found nothing wrong in so far: the card of that change says so already.
      if (!errors.length && !shown && !mended) return;
      shown = true;
      const silent = found.some(({ diagnostics }) => diagnostics.state === "unchecked"), kept = listed(errors);
      const more = errors.length - kept.length + found.reduce((sum, { diagnostics }) => sum + (diagnostics.state === "errors" ? diagnostics.more : 0), 0);
      const language_server = [...new Set(found.flatMap(({ diagnostics }) => diagnostics.state === "unchecked" ? [] : [diagnostics.source]))].join(", ") || LANGUAGE_SERVER_CHECK;
      await deps.record({ run_id: randomUUID(), check_id: LANGUAGE_SERVER_CHECK, display_name: language_server, when: "after-changes", origin: "platform", pace: "batch",
        endings: [...new Set(found.map(({ path }) => posix.extname(path)))].filter(Boolean), files: found.slice(0, FILES_NAMED).map(({ path }) => path),
        ...(errors.length ? { state: "failed", output: [...kept.map(lineOf), ...(more ? [`… +${more}`] : [])].join("\n"),
          errors: { count: kept.length + more, files: new Set(errors.map(one => one.path)).size, first: { path: kept[0]!.path, line: kept[0]!.line, text: kept[0]!.text } } } : silent ? { state: "not-run", reason: "timed-out" } : { state: "passed" }),
        ...(call ? { call_id: call } : {}), at, ms: Date.now() - from });
      // By what it says and not by its line, which moves with every change above it.
      const fresh = kept.filter(one => !told.has(JSON.stringify([one.path, one.code, one.text])));
      if (!fresh.length || over) return;
      for (const one of fresh) told.add(JSON.stringify([one.path, one.code, one.text]));
      tells += 1;
      await deps.tell({ language_server, errors: fresh, ...(more ? { more } : {}) });
    }).catch(() => undefined);
  };
  return {
    /** A reply changed files, or ran a command that may have: what it left is still to be looked at. */
    landed(callId: string) { call = callId; replies += 1; },
    /** Nothing of that reply changes files any more, the person's own checks of it neither: a formatter of theirs may mend what was wrong. */
    look() { if (seen < replies) start(); },
    /** Waits for the look at what the round wrote last, and makes it where a write that came to nothing cut it short. Whether it told the model anything just now. */
    async settled(): Promise<boolean> {
      const before = tells;
      await going;
      if (seen < replies) { start(); await going; }
      return tells > before;
    },
    close() { over = true; },
  };
}
