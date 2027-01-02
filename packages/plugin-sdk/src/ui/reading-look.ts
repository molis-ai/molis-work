import type { AgentLookFinding, AgentLookLine, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { escapeHtml } from "./html.js";
import type { MwEndItem } from "./reading.js";
import { format, t as uiText } from "./text.js";

/** What another AI found in somebody's work (115-8), wherever it is read: in the conversation the work was done in, and where it was asked for. */

const ANGLES = { logic: "common.look.angle.logic", rules: "common.look.angle.rules", past: "common.look.angle.past", quiet: "common.look.angle.quiet", tests: "common.look.angle.tests", types: "common.look.angle.types", plain: "common.look.angle.plain", safe: "common.look.angle.safe", structure: "common.look.angle.structure" } as const;
/** What an angle is called. */
export const lookAngle = (angle: keyof typeof ANGLES): string => uiText.text(ANGLES[angle]);

/** What is still to be put right, as far as the person has not said to leave it. */
export const lookLeft = (look: AgentSecondLook | undefined): readonly AgentLookFinding[] => look?.state === "looking" ? [] : look?.findings.filter(one => one.stands === "left" || one.stands === "open") ?? [];
export const lookPlace = ({ file, line }: Pick<AgentLookFinding, "file" | "line">) => uiText.text("common.look.at", { file: file.split("/").at(-1)!, line });

const SIGN = { same: " ", added: "+", removed: "-" } as const;
const codeHtml = (lines: readonly AgentLookLine[]) => `<pre class="mw-look__code" translate="no" tabindex="0">${lines.map(({ kind, text }) => `<span data-kind="${kind}">${SIGN[kind]} ${escapeHtml(text)}</span>`).join("")}</pre>`;
/** What one finding rests on. `can`: what can be done about it there, as markup. */
export function renderLookProof({ effect, evidence, command, output, lines }: AgentLookFinding, can = ""): string {
  const printed = output?.trim();
  return `<div class="mw-look__proof"><p>${escapeHtml(effect)}</p><p class="mw-look__low">${escapeHtml(command === undefined ? uiText.text("common.look.read-so", { evidence }) : evidence)}</p>`
    + (printed ? `<pre class="mw-process__tail mw-look__output" translate="no" tabindex="0">${escapeHtml(printed)}</pre>` : lines?.length ? codeHtml(lines) : "") + (can ? `<div class="mw-turn-end__foot">${can}</div>` : "") + "</div>";
}

/** Where a finding is, from which angle it was seen, and whether something that ran showed it. */
export const lookMeta = (finding: AgentLookFinding) => [lookPlace(finding), ...(finding.angle ? [lookAngle(finding.angle)] : []), uiText.text(finding.command === undefined ? "common.look.by-reading" : "common.look.by-running")].join(" · ");
/** One finding that is left, in two lines. What a command showed has the mark of what went wrong; what was read so is another AI's view. */
export const lookItem = (finding: AgentLookFinding, behind: string, can = ""): MwEndItem =>
  ({ name: finding.problem, meta: lookMeta(finding), ...(finding.command === undefined ? { read: true } : { failed: true }), behind: { id: behind, html: renderLookProof(finding, can) } });

/** Which version a review looked at: when it began, how many files, whether git had them so, and how many have changed after it. Undefined for a look nobody asked for: that one is about the work it stands with. */
export function lookVersion({ review, started_at, files, changed_since }: AgentSecondLook, today: Date = new Date()): string | undefined {
  if (!review) return undefined;
  const at = { time: format.date(started_at, new Date(started_at).toDateString() === today.toDateString() ? "time" : "datetime"), files: uiText.text("common.look.files", { count: files.length }) };
  const seen = uiText.text(review.committed === undefined ? "common.look.version" : review.committed ? "common.look.version-committed" : "common.look.version-uncommitted", at);
  return changed_since?.length ? uiText.text("common.reading.join", { a: seen, b: uiText.text("common.look.changed-since", { count: changed_since.length }) }) : seen;
}

/** What matters and nobody could establish, in a sentence; nothing where there is none. */
export const lookUnverified = ({ unverified }: Pick<AgentSecondLook, "unverified">) => unverified.length ? uiText.text("common.look.unverified", { items: format.list.text(unverified.map(unended)) }) : "";

/** Text of somebody else's, marked off from the words around it whatever it has in it. */
export function quoted(value: string): string {
  const fence = "`".repeat(Math.max(3, ...(value.match(/`+/g) ?? []).map(item => item.length + 1)));
  return `${fence}\n${value}\n${fence}`;
}
/** A sentence as part of another. */
export const unended = (sentence: string) => sentence.trim().replace(/[。．.]+$/u, "");
const SAID_CHARS = 200;
/**
 * What another AI says is wrong, as part of a sentence of the person's: on one line, in quotes of its own, and no longer than can be taken in. All of it goes
 * with `findingsSaid`. It is never cut inside an address or a run of letters, digits and signs: other devices read it, and half a key would be known for none there (C-02).
 */
export function findingNamed({ problem }: Pick<AgentLookFinding, "problem">): string {
  const line = [...unended(problem).replace(/\s+/gu, " ").replace(/[「」『』“”"]/gu, "'")];
  return uiText.text("common.look.says", { problem: line.length > SAID_CHARS ? `${line.slice(0, SAID_CHARS).join("").replace(/[!-~]*:\/\/\S*$|[!-~]+$/u, "").trimEnd()}…` : line.join("") });
}

/** One finding as the AI that is to put it right is given it: the other AI's words, and what it ran. */
export const findingText = ({ file, line, problem, effect, evidence, command, output, direction }: AgentLookFinding) =>
  [`${file}:${line}`, problem, effect, evidence, ...(direction ? [direction] : []), ...(command ? [`$ ${command}`] : []), ...(output ? [output] : [])].join("\n");
/** What the AI is told for findings to be put right, marked as no words of the person's. */
export const findingsSaid = (findings: readonly AgentLookFinding[]) => `${uiText.text("common.look.fix-findings")}\n${quoted(findings.map(findingText).join("\n\n"))}`;
