import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLookFinding, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { quoted } from "./round-checks.js";

/** What another AI found as it looked over a round's work (115-8), in words: the page, the saved report and what goes back to the AI say the same. */

/**
 * The look at the work that ended with a round. Rounds the platform goes on with by itself are one piece of work with the one before them, and the look
 * is kept with the round it was made in.
 */
export function lookAt<Run extends Partial<Pick<AgentRunView, "second_look">> & { readonly frozen?: object }>(run: Run, earlier: readonly Run[]): AgentSecondLook | undefined {
  for (let at = earlier.length, now: Run | undefined = run; now; now = (now.frozen as { readonly goes_on?: string } | undefined)?.goes_on === "wait" ? earlier[--at] : undefined) if (now.second_look) return now.second_look;
  return undefined;
}

/** Whole sentences, one after the other. */
const sentences = (parts: readonly string[]) => parts.filter(Boolean).reduce((a, b) => a ? uiText.text("coding.look.sentences", { a, b }) : b, "");
const joined = (parts: readonly string[]) => parts.reduce((a, b) => uiText.text("common.reading.join", { a, b }));
const some = (findings: readonly AgentLookFinding[], stands: AgentLookFinding["stands"]) => findings.filter(one => one.stands === stands).length;
/** What is still to be put right, as far as the person has not said to leave it. */
export const leftBy = (look: AgentSecondLook | undefined): readonly AgentLookFinding[] => look?.state === "looking" ? [] : look?.findings.filter(one => one.stands === "left" || one.stands === "open") ?? [];

/** What it came to, in a few words of the round's one line. */
export function lookWords(look: AgentSecondLook): string {
  const { findings } = look, [fixed, left, waived] = [some(findings, "fixed"), leftBy(look).length, some(findings, "waived")];
  if (look.state === "looking") return uiText.text("coding.look.going");
  // One that came to nothing never reads as one that found nothing; a second one that did leaves the first as it was.
  if (look.state === "not-done" && !findings.length) return uiText.text(look.missing === "stopped" || look.missing === "not-begun" ? "coding.look.not-made" : "coding.look.failed");
  if (look.changed_since?.length) return uiText.text("coding.look.changed-since", { count: look.changed_since.length });
  if (!findings.length) return uiText.text("coding.look.none");
  return fixed === findings.length ? uiText.text("coding.look.all-fixed", { count: fixed })
    : joined([...(fixed ? [uiText.text("coding.look.some-fixed", { count: fixed })] : []), ...(left ? [uiText.text("coding.look.some-left", { count: left })] : []), ...(waived ? [uiText.text("coding.look.some-waived", { count: waived })] : [])]);
}

/** Why it came to nothing. `failure`: how its round ended, in the words a round's own end is said in. */
export function missingWords({ missing }: Pick<AgentSecondLook, "missing">, failure = ""): string {
  return missing === "failed" ? failure ? uiText.text("coding.look.why-failed-by", { failure: unended(failure) }) : uiText.text("coding.look.why-failed") : missing === "no-result" ? uiText.text("coding.look.why-no-result")
    : missing === "not-begun" ? uiText.text("coding.look.why-not-begun") : uiText.text("coding.look.why-stopped");
}

const file = (path: string) => path.split("/").at(-1)!;
/** Where it is, and whether something that ran showed it. */
export const findingPlace = ({ file: path, line }: Pick<AgentLookFinding, "file" | "line">) => uiText.text("coding.look.at", { file: file(path), line });
export const findingMeta = (finding: AgentLookFinding) => [findingPlace(finding), uiText.text(finding.command === undefined ? "coding.look.by-reading" : "coding.look.by-running")].join(" · ");
/** What it looked at and what it could not establish, in its own words. */
export const coveredWords = ({ covered, unverified }: Pick<AgentSecondLook, "covered" | "unverified">) => sentences([covered ?? "", ...(unverified.length ? [uiText.text("coding.look.unverified", { items: format.list.text(unverified.map(unended)) })] : [])]);
/** A sentence as part of another. */
export const unended = (sentence: string) => sentence.trim().replace(/[。．.]+$/u, "");

/** One finding as the AI that is to put it right is given it: the other AI's words, and what it ran. */
export const findingText = ({ file: path, line, problem, effect, evidence, command, output, direction }: AgentLookFinding) =>
  [`${path}:${line}`, problem, effect, evidence, ...(direction ? [direction] : []), ...(command ? [`$ ${command}`] : []), ...(output ? [output] : [])].join("\n");
/** What the AI is told for findings to be put right, marked as no words of the person's. */
export const findingsSaid = (findings: readonly AgentLookFinding[]) => `${uiText.text("coding.look.fix-findings")}\n${quoted(findings.map(findingText).join("\n\n"))}`;

const SAID_CHARS = 200;
/** What another AI says is wrong, as part of a sentence of the person's: on one line, in quotes of its own, and no longer than can be taken in. All of it goes with `findingsSaid`. */
export function findingNamed({ problem }: Pick<AgentLookFinding, "problem">): string {
  const line = [...unended(problem).replace(/\s+/gu, " ").replace(/[「」『』“”"]/gu, "'")];
  return uiText.text("coding.look.says", { problem: line.length > SAID_CHARS ? `${line.slice(0, SAID_CHARS).join("")}…` : line.join("") });
}

/** How long one of its rounds took. */
export const lookSeconds = ({ started_at, ended_at }: AgentSecondLook["looks"][number]) => ended_at === undefined ? undefined : Math.max(0, (Date.parse(ended_at) - Date.parse(started_at)) / 1000);
