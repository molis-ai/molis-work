import { changedFiles, helpedSince, leavesUnseen, wasCutOff, worksIn, type AgentRunView, type EndedRound } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLookAngle, AgentLookFinding, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { lookLeft, lookUnverified, unended, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What another AI found as it looked over a round's work (115-8), in words: the page, the saved report and what goes back to the AI say the same. */

/**
 * The look at the work that ended with a round. Rounds the platform goes on with by itself are one piece of work with the one before them, and the look
 * is kept with the round it was made in.
 */
export function lookAt<Run extends Partial<Pick<AgentRunView, "second_look">> & { readonly frozen?: object }>(run: Run, earlier: readonly Run[]): AgentSecondLook | undefined {
  for (let at = earlier.length, now: Run | undefined = run; now; now = (now.frozen as { readonly goes_on?: string } | undefined)?.goes_on === "wait" ? earlier[--at] : undefined) if (now.second_look) return now.second_look;
  return undefined;
}

/**
 * Whether the work that ended with this round changed something nobody has looked over: the round itself, a sub-task of it or one that worked on past the round that had sent it off, or
 * work before it that was cut off. By the rule the Host goes by when it is asked to look. What the person stopped is theirs: the page says nothing of it.
 */
export function unseenWork(now: EndedRound, earlier: readonly EndedRound[] = []): boolean {
  if (now.run.phase !== "completed" && !wasCutOff(now.run)) return false;
  const rounds = [...earlier, now], begins = (at: number) => { let from = at; while (from > 0 && rounds[from]!.run.frozen?.goes_on === "wait") from--; return from; };
  const from = begins(rounds.length - 1), folder = now.run.frozen?.directory?.canonical_path;
  if (changedFiles(rounds.slice(from))) return true;
  for (let at = from; at > 0; at = begins(at - 1)) {
    const left = leavesUnseen(rounds.slice(begins(at - 1), at), folder);
    if (typeof left === "object") return helpedSince(rounds.slice(0, from).filter(one => worksIn(one, folder)), left.settled, "worked").length > 0;
    if (left === "take") return true;
  }
  return false;
}

/** Whole sentences, one after the other. */
const sentences = (parts: readonly string[]) => parts.filter(Boolean).reduce((a, b) => a ? uiText.text("coding.look.sentences", { a, b }) : b, "");
const joined = (parts: readonly string[]) => parts.reduce((a, b) => uiText.text("common.reading.join", { a, b }));
const some = (findings: readonly AgentLookFinding[], stands: AgentLookFinding["stands"]) => findings.filter(one => one.stands === stands).length;
/** The angles the person had picked and nobody came back from: of these nothing is known. */
export const missedAngles = ({ deeper }: Pick<AgentSecondLook, "deeper">): readonly AgentLookAngle[] => deeper?.state !== "done" ? [] : deeper.angles.filter(angle => deeper.looks.find(one => one.part === angle)?.found === undefined);

/** What it came to, in a few words of the round's one line. */
export function lookWords(look: AgentSecondLook): string {
  const { findings, deeper } = look, [fixed, left, waived] = [some(findings, "fixed"), lookLeft(look).length, some(findings, "waived")];
  if (deeper?.state === "looking") return uiText.text("coding.look.deeper-going");
  if (look.state === "looking") return uiText.text("coding.look.going");
  // One that came to nothing never reads as one that found nothing; a second one that did leaves the first as it was.
  if (look.state === "not-done" && !findings.length) return uiText.text(look.missing === "stopped" || look.missing === "not-begun" ? "coding.look.not-made" : "coding.look.failed");
  if (look.changed_since?.length) return uiText.text("common.look.changed-since", { count: look.changed_since.length });
  const refuted = deeper?.state === "done" ? deeper.refuted.length : 0, missed = missedAngles(look).length, unseen = missed ? uiText.text("coding.look.some-missed", { count: missed }) : "";
  if (refuted) return joined([uiText.text("coding.look.some-refuted", { count: refuted }), left || waived ? "" : unseen || uiText.text("coding.look.none-left"), ...(left ? [uiText.text("coding.look.some-left", { count: left })] : []), ...(waived ? [uiText.text("coding.look.some-waived", { count: waived })] : []), ...(left || waived ? [unseen] : [])].filter(Boolean));
  if (!findings.length) return unseen || uiText.text("coding.look.none");
  const came = fixed === findings.length ? [uiText.text("coding.look.all-fixed", { count: fixed })]
    : [...(fixed ? [uiText.text("coding.look.some-fixed", { count: fixed })] : []), ...(left ? [uiText.text("coding.look.some-left", { count: left })] : []), ...(waived ? [uiText.text("coding.look.some-waived", { count: waived })] : [])];
  return joined([...came, ...(unseen ? [unseen] : [])]);
}

/** Why it came to nothing. `failure`: how its round ended, in the words a round's own end is said in. */
export function missingWords({ missing }: Pick<AgentSecondLook, "missing">, failure = ""): string {
  return missing === "failed" ? failure ? uiText.text("coding.look.why-failed-by", { failure: unended(failure) }) : uiText.text("coding.look.why-failed") : missing === "no-result" ? uiText.text("coding.look.why-no-result")
    : missing === "not-begun" ? uiText.text("coding.look.why-not-begun") : uiText.text("coding.look.why-stopped");
}

/** What it looked at and what it could not establish, in its own words. */
export const coveredWords = ({ covered, unverified }: Pick<AgentSecondLook, "covered" | "unverified">) => sentences([covered ?? "", lookUnverified({ unverified })]);

/** How long one of its rounds took. */
export const lookSeconds = ({ started_at, ended_at }: AgentSecondLook["looks"][number]) => ended_at === undefined ? undefined : Math.max(0, (Date.parse(ended_at) - Date.parse(started_at)) / 1000);
