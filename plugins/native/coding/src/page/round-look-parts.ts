import type { AgentLookFinding, AgentLookLine, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import type { ReadingStep } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { escapeHtml, format, renderButton, renderEndList, renderSwitch, t as uiText, type MwButtonOptions, type MwEndFact, type MwEndItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { coveredWords, findingMeta, findingPlace, leftBy, lookSeconds, lookWords, missingWords } from "../round-look.js";

/** What another AI found in a round's work, as the page shows it (115-8): one more word on the round's line, what is behind it, and what is still left. */

export interface LookContext {
  readonly run_id: string;
  /** Something can be done about it here: it is the newest round, of this device. */
  readonly acts: boolean;
  /** No round is going on, and nothing of the session waits for the person: the AI can be asked to go on. */
  readonly goesOn: boolean;
  /** Whether each piece of work is looked over, as the person has it; absent until that is read. */
  readonly wanted?: boolean | undefined;
  /** It is this device's own conversation, whichever round this is. */
  readonly live?: boolean;
  /** How a look that failed ended, in the words a round's own end is said in. */
  readonly failure?: string | undefined;
}

const SIGN = { same: " ", added: "+", removed: "-" } as const;
const codeHtml = (lines: readonly AgentLookLine[]) => `<pre class="coding-look__code" translate="no" tabindex="0">${lines.map(({ kind, text }) => `<span data-kind="${kind}">${SIGN[kind]} ${escapeHtml(text)}</span>`).join("")}</pre>`;
const foot = (html: string) => html ? `<div class="mw-turn-end__foot">${html}</div>` : "";
const press = (label: string, attrs: NonNullable<MwButtonOptions["attrs"]>) => renderButton({ label, variant: "ghost", size: "sm", attrs });

/** What one finding rests on, and what can be done about it there. */
function proofHtml(one: AgentLookFinding, { run_id, acts, goesOn, live }: LookContext, several: boolean): string {
  const how = one.command === undefined ? uiText.text("coding.look.read-so", { evidence: one.evidence }) : one.evidence, at = { "data-coding-look-run": run_id, "data-coding-finding": one.id };
  const output = one.output?.trim(), can = one.stands === "waived" ? live ? press(uiText.text("coding.look.unleave"), { ...at, "data-coding-finding-leave": "false" }) : ""
    : !acts || one.stands === "fixed" ? "" : (several && goesOn ? press(uiText.text("coding.look.fix-only"), { ...at, "data-coding-finding-fix": "" }) : "") + press(uiText.text("coding.look.leave"), { ...at, "data-coding-finding-leave": "true" });
  return `<div class="coding-look__proof"><p>${escapeHtml(one.effect)}</p><p class="coding-look__low">${escapeHtml(how)}</p>`
    + (output ? `<pre class="mw-process__tail coding-step-output" translate="no" tabindex="0">${escapeHtml(output)}</pre>` : one.lines?.length ? codeHtml(one.lines) : "") + foot(can) + "</div>";
}

const behind = (run_id: string, part: string) => `behind:look:${run_id}:${part}`;
const STANDS = { open: "coding.look.stands-left", left: "coding.look.stands-left", fixed: "coding.look.stands-fixed", waived: "coding.look.stands-waived" } as const;

/** What opens behind the word: what was found and became of it, what it read and could not establish, and what can be done. What is left of the newest round stands in the open already. */
function openedHtml(look: AgentSecondLook, context: LookContext): string {
  const { run_id, acts, wanted } = context, at = { "data-coding-look-run": run_id }, shown = acts ? look.findings.filter(one => one.stands !== "left" && one.stands !== "open") : look.findings;
  const low = (text: string) => text ? `<p class="coding-look__low">${escapeHtml(text)}</p>` : "", lead = (text: string) => `<p>${escapeHtml(text)}</p>`;
  const going = look.state === "looking", missing = !going && look.missing !== undefined, stale = !going && look.changed_since?.length ? look.changed_since.map(path => path.split("/").at(-1)!) : [];
  const list = shown.length ? renderEndList(shown.map(one => ({ name: one.problem, note: findingPlace(one), value: uiText.text(STANDS[one.stands]), behind: { id: behind(run_id, one.id), html: proofHtml(one, context, false) }, attrs: { "data-reading-key": `look:${run_id}:${one.id}` } }))) : "";
  const can = !acts ? "" : going ? press(uiText.text("coding.look.stop"), { ...at, "data-coding-look-stop": "" })
    : (missing ? press(uiText.text("coding.look.again"), { ...at, "data-coding-look-over": "" }) : stale.length ? press(uiText.text("coding.look.only-new"), { ...at, "data-coding-look-over": "changed" }) : "")
      + (wanted === undefined ? "" : renderSwitch({ label: uiText.text("coding.look.each-time"), checked: wanted, attrs: { "data-coding-look-setting": "" } }));
  return `<div class="coding-look">${missing ? lead(missingWords(look, context.failure)) : stale.length ? lead(uiText.text("coding.look.stale-lead", { files: format.list.text(stale), count: stale.length })) : ""}`
    + list + (going ? lead(uiText.text("coding.look.reading-now")) : low(coveredWords(look))) + foot(can) + "</div>";
}

/** The word on the round's line. */
export function lookFact(look: AgentSecondLook, context: LookContext): MwEndFact {
  return { name: uiText.text("coding.look.name"), value: lookWords(look), behind: { id: behind(context.run_id, "all"), html: openedHtml(look, context) }, attrs: { "data-reading-key": `look:${context.run_id}` } };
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
    const last = at === look.looks.length - 1, seconds = lookSeconds(one), going = look.state === "looking" && last, name = uiText.text(one.again ? "coding.look.step-again" : "coding.look.step", { files });
    const result = going ? "" : one.found === undefined ? uiText.text(last && look.missing !== "stopped" ? "coding.look.failed" : "coding.look.cut-short") : one.again ? uiText.text(one.found ? "coding.look.some-left" : "coding.look.step-all-fixed", { count: one.found }) : one.found ? uiText.text("coding.look.step-found", { count: one.found }) : uiText.text("coding.look.none");
    const done = [name, result, ...(seconds === undefined ? [] : [time(seconds)])].filter(Boolean).join(" · ");
    return { at: one.started_at, step: { id: `look:${one.run_id}`, icon: "search", outcome: going ? "running" : "done", words: { name, doing: uiText.text(one.again ? "coding.look.checking-now" : "coding.look.reading-now"), done }, shown: going, tally: { key: "look", say: () => uiText.text("coding.look.tally") }, ...(at === 0 && said ? { detail: said } : {}) } };
  });
}
