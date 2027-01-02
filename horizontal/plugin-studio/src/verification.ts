import { isDeepStrictEqual } from "node:util";
import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxDraftRef, StudioQaBrowserPort, StudioQaStep, StudioSandboxPort } from "./actions.js";
import type { StudioRequirement } from "./qa.js";

// Only the lead sets the required entry point. The verifier supplies inputs and expectations, never the measured values.
export const verificationRoute = { enum: ["action", "saved", "refused", "table", "page", "page_saved", "layout", "person"],
  description: "Use action for an API result, saved for a write followed by a read after reopening, refused for what has to be turned down and leave nothing behind, table for repeating the supplied import and reopening, page for a control, a field that is filled, a drag or a scroll, page_saved for the same followed by reopening and reading back, layout for measurable appearance, person for personal judgment." } as const;
export type VerificationRoute = typeof verificationRoute.enum[number];

const name = { type: "string", minLength: 1 } as const;
/** What a person does with the page beside typing, by the names QA uses in a look and in a run alike. */
export const gesture = {
  node: { ...name, description: "A control's token from the last look: what click presses, the field type fills, or what drag takes hold of." },
  keys: { type: "array", minItems: 1, items: name },
  to: { enum: ["down", "up"], description: "Which way scroll goes, most of a screen; down unless said." },
  by: { type: "object", additionalProperties: false, properties: { right: { type: "integer" }, down: { type: "integer" } }, description: "How far drag moves what it takes hold of, in pixels; below zero goes left or up. Left out with text, the mouse goes over that passage and selects it." },
} as const;
/** What is done to the page in one step, whose result is then seen on it. */
const USES = ["click", "type", "press", "drag", "scroll"] as const;
const uses = (kind: string): kind is typeof USES[number] => USES.some(one => one === kind);
export const exercise = { type: "array", minItems: 1, items: { type: "object", additionalProperties: false, properties: {
  kind: { enum: ["invoke", "tables", "reopen", ...USES, "layout"] },
  capability_id: name, plugin_uuid: name, input: {},
  checks: { type: "array", minItems: 1, items: { type: "object", properties: {
    path: { type: "array", items: name, description: "Keys from the output. Use [] for the whole value, or length on a list." }, equals: {},
  }, required: ["path", "equals"] } },
  refused: { ...name, description: "For an invoke of a requirement checked by refused, in place of checks: the error code the plugin's own action gives, or actions.input_invalid where the input its Manifest declares does not take it." },
  ...gesture, text: { ...name, description: "For type: what the field is to hold, in place of what it holds, a day as YYYY-MM-DD. For drag without a node: the passage on the screen to go over or take hold of, which may be part of a line." },
  shows: { ...name, description: "All the words of one element or line as the last look gives them, never a part. With click, type, press or drag they come with this step, on the page or in what it says outside it. What you type yourself is none of it. With scroll they are out of sight before it and on the screen after." },
  hides: { ...name, description: "For click, type, press, drag or scroll, in place of shows: the words that are on the page before this step and nowhere on it afterwards, or for scroll no longer on the screen." },
}, required: ["kind"] } } as const;

export type Exercise = InferActionInput<{ type: "object"; properties: { run: typeof exercise }; required: ["run"] }>["run"];
type Step = Exercise[number];
export const STUDIO_LAYOUT_WIDTHS = [320, 390, 600, 1024, 1440] as const;
export interface LayoutSample {
  readonly width: number;
  readonly theme: "light" | "dark";
  readonly controls: number;
  readonly issues: readonly string[];
}
export interface Observation {
  readonly kind: Step["kind"];
  readonly ok: boolean;
  readonly capability_id?: string;
  readonly plugin_uuid?: string;
  /** What the person knows that action by. It is looked up as they read the record, and never kept in it. */
  readonly action?: string;
  readonly visible?: boolean;
  readonly completed?: boolean;
  readonly checks?: number;
  readonly matched?: number;
  /** Keep cardinality differences and check positions, never the returned rows or personal fields. */
  readonly counts?: readonly { expected: number; actual: number }[];
  readonly mismatches?: readonly number[];
  /** The code the call was to be turned down with and, where its declared input did that, which fields by which rule. */
  readonly refused?: string;
  readonly fields?: readonly { readonly path: string; readonly rule: string }[];
  readonly rows?: number;
  readonly kept?: number;
  /** Tables the person gave that this build no longer takes. */
  readonly left_out?: number;
  readonly layout?: readonly LayoutSample[];
}

