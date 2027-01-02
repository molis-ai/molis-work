import type { AgentDeeperLook, AgentLookAngle, AgentLookFinding, AgentLookLine, AgentLookRefuted, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import type { ReadingStep } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { escapeHtml, format, renderButton, renderEndList, renderStateRing, renderSwitch, t as uiText, type MwButtonOptions, type MwEndFact, type MwEndItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ANGLE_WORDS, coveredWords, findingMeta, findingPlace, leftBy, lookSeconds, lookWords, missedAngles, missingWords, unended } from "../round-look.js";

/** What another AI found in a round's work, as the page shows it (115-8): one more word on the round's line, what is behind it, and what is still left. */

export interface LookContext {
  readonly run_id: string;
  /** Something can be done about the whole of it here: it is the newest round, of this device. */
  readonly acts: boolean;
  /** What is left of it stands in the open, and something can be done about that: it is the newest round, or what came of a look the person asked for is newer than that one. */
  readonly open: boolean;
  /** No round is going on, and nothing of the session waits for the person: the AI can be asked to go on. */
  readonly goesOn: boolean;
  /** Whether each piece of work is looked over, as the person has it; absent until that is read. */
  readonly wanted?: boolean | undefined;
  /** The person is picking from which angles it is to be looked at more closely: those there are to pick from, and those picked. */
  readonly picking?: { readonly offered: readonly AgentLookAngle[]; readonly picked: ReadonlySet<AgentLookAngle> } | undefined;
  /** It is this device's own conversation: something can still be stopped or taken up again here, also of a round that is not the newest any more. */
  readonly live?: boolean;
  /** It is being looked at right now: what was found before waits for that. */
  readonly busy?: boolean;
  /** How a look that failed ended, in the words a round's own end is said in. */
  readonly failure?: string | undefined;
}

const SIGN = { same: " ", added: "+", removed: "-" } as const;
const codeHtml = (lines: readonly AgentLookLine[]) => `<pre class="coding-look__code" translate="no" tabindex="0">${lines.map(({ kind, text }) => `<span data-kind="${kind}">${SIGN[kind]} ${escapeHtml(text)}</span>`).join("")}</pre>`;
const foot = (html: string) => html ? `<div class="mw-turn-end__foot">${html}</div>` : "";
const press = (label: string, attrs: NonNullable<MwButtonOptions["attrs"]>) => renderButton({ label, variant: "ghost", size: "sm", attrs });

/** What one finding rests on, and what can be done about it there. */
function proofHtml(one: AgentLookFinding, { run_id, open, busy, goesOn, live }: LookContext, several: boolean): string {
  const how = one.command === undefined ? uiText.text("coding.look.read-so", { evidence: one.evidence }) : one.evidence, at = { "data-coding-look-run": run_id, "data-coding-finding": one.id };
  const output = one.output?.trim(), can = busy ? "" : one.stands === "waived" ? live ? press(uiText.text("coding.look.unleave"), { ...at, "data-coding-finding-leave": "false" }) : ""
    : !open || one.stands === "fixed" ? "" : (several && goesOn ? press(uiText.text("coding.look.fix-only"), { ...at, "data-coding-finding-fix": "" }) : "") + press(uiText.text("coding.look.leave"), { ...at, "data-coding-finding-leave": "true" });
  return `<div class="coding-look__proof"><p>${escapeHtml(one.effect)}</p><p class="coding-look__low">${escapeHtml(how)}</p>`
    + (output ? `<pre class="mw-process__tail coding-step-output" translate="no" tabindex="0">${escapeHtml(output)}</pre>` : one.lines?.length ? codeHtml(one.lines) : "") + foot(can) + "</div>";
}

const behind = (run_id: string, part: string) => `behind:look:${run_id}:${part}`;
const STANDS = { open: "coding.look.stands-left", left: "coding.look.stands-left", fixed: "coding.look.stands-fixed", waived: "coding.look.stands-waived" } as const;

/** What each angle looks for, for who picks. Nobody picks the structure: that one looks by itself. */
const ANGLE_HINTS = { logic: "coding.look.angle.logic-hint", rules: "coding.look.angle.rules-hint", past: "coding.look.angle.past-hint", quiet: "coding.look.angle.quiet-hint", tests: "coding.look.angle.tests-hint", types: "coding.look.angle.types-hint", plain: "coding.look.angle.plain-hint", safe: "coding.look.angle.safe-hint" } as const;

/** A deeper look as it is asked for and as it goes on: an angle a line, and how many AIs that makes. */
function deeperHtml(deeper: AgentDeeperLook | undefined, { run_id, picking, live }: LookContext): string {
  const at = { "data-coding-look-run": run_id }, row = (angle: AgentLookAngle, mark: string, came = "", tag = "div") => `<${tag} class="coding-deeper__row">${mark}<span>${escapeHtml(uiText.text(ANGLE_WORDS[angle]))}</span><small>${escapeHtml(uiText.text(ANGLE_HINTS[angle]))}</small><span class="coding-deeper__came">${escapeHtml(came)}</span></${tag}>`;
  if (!deeper) {
    const { offered, picked } = picking!, count = offered.filter(angle => picked.has(angle)).length;
    return `<div class="coding-deeper"><div class="coding-deeper__rows" role="group" aria-label="${escapeHtml(uiText.text("coding.look.angles"))}">${offered.map(angle => row(angle, `<input class="mw-check" type="checkbox" data-coding-angle="${angle}"${picked.has(angle) ? " checked" : ""}>`, "", "label")).join("")}</div>`
      + `<div class="coding-deeper__act">${renderButton({ label: uiText.text("coding.look.start"), variant: "secondary", size: "sm", disabled: !count, attrs: { ...at, "data-coding-deeper-start": "" } })}${press(uiText.text("common.control.cancel"), { ...at, "data-coding-deeper-cancel": "" })}<span role="status">${escapeHtml(count ? uiText.text("coding.look.will-open", { count }) : uiText.text("coding.look.pick-one"))}</span></div></div>`;
  }
  const over = (part: string) => deeper.looks.find(one => one.part === part && one.ended_at !== undefined), ring = (done: boolean, begun = true) => done ? renderStateRing({ state: "done", size: 14 }) : begun ? renderStateRing({ state: "running", size: 14 }) : "<i></i>";
  const came = (part: string) => { const one = over(part); return !one ? "" : one.found === undefined ? uiText.text("coding.look.failed") : one.found ? uiText.text("coding.look.count", { count: one.found }) : uiText.text("coding.look.count-none"); }, all = deeper.angles.every(over);
  return `<div class="coding-deeper"><div class="coding-deeper__rows" role="status">${deeper.angles.map(angle => row(angle, ring(Boolean(over(angle))), came(angle))).join("")}<div class="coding-deeper__row"${all ? "" : " data-waits"}>${ring(false, all)}<span>${escapeHtml(uiText.text("coding.look.refute"))}</span><small>${escapeHtml(uiText.text("coding.look.refute-hint"))}</small></div></div>`
    + `${live ? foot(press(uiText.text("coding.look.stop"), { ...at, "data-coding-look-stop": "" })) : ""}</div>`;
}
/** What is to be known of a deeper look that is over before what it found is read: what was not looked at, and that nobody argued. */
function deeperNotes({ deeper }: AgentSecondLook, failure: string | undefined): readonly string[] {
  if (!deeper || deeper.state === "looking") return [];
  if (deeper.state === "not-done") return [failure ? uiText.text("coding.look.why-deeper-failed-by", { failure }) : uiText.text("coding.look.why-deeper-failed")];
  const missed = missedAngles({ deeper }).map(angle => uiText.text(ANGLE_WORDS[angle]));
  return [...(missed.length ? [uiText.text("coding.look.angles-missed", { angles: format.list.text(missed) })] : []), ...(deeper.unargued ? [uiText.text("coding.look.not-argued")] : [])];
}

/** What opens behind the word: what was found and became of it, what it read and could not establish, and what can be done. What is left of the newest round stands in the open already. */
function openedHtml(look: AgentSecondLook, context: LookContext): string {
  if (look.deeper?.state === "looking" || context.picking) return `<div class="coding-look">${deeperHtml(look.deeper?.state === "looking" ? look.deeper : undefined, context)}</div>`;
  const { run_id, acts, open, wanted } = context, at = { "data-coding-look-run": run_id }, shown = open ? look.findings.filter(one => one.stands !== "left" && one.stands !== "open") : look.findings;
  const low = (text: string) => text ? `<p class="coding-look__low">${escapeHtml(text)}</p>` : "", lead = (text: string) => `<p>${escapeHtml(text)}</p>`;
  const going = look.state === "looking", missing = !going && look.missing !== undefined, stale = !going && look.changed_since?.length ? look.changed_since.map(path => path.split("/").at(-1)!) : [];
  const list = shown.length ? renderEndList(shown.map(one => ({ name: one.problem, note: findingPlace(one), value: uiText.text(STANDS[one.stands]), behind: { id: behind(run_id, one.id), html: proofHtml(one, context, false) }, attrs: { "data-reading-key": `look:${run_id}:${one.id}` } }))) : "";
  const can = going ? context.live ? press(uiText.text("coding.look.stop"), { ...at, "data-coding-look-stop": "" }) : "" : !acts ? ""
    : (context.goesOn ? press(uiText.text("coding.look.deeper"), { ...at, "data-coding-deeper": "" }) : "") + (missing ? press(uiText.text("coding.look.again"), { ...at, "data-coding-look-over": "" }) : stale.length ? press(uiText.text("coding.look.only-new"), { ...at, "data-coding-look-over": "changed" }) : "")
      + (wanted === undefined ? "" : renderSwitch({ label: uiText.text("coding.look.each-time"), checked: wanted, attrs: { "data-coding-look-setting": "" } }));
  return `<div class="coding-look">${missing ? lead(missingWords(look, context.failure)) : stale.length ? lead(uiText.text("coding.look.stale-lead", { files: format.list.text(stale), count: stale.length })) : ""}`
    + deeperNotes(look, context.failure).map(low).join("") + list + (going ? lead(uiText.text("coding.look.reading-now")) : low(coveredWords(look))) + foot(can) + "</div>";
}

/** The word on the round's line. */
export function lookFact(look: AgentSecondLook, context: LookContext): MwEndFact {
  return { name: uiText.text("coding.look.name"), value: lookWords(look), behind: { id: behind(context.run_id, "all"), html: openedHtml(look, context) }, attrs: { "data-reading-key": `look:${context.run_id}` } };
}

/** What did not stand once somebody had argued against all of it, each with why: what was refuted, and what says the same as another. */
export function refutedFact({ deeper, findings }: AgentSecondLook, { run_id }: LookContext): MwEndFact | undefined {
  if (!deeper || deeper.state === "looking" || !deeper.refuted.length) return undefined;
  const why = ({ why, same_as }: AgentLookRefuted) => { const other = same_as === undefined ? undefined : findings.find(one => one.id === same_as); return other ? uiText.text("coding.look.same-as", { problem: unended(other.problem) }) : why; };
  return { name: uiText.text("coding.look.refuted", { count: deeper.refuted.length }), attrs: { "data-reading-key": `look-refuted:${run_id}` }, behind: { id: behind(run_id, "refuted"), html: `<div class="coding-look">${renderEndList(deeper.refuted.map(one => ({ name: one.problem, note: why(one) })))}</div>` } };
}

/** Of the newest work that changed files and that nobody looked over, as where the person has it turned off: that it was not, with the switch and a way to have it done now. */
export function unlookedFact({ run_id, wanted }: LookContext): MwEndFact {
  return { name: uiText.text("coding.look.name"), value: uiText.text("coding.look.not-made"), attrs: { "data-reading-key": `look:${run_id}` }, behind: { id: behind(run_id, "all"),
    html: `<div class="coding-look">${foot(press(uiText.text("coding.look.now"), { "data-coding-look-run": run_id, "data-coding-look-over": "" }) + renderSwitch({ label: uiText.text("coding.look.each-time"), checked: wanted === true, attrs: { "data-coding-look-setting": "" } }))}</div>` } };
}

/** What is still left of it, each in two lines. What a command showed has the mark of what went wrong; what was read so is another AI's view. */
export function lookItems(look: AgentSecondLook, context: LookContext): readonly MwEndItem[] {
  const left = leftBy(look);
  return left.map(one => ({ name: one.problem, meta: findingMeta(one), ...(one.command === undefined ? { read: true } : { failed: true }), behind: { id: behind(context.run_id, one.id), html: proofHtml(one, context, left.length > 1) }, attrs: { "data-reading-key": `look:${context.run_id}:${one.id}` } }));
}

/** Its rounds among the round's steps, each at the time it began. `time`: how long it took, as people say it. `said`: what the round had answered by then, which stands in no conversation as its answer. */
export function lookSteps(look: AgentSecondLook, time: (seconds: number) => string, said?: string): readonly { readonly at: string; readonly step: ReadingStep }[] {
  const files = uiText.text("coding.reading.files", { count: look.files.length });
  return look.looks.map((one, at) => {
    // Two may go on at once. One with no end, and nothing going on any more, was cut short.
    const going = look.state === "looking" && one.ended_at === undefined && Date.parse(one.started_at) >= Date.parse(look.started_at), seconds = lookSeconds(one), name = uiText.text(one.part === "structure" ? "coding.look.step-structure" : one.again ? "coding.look.step-again" : "coding.look.step", { files });
    const result = going ? "" : one.found === undefined ? uiText.text(one.ended_at === undefined || look.missing === "stopped" ? "coding.look.cut-short" : "coding.look.failed") : one.again ? uiText.text(one.found ? "coding.look.some-left" : "coding.look.step-all-fixed", { count: one.found }) : one.found ? uiText.text("coding.look.step-found", { count: one.found }) : uiText.text("coding.look.none");
    const done = [name, result, ...(seconds === undefined ? [] : [time(seconds)])].filter(Boolean).join(" · ");
    return { at: one.started_at, step: { id: `look:${one.run_id ?? at}`, icon: "search", outcome: going ? "running" : "done", words: { name, doing: uiText.text(one.again ? "coding.look.checking-now" : "coding.look.reading-now"), done }, shown: going, tally: { key: "look", say: () => uiText.text("coding.look.tally") }, ...(at === 0 && said ? { detail: said } : {}) } };
  });
}
