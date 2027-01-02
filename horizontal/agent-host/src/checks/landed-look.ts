import { posix } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { AGENT_CHECK_LIMITS, type AgentCheckRun, type AgentWriteCheckError } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodeIntelligence, LeftErrors } from "@molis-ai/molis-work-service-code-intelligence";
import { pieceFrom, type ListedRound } from "./work-rounds.js";

/**
 * The look after a reply's changes (115-7): once all of them are on disk, the language server the round already has looks again at what the round
 * wrote. While each was being written it could not know of the others, so what it said then is settled only now. The model goes on meanwhile; it is
 * told of each error its work has brought about, in this round or left standing by it before, once in a piece of work, and the round does not end before
 * it has been. Nothing is run that the person would have to allow, and a round without a server for its files has no such look.
 */
export interface LandedLookDeps {
  /** The look of the round now running in a session; none where it has no language server. */
  readonly lookOf: (session: string) => CodeIntelligence["checkLanded"] | undefined;
  /** What the work before this round left standing, and what of it the rounds did that the platform went on from to this one. */
  readonly left: () => Promise<LeftStanding>;
  /** What the files it looked at have standing now, for the round that goes on from here. */
  readonly keep: (now: LookedAt) => Promise<void>;
  readonly record: (run: AgentCheckRun) => Promise<void>;
  readonly tell: (facts: { readonly language_server: string; readonly errors: readonly StandingError[]; readonly more?: number }) => Promise<void>;
}
export interface StandingError extends AgentWriteCheckError { readonly path: string }
/** One file with errors: how many of each, by a mark of what it says, and the words of the first of them. */
interface Standing { readonly tally: readonly (readonly [mark: string, count: number])[]; readonly first: readonly AgentWriteCheckError[] }
/** What a round's last looks came to: the files they settled, those of them that have errors its work brought about, and which of those the model was told of, by a mark. */
export interface LookedAt { readonly files: readonly string[]; readonly standing: Readonly<Record<string, Standing>>; readonly told: readonly string[] }
/** `all`: of every round of the conversation in this folder; `piece`: of this same piece of work. */
export interface LeftStanding { readonly all: LeftErrors; readonly piece: ReadonlyMap<string, Standing>; readonly told: readonly string[] }

/** What each file had been left with as this round of the conversation began, by the last round of the same folder to have looked at it. */
export function leftStanding(rounds: readonly (ListedRound & { readonly looked_at?: LookedAt | undefined; readonly frozen: { readonly directory?: { readonly canonical_path: string } | undefined } })[], run: string | undefined, folder: string): LeftStanding {
  const at = rounds.findIndex(one => one.run_id === run), looks = (from: number) => rounds.slice(from, at).flatMap(one => one.looked_at && one.frozen.directory?.canonical_path === folder ? [one.looked_at] : []);
  const lastOf = (some: readonly LookedAt[]) => {
    const left = new Map<string, Standing>();
    for (const { files, standing } of some) {
      for (const file of files) left.delete(file);
      for (const [file, one] of Object.entries(standing)) left.set(file, one);
    }
    return left;
  };
  const mine = looks(pieceFrom(rounds, at));
  return { all: new Map([...lastOf(looks(0))].map(([file, { tally }]) => [file, new Map(tally)])), piece: lastOf(mine), told: mine.flatMap(one => one.told) };
}

export const LANGUAGE_SERVER_CHECK = "language-server";
/** How many of the files it looked at its record names, as for any check. */
const FILES_NAMED = 50;
/** How many different errors of one file are kept for the next round; what goes past them counts there as having been before. */
const MARKS_KEPT = 500;
const lineOf = ({ path, line, text, code }: StandingError) => `${path}:${line} ${text}${code ? ` (${code})` : ""}`;
/** By what it says and not by its line, which moves with every change above it. */
const markOf = ({ path, code, text }: StandingError) => createHash("sha256").update(JSON.stringify([path, code, text])).digest("base64url").slice(0, 16);

const countOf = (files: readonly Standing[]) => files.flatMap(({ tally }) => tally).reduce((sum, [, count]) => sum + count, 0);

/** The first of them, whole, as far as what a check says is kept. */
function listed(errors: readonly StandingError[]): readonly StandingError[] {
  let left: number = AGENT_CHECK_LIMITS.output;
  const end = errors.findIndex(one => (left -= lineOf(one).length + 1) < 0);
  return end < 0 ? errors : errors.slice(0, Math.max(1, end));
}