export interface Verification {
  readonly instance: string;
  readonly steps: readonly Observation[];
}
/** `problem` is told to QA and never kept: what a step ran into or, with `unfit`, why the run settles nothing either way. */
export interface Verified { readonly steps: readonly Observation[]; readonly problem?: string; readonly unfit?: true }

type Actions = NonNullable<PluginManifest["actions"]>;
const isOwn = (step: Step): boolean => step.kind === "invoke" && !step.plugin_uuid;
const does = (actions: Actions, id: string | undefined, operation: "query" | "command"): boolean => actions.some(one => one.capability_id === id && one.operation === operation);

type Declared = Pick<PluginManifest, "actions" | "requires">;
/** Whether a requirement checked this way can name this action: one the build does not have, or that cannot do what is looked for, can never be seen to hold. */
export function nameable({ via }: Pick<StudioRequirement, "via">, id: string, { actions = [], requires = [] }: Declared): boolean {
  if (via === "saved" || via === "page_saved") return does(actions, id, "command");
  if (via === "table") return does(actions, id, "query");
  return [...actions, ...(via === "page" ? requires : [])].some(({ capability_id }) => capability_id === id);
}

const squeezed = (words: string): string => words.replace(/\s+/gu, "").toLowerCase();

/** What is wrong with a run as it is written, for QA to write another; nothing of it is carried out. `declared`: the build's own. `tables`: there are some to put in. */
export function wrongWith(need: StudioRequirement, run: Exercise, declared: Declared, tables: boolean): string | undefined {
  const { via, capability_id: named } = need, first = run[0]!, last = run.at(-1)!, actions = declared.actions ?? [];
  for (const step of run) {
    if (step.kind === "invoke" && !step.capability_id) return "Name the capability_id of each invoke";
    if (step.refused && via !== "refused") return "This requirement is not about a refusal: where the call is turned down, it has failed. What has to be refused is a requirement of its own, which the lead sets";
    if (step.refused && (step.kind !== "invoke" || step.checks)) return "refused stands on an invoke, in place of checks: a call that is turned down answers nothing to check";
    if (step.kind === "click" && !step.node || step.kind === "press" && !step.keys?.length) return "Give click the node of a control from the last look, and press its keys";
    if (step.kind === "drag" && (step.node ? step.text || !step.by : !step.text?.trim())) return "Give drag the node of a control and by, how far it goes, or the text of a passage on the screen to go over";
    if (step.kind === "type" && (!step.node || !step.text?.trim())) return "Give type the node of a field from the last look, and in text what it is to hold";
    // The page is to make something of it: one that only says it back has shown nothing but what QA put there.
    if (step.kind === "type" && step.shows && squeezed(step.text!).includes(squeezed(step.shows))) return `"${step.shows}" is what you type yourself: give in shows what the page makes of it, or type something that comes out otherwise`;
    if (uses(step.kind) && !step.shows?.trim() === !step.hides?.trim()) return `Give ${step.kind} either shows, the words that come, or hides, the words that go`;
  }
  if (named && via !== "layout" && via !== "person" && !nameable(need, named, declared)) return `This requirement names ${named}, ${!actions.some(({ capability_id }) => capability_id === named) ? "and this build has no such action" : via === "table" ? "which is no query of this draft and so reads nothing" : "which is no command of this draft and so writes nothing"}: have the lead put the right name in the list, which it may do in any of its turns`;
  const kinds = run.map(({ kind }) => uses(kind) ? "use" : kind).join(" ");
  switch (via) {
    case "person": return "Personal judgment stays with the person: record it as unverifiable and say what they are to look at";
    case "layout": return kinds !== "layout" || !last.shows?.trim() ? "Checked by layout: one layout step with shows, the words that have to be readable" : undefined;
    case "page": return kinds !== "use" ? "Checked by page: one click, type, press, drag or scroll, which shows what came of it" : wrongControl(need, first);
    case "action":
      if (run.some(({ kind }) => kind !== "invoke") || !last.checks) return "Checked by action: invoke steps, and the last with checks";
      return run.some(isOwn) ? wrongAction(need, run) : "Test this draft, not only a plugin beside it";
    case "refused": {
      const reads = kinds.endsWith(" reopen invoke"), turned = reads ? run.slice(0, -2) : run;
      if (turned.some(({ kind, refused }) => kind !== "invoke" || !refused)) return "Checked by refused: one or more invokes with refused and then, to show that nothing was kept, reopen and an invoke that reads. Put what they need in place beforehand";
      if (!turned.some(isOwn)) return "Test this draft, not only a plugin beside it";
      // What its declared input stops never reaches the plugin's code; whatever that code refuses, it may have kept before.
      const writes = turned.find(step => isOwn(step) && step.refused !== "actions.input_invalid" && does(actions, step.capability_id, "command"));
      if (!reads && writes && actions.some(({ operation }) => operation === "query")) return `${writes.capability_id} can write, and may have kept what it then refused: after it reopen, then invoke a query of this draft with checks for exactly what was there before`;
      return wrongAction(need, turned) ?? (reads ? wrongRead(last, actions) : undefined);
    }
    case "table":
      if (kinds !== "tables reopen invoke") return "Checked by table: tables, reopen, then an invoke that reads, with nothing in between";
      if (!tables) return "No table was given to this draft that it could put in";
      return wrongRead(last, actions) ?? wrongAction(need, run);
    case "page_saved":
      if (kinds !== "use reopen invoke") return "Checked by page_saved: one click, type, press, drag or scroll, reopen, then an invoke that reads, with nothing in between";
      if (!does(actions, named ?? first.capability_id, "command")) return "Name on the first step the capability_id of the command the page calls to save";
      return wrongControl(need, first) ?? wrongRead(last, actions);
    case "saved": {
      if (run.length < 3 || run.at(-2)!.kind !== "reopen" || run.some(({ kind }, at) => kind !== "invoke" && at !== run.length - 2)) return "Checked by saved: invoke the write, reopen, then an invoke that reads, with nothing after the reopening but that";
      const writes = run.slice(0, -2).filter(step => isOwn(step) && does(actions, step.capability_id, "command")), other = named && writes.find(step => step.capability_id !== named);
      if (!writes.some(step => !named || step.capability_id === named)) return `Call ${named ?? "the command of this draft that writes"} before you reopen it`;
      if (other) return `This requirement is about ${named}, and what ${other.capability_id} writes could stand for what that one lost: leave it out, and put what the run needs in place beforehand`;
      return wrongRead(last, actions);
    }
  }
}
const wrongControl = (need: StudioRequirement, { capability_id }: Step): string | undefined =>
  need.capability_id && capability_id && need.capability_id !== capability_id ? `This requirement is about ${need.capability_id}` : undefined;
