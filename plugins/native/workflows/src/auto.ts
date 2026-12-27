import type { ActionReference, EffectClass, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiIntlLocale, activeUiLocale, format } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Ability } from "./catalog.js";
import { asText, isStepValue, type AbilityStep, type ValueSource, type WorkflowStart, type WorkflowStep } from "./shape.js";
import { flatSteps } from "./tree.js";

/**
 * A workflow that starts by itself (decision 119): off until the person turns it on, on this computer, for what it does then. What they agreed to
 * is kept as one line for each thing it does and on which way (`Agreed`), so an edit that adds nothing leaves it on, and one that does stops it
 * until they have looked.
 */

/** What an ability is now, for telling words from the things it is done to. */
export type AbilityNow = (action: ActionReference) => Pick<Ability, "effect" | "fields" | "service"> & { readonly status?: ActionReference } | undefined;

/** Why it is off, or what became of a time it did not run at. Shown on the workflow until the next run or until it is turned on again. */
export type AutoNote =
  | { readonly kind: "changed"; readonly by: "assistant" | "tool" | "computer"; readonly at: string }
  | { readonly kind: "busy"; readonly at: string }
  | { readonly kind: "cut"; readonly at: string }
  /** What it watched was deleted. */
  | { readonly kind: "gone"; readonly at: string }
  /** It and the named workflow set each other off; none is named when it was another plugin that changed what this one watches because of what this one did. */
  | { readonly kind: "loop"; readonly at: string; readonly workflow_id?: string; readonly title?: string };

/** One thing the person agreed to: what it is, and on which way it is done. `says` is for showing what was added since. */
export interface Agreed { readonly line: string; readonly step_id?: string }

/** This computer's own record of one workflow (never synced: another computer is turned on by itself). */
export interface AutoRecord {
  readonly on: boolean;
  /** How often the person turned it on: each time is a decision of its own, also when nothing changed since the last. */
  readonly round: number;
  /** Names what the person agreed to; the platform's grant is for this and nothing else. */
  readonly version: string;
  readonly agreed: readonly string[];
  /** What the workflow does as it stands now, worked out at the last edit. */
  readonly now: readonly string[];
  /** The steps and the start as they were when it was turned on, to go back to. */
  readonly was: { readonly steps: readonly WorkflowStep[]; readonly start?: WorkflowStart };
  readonly note?: AutoNote;
  /** What it watches changed again while a run was not over: one more is due once that is. */
  readonly owes?: { readonly at: string; readonly from?: readonly string[] };
}

const reference = ({ provider_id, capability_id }: ActionReference) => [provider_id, capability_id];
/** The names a schema gives its blanks for words. Never a person's own words; a blank that is not here is only asked about once more, not less. */
const FOR_WORDS: ReadonlySet<string> = new Set(["title", "name", "text", "body", "markdown", "content", "message", "note", "notes", "description", "summary", "instructions", "prompt", "question", "reason", "statement", "comment", "caption"]);
/** The names it gives those for what it is done to, by the handbook's convention: the card says that which one is only known then. Nothing is decided by it. */
const NAMES_A_THING = /(?:^|_)(?:ids?|keys?|urls?|paths?)$/;
/** Whether this blank is only words: a text the person wrote themselves, results of earlier steps between them or not, into something it changes. What it reads, what it does it to, and a blank that takes one result whole are not. */
const isWords = (name: string, source: ValueSource, field: Ability["fields"][number] | undefined, effect: EffectClass | undefined): boolean =>
  effect !== "read" && effect !== undefined && field?.type === "text" && !field.choices && !field.subject && FOR_WORDS.has(name) && !isStepValue(source) && !("label" in source && source.label !== undefined);

function inputsOf(step: AbilityStep, ability: ReturnType<AbilityNow>): unknown {
  return Object.keys(step.input).sort().flatMap(name => name !== "account" && isWords(name, step.input[name]!, ability?.fields.find(field => field.name === name), ability?.effect) ? [] : [[name, step.input[name]]]);
}

/**
 * Everything the workflow does by itself, each with what has to hold before it is done: that a judge step let the run through or gave this answer,
 * that the person has read something, that there was something new to go through. The order of steps that hold nothing back is not part of it.
 */
