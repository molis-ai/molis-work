import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type {
  ContentAdoptionCurrent, ContentAdoptionInput, ContentAdoptionQuery, ContentAdoptionReadInput, ContentAdoptionReadOutput, ContentAdoptionReadResult,
  ContentAdoptionResult, ContentAdoptionRevertInput, ContentAdoptionRevertResult, ContentOfferOutput,
} from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { recurrenceTimingText, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workflowsErrors } from "./errors.js";
import type { Workflow } from "./run.js";
import { asText, flatSteps, isStepValue, namesOnly, numberOf, parseStart, parseSteps, withFreshIds, type AbilityStep, type AiStep, type ValueSource, type WorkflowStep } from "./steps.js";
import type { WorkflowsStore, WorkflowsStores } from "./store.js";

/**
 * A workflow as another space takes it (118-4): its steps, its judgments and the words written in it. What the person picked for this space (an
 * object, an account, what it watches) stays, and so does starting by itself. A role goes by its name: the other space has its own.
 */
export const CARRIED_TYPE = "workflows.workflow.v1";
/** `time` is when it is written down to start; it never does by itself until the person turns that on there. */
export interface CarriedWorkflow { readonly title: string; readonly steps: readonly WorkflowStep[]; readonly time?: RecurrenceTiming }
/** A step can hold steps, which this kind of schema cannot say: `parseCarried` reads them by the rules of a saved workflow. */
const parsedInside: JsonSchema = { type: "object", properties: {}, required: [] };
export const CARRIED_SCHEMA: JsonSchema = { type: "object", properties: { title: { type: "string" }, steps: { type: "array", items: parsedInside }, time: parsedInside }, required: ["title", "steps"], additionalProperties: false };

/** The blanks of a step that name an object, as its action declares them now. */
export type NamedBlanks = (step: AbilityStep) => readonly string[];

/** Ids that say only the order, so two copies of one workflow read the same. */
const inOrder = (steps: readonly WorkflowStep[]): WorkflowStep[] => { let at = 0; return withFreshIds(steps, () => `step-${String(++at).padStart(4, "0")}`); };

const everyStep = (steps: readonly WorkflowStep[], change: (step: WorkflowStep) => WorkflowStep): WorkflowStep[] => steps.map(step => {
  const next = change(step);
  if (next.type === "each") return { ...next, steps: everyStep(next.steps, change) };
  return next.type === "judge" && next.paths ? { ...next, paths: next.paths.map(path => ({ ...path, steps: everyStep(path.steps, change) })) } : next;
});

/** Blanks that hold several things, by the handbook's names for them: `material_ids`, `material_refs`. */
const NAMES_SEVERAL = /(?:^|_)(?:ids|refs?)$/u;
/** What was picked by name (`label`), names one thing or several by their ids, or fills the blank its action keeps for an object. */
const picked = (step: AbilityStep, name: string, source: ValueSource, named: readonly string[]): boolean =>
  // By how a blank is called only ever leaves more behind: an owner that declares nothing still names its blanks for an account or an id this way.
  !isStepValue(source) && "value" in source && (source.label !== undefined || name === "account" || namesOnly(name) || NAMES_SEVERAL.test(name) || named.includes(name) || step.subject !== undefined && source.value === step.subject.id);

export function carriedOf({ title, steps, start }: Pick<Workflow, "title" | "steps" | "start">, named: NamedBlanks): CarriedWorkflow {
  const kept = everyStep(steps, step => {
    if (step.type === "ability") {
      const { subject: _subject, ...rest } = step, blanks = named(step);
      return { ...rest, input: Object.fromEntries(Object.entries(step.input).filter(([name, source]) => !picked(step, name, source, blanks))) };
    }
    // A plugin's own role is the same one everywhere; a role of this space, or the person's own, is looked up by name.
    return step.type === "ai" && step.role?.ref && step.role.ref.kind !== "assistant" && step.role.ref.kind !== "plugin" ? { ...step, role: { title: step.role.title } } : step;
  });
  return { title, steps: inOrder(kept), ...(start?.time ? { time: start.time } : {}) };
}