const wrongAction = (need: StudioRequirement, run: Exercise): string | undefined =>
  need.capability_id && !run.some(step => isOwn(step) && step.capability_id === need.capability_id) ? `This requirement is about ${need.capability_id}: call it` : undefined;
const wrongRead = (last: Step, actions: Actions): string | undefined =>
  !last.checks || !isOwn(last) || !does(actions, last.capability_id, "query") ? "End with a query of this draft that reads what it keeps, with checks" : undefined;

/** Exact values and ordered lists. No evaluation of model-supplied expressions or access through prototypes. */
function compare(output: unknown, path: readonly string[], expected: unknown, counts: { expected: number; actual: number }[]): boolean {
  let value = output;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return false;
    if (key === "length" && Array.isArray(value) && typeof expected === "number") counts.push({ expected, actual: value.length });
    value = (value as Record<string, unknown>)[key];
  }
  return value !== undefined && isDeepStrictEqual(value, expected);
}

/** What a run is carried out on. `current` throws once the call, the build or the sandbox is another one; `started` false leaves the sandbox out of it. */
export interface VerificationGround {
  readonly own: SandboxDraftRef;
  readonly sandbox: StudioSandboxPort;
  readonly browser: () => StudioQaBrowserPort;
  current(started?: boolean): void;
  progress(steps: readonly Observation[]): void;
  readonly signal?: AbortSignal | undefined;
}