export function agreementOf(steps: readonly WorkflowStep[], start: WorkflowStart | undefined, ability: AbilityNow): Agreed[] {
  // `each`: the step it is done over and over in. One that is done once and one that is done for every thing of a list are not the same.
  const walk = (list: readonly WorkflowStep[], way: readonly string[], each = ""): Agreed[] => {
    const lines: Agreed[] = [];
    let gates = way;
    for (const step of list) {
      const one = (...what: unknown[]) => { lines.push({ line: JSON.stringify([gates, each, ...what]), step_id: step.step_id }); };
      if (step.type === "ability") one("ability", ...reference(step.action), inputsOf(step, ability(step.action)));
      if (step.type === "ai") one(step.how === "work" ? "work" : "write", step.role && (step.role.ref ?? { title: step.role.title }) || null);
      if (step.type === "each") { one("each", step.uses, step.all ? "all" : "new"); lines.push(...walk(step.steps, gates, step.step_id)); }
      if (step.type === "judge") {
        one("judge", step.uses, step.rule ? reference(step.rule) : step.test ?? null);
        // Every answer the run goes on after, with steps of its own or without.
        for (const answer of step.paths ? step.paths.flatMap(path => path.when) : step.rule ? step.pass ?? [] : ["yes"]) one("goes-on", step.step_id, answer);
        for (const path of step.paths ?? []) for (const answer of path.when) lines.push(...walk(path.steps, [...gates, `${step.step_id}:${answer}`], each));
      }
      // What comes after waits for this step: for its answer, for the person, or for there to be something new. Leaving one out lets it do more.
      // So does what is inside it: an answer that ends the run, or something to read there, holds back what comes after the whole of it.
      gates = [...gates, ...flatSteps([step]).filter(one => one.type === "judge" || one.type === "review" || one.type === "each").map(one => one.step_id)];
    }
    return lines;
  };
  // Another time adds nothing; a way to start, or another object to start for, does.
  return [...(start?.time ? [{ line: JSON.stringify([[], "", "start", "time"]) }] : []), ...(start?.watch ? [{ line: JSON.stringify([[], "", "start", "watch", start.watch.owner, start.watch.kind, start.watch.id]) }] : []), ...walk(steps, [])];
}
const linesOf = (agreed: readonly Agreed[]): string[] => agreed.map(one => one.line).sort();
export const agreedKeys = (steps: readonly WorkflowStep[], start: WorkflowStart | undefined, ability: AbilityNow): string[] => linesOf(agreementOf(steps, start, ability));
export const versionOf = (keys: readonly string[]): string => sha256Json(keys);

/**
 * What is more than was agreed to. Each thing done has to be covered by one of its own that was: the same thing, held back by nothing that does not
 * hold it back now as well. So a second step just like the first is one more, and a judge step taken out frees what came after it.
 */
export function beyond({ agreed, now }: Pick<AutoRecord, "agreed" | "now">): string[] {
  const read = (lines: readonly string[]) => lines.map(line => { const [gates, ...what] = JSON.parse(line) as [string[], ...unknown[]]; return { line, gates, what: JSON.stringify(what) }; });
  const had = read(agreed), wants = read(now), covers = new Map<number, number>();
  const cover = (at: number, tried: Set<number>): boolean => had.some((one, index) => {
    if (tried.has(index) || one.what !== wants[at]!.what || !one.gates.every(gate => wants[at]!.gates.includes(gate))) return false;
    tried.add(index);
    const other = covers.get(index);
    if (other !== undefined && !cover(other, tried)) return false;
    covers.set(index, at);
    return true;
  });
  return wants.flatMap((want, at) => cover(at, new Set()) ? [] : [want.line]);
}
/** Whether nothing was added to what the person agreed to. */
export const addsNothing = (record: Pick<AutoRecord, "agreed" | "now">): boolean => !beyond(record).length;

/** What the platform's card lists, and the grant covers. The words come from the steps; what each action is comes from its owner. */
export function usesOf(steps: readonly WorkflowStep[], ability: AbilityNow, say: { readonly writes: (instructions: string) => string; readonly reads: () => string; /** Reads how a role works, for a step that writes as one. */ readonly role?: ExactActionReference }): UnattendedUse[] {
  const uses: UnattendedUse[] = [];
  for (const step of flatSteps(steps)) {
    if (step.type === "ability") {
      const now = ability(step.action), account = step.input.account, sources = Object.entries(step.input).filter(([name]) => name !== "account");
      const labels = sources.flatMap(([, source]) => "label" in source && source.label ? [source.label] : []);
      const about = labels.length < 2 ? labels[0] : activeUiLocale() ? format.list.text(labels) : new Intl.ListFormat(activeUiIntlLocale()).format(labels);
      const later = sources.some(([name, source]) => isStepValue(source) && (NAMES_A_THING.test(name) || !!now?.fields.find(field => field.name === name)?.subject));
      uses.push({ action: { ...step.action }, ...(account && "value" in account && account.value ? { account: asText(account.value) } : {}), ...(about ? { about } : {}), ...(later && now?.effect !== "read" ? { later: true as const } : {}) });
      // Work it starts is followed to its end.
      if (now?.status) uses.push({ action: { capability_id: now.status.capability_id, provider_id: now.status.provider_id ?? step.action.provider_id } });
    }
    if (step.type === "ai" && step.how === "write" && step.role?.ref && step.role.ref.kind !== "assistant" && say.role) uses.push({ action: { ...say.role }, role: step.role.ref, about: step.role.title });
    if (step.type === "ai") uses.push({ kind: step.how === "write" ? "model" : "person", about: say.writes(step.instructions.trim()) });
    if (step.type === "review") uses.push({ kind: "person", about: say.reads() });
    if (step.type === "judge" && step.rule) uses.push({ action: { capability_id: step.rule.capability_id, provider_id: step.rule.provider_id } });
  }
  return uses;
}