export function createLandedLook(deps: LandedLookDeps, session: string) {
  /** `replies`: how many have changed something, and `seen`, how many of them have been looked at to the end; `shown`: the record has a result, which each later one replaces. */
  let before: Promise<LeftStanding> | undefined, going: Promise<void> | undefined, replies = 0, seen = 0, shown = false, over = false, call: string | undefined, tells = 0;
  /** By file, the errors of this piece of work as the last look at it found them; and the files this round has settled. */
  let standing: Map<string, Standing> | undefined;
  /** `telling`: told of, or about to be; `told`: what it really was told of, for the round after this one. */
  const told = new Set<string>(), telling = new Set<string>(), settled = new Set<string>();
  const start = () => {
    const look = deps.lookOf(session);
    if (!look || over) return;
    const at = new Date().toISOString(), from = Date.now(), of = replies;
    const mine: Promise<void> = going = (before ??= deps.left()).then(was => {
      if (!standing) { standing = new Map(was.piece); for (const mark of was.told) { told.add(mark); telling.add(mark); } }
      // What the piece left before is looked at with what is changed now: that may have mended it, and nothing else would say so.
      return look(was.all, [...standing.keys()]);
    }).then(async found => {
      // What a later reply has changed since is not in it.
      if (!found || over || going !== mine || replies !== of) return;
      seen = of;
      const { all } = await before!, held = standing!, looked = found.filter(one => one.diagnostics.state !== "unchecked");
      // A file that is gone has nothing wrong with it any more.
      const gone = [...held.keys()].filter(path => !found.some(one => one.path === path)), mended = gone.length > 0 || looked.some(one => all.has(one.path));
      for (const path of gone) { held.delete(path); settled.add(path); }
      for (const { path, diagnostics, standing: tally } of looked) {
        settled.add(path);
        held.delete(path);
        if (diagnostics.state === "errors") held.set(path, { tally: [...tally].slice(0, MARKS_KEPT), first: diagnostics.errors });
      }
      // What the round wrote and nobody could look at is neither wrong nor right any more; what it did not touch is as it was.
      const unsure = new Set(found.flatMap(one => one.diagnostics.state === "unchecked" && !one.again ? [one.path] : []));
      const wrong = [...held].filter(([path]) => !unsure.has(path)), known = wrong.map(([path, { first }]) => first.map((one): StandingError => ({ path, ...one }))), errors = listed(known.flat());
      const count = countOf(wrong.map(([, one]) => one)), more = count - errors.length;
      // A server that says nothing of a file is no news to a round it has found nothing wrong in so far: the card of that change says so already.
      if (!shown && !mended && !(looked.length && errors.length)) return;
      shown = true;
      // What is new is told whatever older ones the record has room for, that of the file written last before the rest.
      const fresh = listed([...known].reverse().flat().filter(one => !telling.has(markOf(one)))), unsaid = count - new Set([...errors, ...fresh]).size;
      for (const one of fresh) telling.add(markOf(one));
      const keep = () => deps.keep({ files: [...settled], told: [...told], standing: Object.fromEntries([...held].map(([path, { tally, first }]) => { const said = errors.filter(one => one.path === path).map(({ path: _path, ...one }) => one); return [path, { tally, first: said.length ? said : first.slice(0, 1) }]; })) });
      await keep();
      const language_server = [...new Set(looked.map(({ diagnostics }) => (diagnostics as { readonly source: string }).source))].join(", ") || LANGUAGE_SERVER_CHECK;
      await deps.record({ run_id: randomUUID(), check_id: LANGUAGE_SERVER_CHECK, display_name: language_server, when: "after-changes", origin: "platform", pace: "batch",
        endings: [...new Set(found.map(({ path }) => posix.extname(path)))].filter(Boolean), files: found.slice(0, FILES_NAMED).map(({ path }) => path),
        ...(errors.length ? { state: "failed", output: [...errors.map(lineOf), ...(more ? [`… +${more}`] : [])].join("\n"),
          errors: { count, files: wrong.length, first: { path: errors[0]!.path, line: errors[0]!.line, text: errors[0]!.text } } } : unsure.size ? { state: "not-run", reason: "timed-out" } : { state: "passed" }),
        ...(call ? { call_id: call } : {}), at, ms: Date.now() - from });
      if (!fresh.length || over) return;
      tells += 1;
      await deps.tell({ language_server, errors: fresh, ...(unsaid ? { more: unsaid } : {}) });
      // A round that ended before it was told leaves it to the next one.
      for (const one of fresh) told.add(markOf(one));
      await keep();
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