export async function verify(need: StudioRequirement, run: Exercise, { own, sandbox, browser, current, progress, signal }: VerificationGround): Promise<Verified> {
  const steps: Observation[] = [], unfit = (problem: string): Verified => ({ steps, problem, unfit: true });
  const ask = async ({ capability_id, plugin_uuid, input = {}, checks = [] }: Step) => {
    const { ok, output, error } = await sandbox.invoke(own, { capability_id: capability_id!, ...(plugin_uuid ? { provider_id: plugin_uuid } : {}), input }, signal);
    const counts: { expected: number; actual: number }[] = [];
    return { ok, error, counts, mismatches: ok ? checks.flatMap(({ path, equals }, index) => compare(output, path, equals, counts) ? [] : [index + 1]) : [] };
  };
  current();
  const refusal = need.via === "refused";
  if (need.via === "saved" || need.via === "page_saved" || refusal && run.at(-2)?.kind === "reopen") {
    // What is there before is half of what a read afterwards proves: a write has to change it, and what is refused must not.
    const { ok, mismatches } = await ask(run.at(-1)!), already = ok && !mismatches.length;
    current();
    if (!refusal && already) return unfit("All that the last read expects holds before the write already, so it would pass with nothing written: write something that is not there yet, or expect what the write changes, such as one more");
    if (refusal && !already) return unfit(`What is refused leaves all as it is, so what the last read expects has to hold before it already, and ${ok ? `expectation ${mismatches.join(", ")} does not hold` : "it does not answer"}: expect what is there now`);
  }
  for (const [index, step] of run.entries()) {
    current();
    const { kind, capability_id, plugin_uuid, checks } = step, at = `Step ${index + 1}, ${capability_id ?? kind}`;
    let observation: Observation, problem: string | undefined;
    if (kind === "invoke") {
      const { ok, error, counts, mismatches } = await ask(step), called = { kind, capability_id, ...(plugin_uuid ? { plugin_uuid } : {}), completed: ok };
      const whose = error?.refused_by === "beside" ? ", a code that a plugin beside this draft refuses with as well, so that the draft may only have handed it on: it needs one of its own" : error?.refused_by ? "" : ", which is no refusal of the plugin's own";
      const said = error && `${error.code}${whose}${error.fields?.length ? ` (${error.fields.map(({ path, rule }) => `${path} ${rule}`).join(", ")})` : ""}: ${error.stack ?? error.text}`;
      if (step.refused) {
        const right = !ok && (error?.refused_by === "plugin" || error?.refused_by === "declaration") && error.code === step.refused;
        observation = { ...called, refused: step.refused, ...(error?.fields ? { fields: error.fields } : {}), ok: right };
        if (!right) problem = ok ? `${at} took what it was to refuse with ${step.refused}` : `${at} was to be refused with ${step.refused}, and was with ${said}`;
      } else {
        observation = { ...called, checks: checks?.length ?? 0, matched: ok ? (checks?.length ?? 0) - mismatches.length : 0, ok: ok && !mismatches.length,
          ...(counts.length ? { counts } : {}), ...(mismatches.length ? { mismatches } : {}) };
        if (!ok) problem = `${at} did not go through: ${said}`;
      }
    } else if (kind === "tables") {
      const placed = await own.tables?.place((capability_id, input) => {
        current();
        return sandbox.invoke(own, { capability_id, input }, signal);
      }, signal, true) ?? [];
      const taken = placed.filter(sheet => !sheet.left_out), out = placed.length - taken.length, rows = taken.reduce((sum, sheet) => sum + sheet.given, 0);
      const ok = rows > 0 && taken.every(sheet => !sheet.problem && sheet.kept !== undefined);
      observation = { kind, rows, ok, ...(ok ? { kept: taken.reduce((sum, sheet) => sum + sheet.kept!, 0) } : {}), ...(out ? { left_out: out } : {}) };
      if (!ok) problem = `${at}: ${placed.flatMap(({ sheet, problem, left_out }) => problem ?? left_out ? [`${sheet}: ${problem ?? left_out}`] : []).join("\n") || "there was not a row to put in"}`;
    } else if (kind === "reopen") {
      const failed = await sandbox.reopen(own, signal);
      observation = { kind, ok: !failed };
      if (failed) problem = `${at}: the plugin does not start again on what it kept: ${failed.stack ?? failed.text}`;
    } else {
      const preview = await sandbox.preview(own, signal);
      current();
      const call = { locale: own.locale, ...(signal ? { signal } : {}) };
      if (!preview.ok || !preview.preview_url || !preview.has_client) {
        observation = { kind, ok: false };
        problem = `${at}: there is no page: ${preview.problems.map(({ stack, text }) => stack ?? text).join("\n") || "src/client.ts is missing"}`;
      } else if (kind === "layout") {
        const layout = await browser().measure(own, preview.preview_url, step.shows!, call);
        if (!layout) return unfit(`Nothing a person can read on the page says just "${step.shows}": take all the words of one element or line from the last look`);
        const complete = layout.length === STUDIO_LAYOUT_WIDTHS.length * 2 && STUDIO_LAYOUT_WIDTHS.every(width =>
          ["light", "dark"].every(theme => layout.some(sample => sample.width === width && sample.theme === theme && !sample.issues.length)));
        observation = { kind, layout, ok: complete };
      } else {
        const { node, keys, text, by, to } = step, control: StudioQaStep = { action: kind, ...(node ? { node } : {}), ...(keys ? { keys } : {}), ...(text ? { text } : {}), ...(by ? { by } : {}), ...(to ? { to } : {}) };
        const words = (step.shows ?? step.hides)!, goes = step.hides !== undefined, action = need.capability_id ?? capability_id;
        let came = "unmet" as Awaited<ReturnType<StudioQaBrowserPort["check"]>>;
        const check = async () => (came = await browser().check(own, preview.preview_url!, control, { words, ...(goes ? { goes } : {}) }, call)) === "met";
        const { visible, completed } = action ? await sandbox.observePage(own, action, check) : { visible: await check(), completed: true };
        if (came === "already") return unfit(`"${words}" ${goes ? "was not on the page" : "was there"} before this step, which was therefore left undone: name words that ${goes ? "go" : "come"} with it`);
        observation = { kind, visible, ...(action ? { completed, capability_id: action } : {}), ok: visible && completed };
        if (!visible) problem = `${at}: it was done, and "${words}" ${goes ? "stayed on the page" : "did not come where a person can read it"}`;
        else if (!completed) problem = `${at}: it was done, and the page did not get ${action} done with it`;
      }
    }
    current(kind !== "reopen" || observation.ok);
    steps.push(observation);
    progress(steps);
    if (!observation.ok) return { steps, ...(problem ? { problem } : {}) };
  }
  return { steps };
}