/** A workflow from outside, read by the same rules as one that is saved. One that brings along what stays behind is refused. */
function parseCarried(body: CarriedWorkflow, steps: WorkflowStep[], named: NamedBlanks): CarriedWorkflow {
  const time = body.time && parseStart({ time: body.time }).time, read = { title: body.title.trim(), steps, ...(time ? { time } : {}) };
  const clean = carriedOf({ title: read.title, steps: read.steps, ...(time ? { start: { time } } : {}) }, named);
  if (!same(clean, body)) throw workflowsErrors.invalid("Not a workflow another space could take", { key: "common.error.invalid" });
  return clean;
}

const same = (left: unknown, right: unknown): boolean => canonicalJsonText(JSON.parse(JSON.stringify(left))) === canonicalJsonText(JSON.parse(JSON.stringify(right)));

/** The roles of the space it comes to, by name, where exactly one is called that. Otherwise the step keeps the name alone and says so until the person picks one: which of two is meant is theirs to say. */
function withRoles(steps: readonly WorkflowStep[], catalog: CharacterRoleCatalog | null): WorkflowStep[] {
  const here = !catalog ? [] : [
    ...catalog.members.flatMap(({ role, title }) => role.state === "active" ? [{ title, ref: { kind: "project" as const, member_id: role.current.member_id } }] : []),
    // Outside a project there are no members, only the person's own roles.
    ...catalog.in_project ? [] : catalog.originals.flatMap(({ ref, title, state }) => state === "active" ? [{ title, ref: { kind: "personal" as const, character_id: ref.character_id } }] : []),
  ];
  return everyStep(steps, step => {
    if (step.type !== "ai" || !step.role || step.role.ref) return step;
    const { title } = step.role, [found, another] = here.filter(one => one.title.trim() === title.trim());
    return found && !another ? { ...step, role: { title, ref: found.ref } } : step;
  });
}

/** What the person wrote into a step, whole. */
function writtenIn(step: WorkflowStep): string[] {
  const said = (value: unknown) => { const text = asText(value).trim(); return text ? [text] : []; };
  if (step.type === "ability") return Object.values(step.input).flatMap(source => isStepValue(source) ? [] : "text" in source ? said(source.text.map(part => typeof part === "string" ? part : "…").join("")) : said(source.value));
  if (step.type === "ai") return [...said(step.role?.title), ...said(step.instructions), ...(step as AiStep).parts?.map(part => part.title) ?? []];
  return step.type === "judge" ? [...said(step.rule?.title), ...said(step.test?.than), ...step.pass ?? []] : [];
}

export interface CarriedPorts extends WorkflowsStores { readonly titleOf: (step: WorkflowStep) => string }

export function createCarried({ titleOf, read, write }: CarriedPorts) {
  const ADOPT = "carried.adopt", REVERT = "carried.revert";
  const subject = (id: string) => ({ kind: "workflow", id });
  const listed = (store: WorkflowsStore, id: string): Workflow | undefined => store.list().find(one => one.workflow_id === id);
  const present = (workflow: Workflow, named: NamedBlanks): ContentAdoptionCurrent<CarriedWorkflow> => ({ state: "present", value: carriedOf(workflow, named), revision: workflow.revision, origin: null });

  return {
    offer: (named: NamedBlanks): ContentOfferOutput<CarriedWorkflow> => ({ items: read(store => store.list()).map(workflow => {
      const body = carriedOf(workflow, named), before = flatSteps(workflow.steps);
      const line = (step: WorkflowStep, at: number) => {
        const was = before[at]!, words = writtenIn(step).join(" · "), said = { number: numberOf(body.steps, step.step_id)!, step: titleOf(step), words };
        const text = uiText.text(words ? "workflows.carried.step-says" : "workflows.carried.step", said);
        // That something was picked is said, never what: these lines are kept with the setup.
        const left = step.type === "ability" && was.type === "ability" && (was.subject !== undefined || Object.keys(was.input).length > Object.keys(step.input).length);
        return left ? uiText.text("workflows.carried.step-left", { step: text }) : text;
      };
      return { name: workflow.title || uiText.text("workflows.flow.untitled"), body, lines: [
        ...(workflow.start?.watch ? [uiText.text("workflows.carried.watch")] : []),
        ...(body.time ? [uiText.text("workflows.carried.time", { time: recurrenceTimingText(body.time) })] : []),
        ...flatSteps(body.steps).map(line),
      ] };
    }) }),

    async adopt({ request_id, ...input }: ContentAdoptionInput<CarriedWorkflow>, named: NamedBlanks, roles: () => Promise<CharacterRoleCatalog | null>): Promise<ContentAdoptionResult> {
      const { selection, body } = input, steps = parseSteps(body.steps);
      const catalog = selection.kind === "create" && flatSteps(steps).some(step => step.type === "ai" && step.role && !step.role.ref) ? await roles() : null;
      return write(store => store.requests.once<ContentAdoptionResult>({ operation: ADOPT, key: request_id, input }, () => {
        const wanted = parseCarried(body, steps, named);
        if (selection.kind !== "create") {
          const found = listed(store, selection.subject.id);
          if (!found || selection.kind !== "reuse" || selection.subject.kind !== "workflow" || found.revision !== selection.expected_revision || !same(carriedOf(found, named), wanted)) {
            throw workflowsErrors.conflict("Workflow changed since it was read", { key: "workflows.error.reuse-changed" });
          }
          // Reuse keeps the content but invalidates the creator's old right to remove it.
          const reused = store.update(found.workflow_id, {});
          return { outcome: "reused", subject: subject(reused.workflow_id), revision: reused.revision };
        }
        const made = store.create({ title: wanted.title, steps: withFreshIds(withRoles(wanted.steps, catalog)), ...(wanted.time ? { start: { time: wanted.time } } : {}) });
        return { outcome: "created", subject: subject(made.workflow_id), revision: made.revision };
      }).value);
    },

    read: ({ queries }: ContentAdoptionReadInput<CarriedWorkflow>, named: NamedBlanks): ContentAdoptionReadOutput<CarriedWorkflow> => read(store => {
      const all = store.list(), one = (id: string) => { const found = all.find(workflow => workflow.workflow_id === id); return found ? present(found, named) : { state: "missing" as const }; };
      return { results: queries.map((query: ContentAdoptionQuery<CarriedWorkflow>): ContentAdoptionReadResult<CarriedWorkflow> => {
        if (query.by === "subject") return { kind: "subject", current: one(query.subject.id) };
        if (query.by === "proposal") return { kind: "proposal", candidates: all.filter(workflow => same(carriedOf(workflow, named), query.body)).map(workflow => ({ subject: subject(workflow.workflow_id), current: present(workflow, named) })) };
        if (query.operation === "adopt") {
          const receipt = store.requests.done<ContentAdoptionResult>(ADOPT, query.request_id)?.value;
          if (receipt) return { kind: "receipt", operation: "adopt", request_id: query.request_id, receipt, current: one(receipt.subject.id) };
        } else {
          const receipt = store.requests.done<ContentAdoptionRevertResult>(REVERT, query.request_id)?.value;
          if (receipt) return { kind: "receipt", operation: "revert", request_id: query.request_id, receipt, current: one(receipt.subject.id) };
        }
        return { kind: "missing", operation: query.operation, request_id: query.request_id };
      }) };
    }),

    /** Takes back one that is still as it came. Changed since, or turned on to start by itself, it is the person's. */
    revert: ({ request_id, ...input }: ContentAdoptionRevertInput): Promise<ContentAdoptionRevertResult> => write(store =>
      store.requests.once<ContentAdoptionRevertResult>({ operation: REVERT, key: request_id, input }, () => {
        const { adopt_request_id, subject: { id, kind }, expected_revision } = input;
        const receipt = store.requests.done<ContentAdoptionResult>(ADOPT, adopt_request_id)?.value;
        if (!receipt || receipt.outcome !== "created" || receipt.subject.id !== id || kind !== "workflow" || receipt.revision !== expected_revision) {
          throw workflowsErrors.conflict("No matching workflow creation receipt", { key: "workflows.error.no-receipt" });
        }
        const found = listed(store, id);
        if (!found) return { outcome: "detached", subject: subject(id), revision: expected_revision };
        if (found.revision !== expected_revision || store.auto(id)?.on) throw workflowsErrors.conflict("Workflow changed since it was adopted", { key: "workflows.error.changed-since" });
        store.delete(id);
        return { outcome: "restored", subject: subject(id), revision: found.revision };
      }).value),
  };
}
