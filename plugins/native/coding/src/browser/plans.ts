import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { listArg, t as uiText, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readStoredJson, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { isValidFibonacciStoryPoints, submittedPlan, type CodingPlanContent, type CodingPlanStep } from "../active-steps.js";
import { el, showFailure } from "./dom.js";
import type { PagePorts } from "./dom.js";

/** A session's plan, as `GET /sessions/<id>/plan` answers it. */
export interface PlanDraft {
  readonly revision: number;
  readonly content: CodingPlanContent;
  readonly source: { readonly run_id: string; readonly task: string; readonly notes?: readonly string[] };
  readonly confirmed: ArtifactReference | null;
}

/** A round, as far as the plan reads it. */
export interface PlanRun {
  readonly ref: { readonly run_id: string };
  readonly phase: string;
  readonly frozen: { readonly role_id: string; readonly text_materials: readonly { readonly material_id: string; readonly title?: string; readonly source_version_uuid?: string; readonly subject?: { readonly kind: string; readonly id: string }; readonly read_revision?: string }[] };
  readonly submitted_result?: Record<string, unknown>;
  readonly has_plan_proposal?: true;
}

export interface PlanPorts extends Pick<PagePorts, "lifetime" | "q" | "api" | "current" | "status"> {
  /** Starts a round that carries out the plan's revision. */
  readonly execute: (revision: number, versionUuid: string) => Promise<unknown>;
  /** Leads to a round in the conversation. */
  readonly showRound: (runId: string) => Promise<void>;
}

export interface PlansClient {
  /** Opens the editor on the plan with the reason for reworking a step added. */
  prepareStepRework(reason: string): void;
  update(id: string, value: PlanDraft | null, runs: readonly PlanRun[], revision: number): void;
}

type PlanField<Kind extends "input" | "textarea"> = { node: HTMLLabelElement; input: HTMLElementTagNameMap[Kind] };
type StepFields = { title: HTMLInputElement; acceptance: HTMLTextAreaElement; after: HTMLInputElement; noWait: HTMLInputElement; points: HTMLInputElement; estimateReason: HTMLInputElement; parent?: number; basePoints?: number; baseSource?: "agent" | "human" };

/** The plan being edited: its inputs, and what it was opened from. */
interface Editor {
  readonly id: string;
  revision: number;
  base: string;
  comparison?: HTMLElement[];
  readonly title: HTMLInputElement;
  readonly blockers: HTMLTextAreaElement;
  readonly reason: HTMLTextAreaElement;
  steps: StepFields[];
}

interface Plans {
  readonly ports: PlanPorts;
  readonly region: HTMLElement;
  readonly dialog: HTMLDialogElement;
  plan: PlanDraft | null;
  runs: readonly PlanRun[];
  owner: string;
  revision: number;
  busy: boolean;
  editor: Editor | null;
  saving?: { editor: Editor; edited: boolean };
  renderKey: string;
}

// A window draft can contain incomplete values. Parse the fields only for the submitted plan.
type DraftStep = Pick<StepFields, "parent" | "basePoints" | "baseSource"> & {
  title: string; acceptance: string; after: string; noWait: boolean; points: string; estimateReason: string;
};
type DraftFields = Omit<CodingPlanContent, "steps"> & { steps: DraftStep[] };

const button = (state: Plans, text: string, action: () => unknown, disabled = false) => {
  const node = el("button", text, "mw-btn");
  node.type = "button";
  node.disabled = disabled;
  state.ports.lifetime.listen(node, "click", () => void action());
  return node;
};

function field<Kind extends "input" | "textarea">(label: string, value: string, tag: Kind): PlanField<Kind> {
  const node = el("label", "", "mw-field"), input = el(tag, "", "mw-input");
  node.append(el("span", label), input);
  input.value = value;
  if (input instanceof HTMLTextAreaElement) input.rows = 3;
  return { node, input };
}

const path = (state: Plans) => "/sessions/" + encodeURIComponent(state.owner) + "/plan";
const storedKey = (id: string) => "molis-coding-plan-editor:" + location.pathname + ":" + id;

/** A plan's title, steps with their acceptance, and what it waits on. */
export function describePlan(parent: HTMLElement, content: CodingPlanContent) {
  parent.append(el("h3", content.title));
  const list = el("ol");
  for (const [index, step] of content.steps.entries()) {
    const item = el("li");
    item.append(el("p", step.title), el("p", uiText.text("coding.board.acceptance", { acceptance: step.acceptance })));
    if (step.story_points !== undefined) {
      const src = step.estimate_source === "human" ? uiText.text("coding.board.points-by-user") : uiText.text("coding.board.points-by-agent");
      const line = [uiText.text("coding.board.points", { points: step.story_points }), src, step.estimate_reason || "", isValidFibonacciStoryPoints(step.story_points) ? "" : uiText.text("coding.board.points-off-scale"), step.story_points >= 13 ? uiText.text("coding.board.split-hint") : ""].filter(Boolean).join(" · ");
      item.append(el("p", line, "coding-plan-points-line"));
    }
    if (index && step.after) item.append(el("p", step.after.length ? uiText.text("coding.plan.after", { steps: listArg(step.after.map(String)) }) : uiText.text("coding.plan.after-none-long"), "coding-plan-after"));
    list.append(item);
  }
  parent.append(list);
  if (content.blockers) parent.append(el("p", uiText.text("coding.plan.blockers", { blockers: content.blockers })));
  if (content.change_reason) parent.append(el("p", uiText.text("coding.plan.change-reason", { reason: content.change_reason })));
}

// A step's waits are earlier step numbers typed in its field: empty keeps the default (the step before). Waiting for none is
// its own checkbox, never a word typed into the field (decision 90).
const afterOf = (text: string): number[] | undefined => {
  const value = text.trim();
  return value ? value.split(/[\s,，、]+/).filter(Boolean).map(Number) : undefined;
};
const stepAfter = (step: StepFields): number[] | undefined => step.noWait.checked ? [] : afterOf(step.after.value);
// The field is read back by `afterOf`: a data separator, not a formatted list.
const afterText = (after: readonly number[] | undefined) => after?.length ? after.join(", ") : "";

function planStep(step: CodingPlanStep): DraftStep {
  return {
    title: step.title, acceptance: step.acceptance, after: afterText(step.after), noWait: step.after?.length === 0,
    points: step.story_points === undefined ? "" : String(step.story_points), estimateReason: step.estimate_reason ?? "",
    parent: step.parent, basePoints: step.story_points, baseSource: step.estimate_source,
  };
}

function draftFields(editor: Editor): DraftFields {
  const steps = editor.steps.map(step => ({
    title: step.title.value, acceptance: step.acceptance.value, after: step.after.value, noWait: step.noWait.checked,
    points: step.points.value, estimateReason: step.estimateReason.value,
    parent: step.parent, basePoints: step.basePoints, baseSource: step.baseSource,
  }));
  return { title: editor.title.value, steps, blockers: editor.blockers.value, change_reason: editor.reason.value };
}

const shape = (fields: DraftFields) => JSON.stringify([fields.title, fields.blockers, fields.change_reason,
  fields.steps.map(s => [s.title, s.acceptance, s.after, s.noWait, s.points, s.estimateReason, s.parent]),
]);

function validateEditor(editor: Editor): string | null {
  for (const [index, step] of editor.steps.entries()) {
    const after = stepAfter(step);
    if (after !== undefined && (after.some(n => !Number.isSafeInteger(n) || n < 1 || n > index) || new Set(after).size !== after.length)) {
      return uiText.text("coding.server.plan-after", { step: index + 1 });
    }
    const rawPoints = step.points.value.trim();
    // A value the planner gave off the scale is kept as it is; only a number the person types is asked to be Fibonacci.
    if (rawPoints && Number(rawPoints) !== step.basePoints && !isValidFibonacciStoryPoints(Number(rawPoints))) {
      return uiText.text("coding.server.plan-story-points");
    }
  }
  return null;
}

function values(editor: Editor): CodingPlanContent {
  const steps: CodingPlanStep[] = editor.steps.map((step, index) => {
    const after = stepAfter(step);
    const rawPoints = step.points.value.trim();
    const rawNumber = rawPoints ? Number(rawPoints) : undefined;
    // Never serialize invalid input (NaN -> null) as clearing saved story points; save() rejects it explicitly.
    const parsedPoints = !rawPoints ? undefined : rawNumber !== undefined && isValidFibonacciStoryPoints(rawNumber) ? rawNumber : step.basePoints;
    const reason = step.estimateReason.value.trim();
    const estimateSource = parsedPoints === undefined ? undefined : parsedPoints !== step.basePoints ? "human" as const : (step.baseSource ?? "human" as const);
    const parent = step.parent !== undefined && step.parent >= 1 && step.parent < index + 1 ? step.parent : undefined;
    return {
      title: step.title.value,
      acceptance: step.acceptance.value,
      ...(after === undefined ? {} : { after }),
      ...(parent === undefined ? {} : { parent }),
      ...(parsedPoints === undefined ? {} : { story_points: parsedPoints, estimate_source: estimateSource }),
      ...(parsedPoints !== undefined && reason ? { estimate_reason: reason } : {}),
    };
  });
  return { title: editor.title.value, steps, blockers: editor.blockers.value, change_reason: editor.reason.value };
}

// Only real edits are kept for later: an editor opened and left as it was must not outlive the revision it showed,
// or a newer revision would open under a stale copy presented as the person's own unsaved changes.
function remember(state: Plans, changed = false) {
  const { editor, saving } = state;
  if (!editor) return;
  if (changed && saving?.editor === editor) saving.edited = true;
  // Returning to the starting text is still a change if the submitted draft might replace that version.
  storeDraft(editor, saving?.editor === editor && saving.edited);
}

function storeDraft(editor: Editor, keep = false) {
  const fields = draftFields(editor), snapshot = shape(fields);
  if (!keep && snapshot === editor.base) writeStoredText(storedKey(editor.id), null, "session");
  else writeStoredJson(storedKey(editor.id), { revision: editor.revision, fields }, "session");
  return snapshot;
}

// Reordering or removing steps renumbers them; every typed wait and parent follows its step, and a removed or later parent is dropped.
function renumber(editor: Editor, map: (n: number) => number | null) {
  for (const [index, step] of editor.steps.entries()) {
    if (step.parent !== undefined) {
      const nextParent = map(step.parent);
      step.parent = nextParent !== null && nextParent < index + 1 ? nextParent : undefined;
    }
    const after = stepAfter(step);
    if (!after?.length) continue;
    step.after.value = afterText(after.map(map).filter((n): n is number => n !== null));
  }
}

/** What an editor left in the window for this session, when it holds a plan. */
function savedEditor(id: string) {
  const saved = readStoredJson<{ revision: number; fields: DraftFields } | null>(storedKey(id), null, "session");
  return typeof saved?.revision === "number" && Array.isArray(saved.fields?.steps) ? saved : null;
}

/** One step of the editor: its title, acceptance and waits, and the buttons that move or remove it. */
function addStep(state: Plans, editor: Editor, steps: HTMLElement, value: DraftStep) {
  const row = el("section", "", "coding-material"), title = field(uiText.text("coding.plan.step"), value.title, "input"), acceptance = field(uiText.text("coding.board.insert-acceptance"), value.acceptance, "textarea");
  const after = field(uiText.text("coding.plan.after-field"), value.after, "input");
  after.input.inputMode = "numeric";
  after.node.dataset.codingPlanAfter = "";
  const noWaitRow = el("label", "", "mw-check-row"), noWait = el("input");
  noWait.type = "checkbox";
  noWait.className = "mw-check";
  noWait.checked = value.noWait;
  noWaitRow.dataset.codingPlanNoWait = "";
  noWaitRow.append(noWait, el("span", uiText.text("coding.plan.no-wait")));
  const syncWait = () => { after.input.disabled = noWait.checked; };
  noWait.addEventListener("change", () => { syncWait(); remember(state, true); });
  syncWait();
  const points = field(uiText.text("coding.plan.points-field"), value.points, "input");
  points.input.inputMode = "numeric";
  points.input.placeholder = "1, 2, 3, 5, 8, 13, 21";
  points.node.dataset.codingPlanPoints = "";
  const estimateReason = field(uiText.text("coding.plan.points-reason-field"), value.estimateReason, "input");
  estimateReason.node.dataset.codingPlanPointsReason = "";
  const entry: StepFields = { title: title.input, acceptance: acceptance.input, after: after.input, noWait, points: points.input, estimateReason: estimateReason.input, ...(value.parent !== undefined ? { parent: value.parent } : {}), basePoints: value.basePoints, baseSource: value.baseSource };
  editor.steps.push(entry);
  row.append(title.node, acceptance.node, after.node, noWaitRow, points.node, estimateReason.node);
  row.append(button(state, uiText.text("coding.plan.move-up"), () => {
    const index = editor.steps.indexOf(entry), above = editor.steps[index - 1];
    if (index > 0 && above) {
      editor.steps[index - 1] = entry;
      editor.steps[index] = above;
      steps.insertBefore(row, row.previousElementSibling);
      renumber(editor, n => n === index ? index + 1 : n === index + 1 ? index : n);
      remember(state, true);
    }
  }));
  row.append(button(state, uiText.text("coding.plan.remove-step"), () => {
    const gone = editor.steps.indexOf(entry) + 1;
    editor.steps = editor.steps.filter(one => one !== entry);
    row.remove();
    renumber(editor, n => n === gone ? null : n > gone ? n - 1 : n);
    remember(state, true);
  }));
  steps.append(row);
}

/** Refresh the comparison without replacing the inputs or moving focus. */
function compareWithSaved(state: Plans, editor: Editor, plan: PlanDraft) {
  editor.comparison?.forEach(node => node.remove());
  if (editor.revision !== plan.revision) {
    const comparison = el("details");
    comparison.append(el("summary", uiText.text("coding.plan.saved-version", { revision: plan.revision })));
    describePlan(comparison, plan.content);
    const discard = button(state, uiText.text("coding.plan.discard", { revision: plan.revision }), () => {
      if (state.saving?.editor === editor) state.saving = undefined;
      writeStoredText(storedKey(editor.id), null, "session");
      edit(state);
    });
    editor.comparison = [comparison, discard];
    state.ports.q("[data-coding-plan-fields]").prepend(comparison, discard);
  }
}

/** Opens the editor on the session's plan, preserving local input beside the latest saved version. */
function edit(state: Plans) {
  const { ports, plan, dialog } = state, { q } = ports;
  if (!plan) return;
  const content = plan.content, saved = savedEditor(state.owner);
  const heading = dialog.querySelector("h2");
  if (heading) heading.textContent = uiText.text("coding.plan.title");
  dialog.setAttribute("aria-label", uiText.text("coding.plan.title"));
  q("[data-coding-plan-save]").hidden = false;
  q("[data-coding-plan-help]").textContent = uiText.text("coding.plan.edit-help");
  const base = { ...content, steps: content.steps.map(planStep) };
  const draft = saved?.fields ?? base;
  const title = field(uiText.text("coding.plan.title-field"), draft.title, "input"), blockers = field(uiText.text("coding.plan.blockers-field"), draft.blockers, "textarea"), reason = field(uiText.text("coding.plan.reason-field"), draft.change_reason, "textarea");
  const editor: Editor = { id: state.owner, revision: saved?.revision ?? plan.revision, base: shape(base), title: title.input, blockers: blockers.input, reason: reason.input, steps: [] };
  state.editor = editor;
  // A reopened copy of this draft owns its later edits, but never the previous dialog's status or close action.
  if (state.saving?.editor.id === editor.id) {
    if (saved) state.saving.editor = editor;
    else state.saving = undefined;
  }
  const body = q("[data-coding-plan-fields]");
  body.replaceChildren();
  compareWithSaved(state, editor, plan);
  body.append(title.node);
  const steps = el("div");
  body.append(steps);
  for (const step of draft.steps) addStep(state, editor, steps, step);
  body.append(button(state, uiText.text("coding.plan.add-step"), () => {
    addStep(state, editor, steps, planStep({ title: "", acceptance: "" }));
    remember(state, true);
  }));
  body.append(blockers.node, reason.node);
  q("[data-coding-plan-error]").textContent = saved && saved.revision !== plan.revision ? uiText.text("coding.plan.newer") : "";
  if (!dialog.open) dialog.showModal();
}

/** Shows a revision as it was fixed, read-only. */
async function fixed(state: Plans, versionUuid: string) {
  const { ports, dialog } = state, { q, api, current } = ports;
  const id = state.owner, data = await api<{ plan: PlanDraft }>(path(state) + "?version_uuid=" + encodeURIComponent(versionUuid));
  if (id !== current()) return;
  state.editor = null;
  const heading = dialog.querySelector("h2");
  if (heading) heading.textContent = uiText.text("coding.plan.fixed-title", { revision: data.plan.revision });
  q("[data-coding-plan-save]").hidden = true;
  dialog.setAttribute("aria-label", uiText.text("coding.plan.fixed"));
  q("[data-coding-plan-help]").textContent = uiText.text("coding.plan.fixed-help");
  const body = q("[data-coding-plan-fields]");
  body.replaceChildren();
  describePlan(body, data.plan.content);
  q("[data-coding-plan-error]").textContent = uiText.text("coding.plan.fixed-note");
  dialog.showModal();
}

/** Runs one request of the panel with the buttons off, then draws it again. */
async function action(state: Plans, job: (id: string) => Promise<unknown>) {
  const { lifetime, current, status } = state.ports;
  if (state.busy) return;
  const id = state.owner;
  state.busy = true;
  state.renderKey = "";
  render(state);
  try {
    await job(id);
  } catch (error) {
    if (!lifetime.alive) return;
    if (id === current()) status({ error });
  } finally {
    state.busy = false;
    state.renderKey = "";
    if (id === current()) render(state);
  }
}

/** The confirm or execute button of the plan, or what carrying it out has come to. */
function drawProgress(state: Plans, plan: PlanDraft, active: boolean) {
  const { ports, region, runs } = state, { api, current, status, execute, showRound } = ports;
  const confirmed = plan.confirmed;
  const execution = confirmed ? runs.find(run => run.frozen.text_materials.some(item => item.source_version_uuid === confirmed.version_uuid)) : null;
  if (execution) {
    const names: Readonly<Record<string, string>> = { completed: uiText.text("coding.plan.run.completed"), failed: uiText.text("coding.plan.run.failed"), stopped: uiText.text("coding.plan.run.stopped"), cancelled: runStateText("cancelled"), "awaiting-review": runStateText("awaiting-review"), "awaiting-input": runStateText("awaiting-input"), "reconcile-required": uiText.text("coding.plan.run.reconcile") };
    region.append(el("p", names[execution.phase] || uiText.text("coding.plan.run.running")));
    region.append(button(state, uiText.text("coding.plan.view-run"), () => showRound(execution.ref.run_id)));
  } else if (confirmed) {
    region.append(button(state, uiText.text("coding.plan.execute"), () => action(state, () => execute(plan.revision, confirmed.version_uuid)), state.busy || active));
  } else {
    region.append(button(state, uiText.text("coding.plan.confirm"), () => action(state, async id => {
      const data = await api<{ plan: PlanDraft }>(path(state) + "/confirm", "POST", { expected_revision: plan.revision });
      if (id === current()) {
        state.plan = data.plan;
        status(uiText.text("coding.plan.confirmed", { revision: data.plan.revision }));
      }
    }), state.busy || Boolean(plan.content.blockers)));
    if (plan.content.blockers) region.append(el("p", uiText.text("coding.plan.blocked-note")));
  }
}

/** The plan, its source and how far it has got. */
function drawPlan(state: Plans, plan: PlanDraft, active: boolean) {
  const { region } = state;
  region.append(el("p", uiText.text("coding.board.revision", { revision: plan.revision }) + " · " + (plan.confirmed ? uiText.text("coding.board.plan.confirmed") : uiText.text("coding.board.plan.unconfirmed"))));
  describePlan(region, plan.content);
  const origin = el("details");
  origin.append(el("summary", uiText.text("coding.plan.source")));
  const paragraph = (text: string) => {
    const words = el("p", text);
    words.style.whiteSpace = "pre-wrap";
    origin.append(words);
  };
  paragraph(plan.source.task);
  if (plan.source.notes?.length) {
    origin.append(el("strong", uiText.text("coding.plan.notes")));
    plan.source.notes.forEach(paragraph);
  }
  region.append(origin, button(state, uiText.text("coding.plan.view-adjust"), () => edit(state), state.busy));
  drawProgress(state, plan, active);
  region.append(el("p", uiText.text("coding.plan.confirm-note")));
}

/** A button to each revision a round was started from, and a note when it is not the latest. */
function drawRevisions(state: Plans) {
  const { region, plan, runs, owner } = state;
  for (const [index, run] of runs.entries()) {
    for (const material of run.frozen.text_materials) {
      const uuid = material.source_version_uuid;
      if (material.subject?.kind !== "coding_plan" || material.subject.id !== owner || !uuid) continue;
      const revision = Number(material.read_revision);
      if (!Number.isSafeInteger(revision) || revision < 1) continue;
      region.append(button(state, uiText.text("coding.plan.turn-plan", { number: index + 1, revision }), () => action(state, () => fixed(state, uuid)), state.busy));
      if (plan && revision !== plan.revision) region.append(el("p", uiText.text("coding.plan.turn-uses", { number: index + 1, revision })));
    }
  }
}

/** Draws the panel, unless nothing it shows changed. */
function render(state: Plans) {
  const { ports, region, runs } = state, { api, current } = ports, plan = state.plan;
  const active = runs.some(run => !isTerminalOrReconcilingAgentPhase(run.phase));
  const planners = runs.filter(run => run.has_plan_proposal || submittedPlan(run));
  const key = JSON.stringify([state.owner, plan, planners.map(run => run.ref.run_id), runs.map(run => [run.ref.run_id, run.phase]), state.busy]);
  if (key === state.renderKey) return;
  state.renderKey = key;
  region.replaceChildren();
  region.hidden = !plan && !planners.length;
  region.append(el("h3", uiText.text("coding.board.plan")));
  if (plan) drawPlan(state, plan, active);
  drawRevisions(state);
  for (const run of planners.filter(one => one.ref.run_id !== plan?.source.run_id)) {
    region.append(button(state, uiText.text("coding.plan.turn-proposal", { number: runs.indexOf(run) + 1 }), () => action(state, async id => {
      const data = await api<{ plan: PlanDraft }>(path(state), "POST", { run_id: run.ref.run_id });
      if (id === current()) {
        state.plan = data.plan;
        edit(state);
      }
    }), state.busy));
  }
}

/** Saves the plan the editor holds as the session's next revision. */
async function save(state: Plans, event: Event) {
  const { ports, dialog } = state, { q, api, current, status, lifetime } = ports;
  event.preventDefault();
  const draft = state.editor;
  if (!draft || state.busy || !dialog.open || draft.id !== current()) return;
  const invalid = validateEditor(draft);
  if (invalid) {
    q("[data-coding-plan-error]").textContent = invalid;
    return;
  }
  const submitted = storeDraft(draft);
  const pending = { editor: draft, edited: false };
  const visible = () => lifetime.alive && draft.id === current() && state.editor === draft && dialog.open;
  state.saving = pending;
  state.busy = true;
  const submit = q<HTMLButtonElement>("[data-coding-plan-save]");
  submit.disabled = true;
  try {
    const data = await api<{ plan: PlanDraft }>("/sessions/" + encodeURIComponent(draft.id) + "/plan", "POST", { content: values(draft) });
    if (!lifetime.alive) return;
    if (draft.id === state.owner && draft.id === current() && (!state.plan || data.plan.revision > state.plan.revision)) {
      state.plan = data.plan;
    }
    if (state.saving !== pending) return;
    const { editor, edited } = pending;
    editor.revision = data.plan.revision;
    editor.base = submitted;
    if (edited) storeDraft(editor);
    else writeStoredText(storedKey(draft.id), null, "session");
    if (!visible()) return;
    if (edited) {
      const latest = state.plan ?? data.plan;
      compareWithSaved(state, editor, latest);
      q("[data-coding-plan-error]").textContent = latest.revision > editor.revision
        ? uiText.text("coding.plan.newer")
        : uiText.text("coding.plan.more-edits");
    } else {
      dialog.close();
      state.editor = null;
      status(uiText.text("coding.plan.saved"));
    }
  } catch (error) {
    if (visible()) showFailure(q("[data-coding-plan-error]"), error);
  } finally {
    state.saving = undefined;
    state.busy = false;
    submit.disabled = false;
    state.renderKey = "";
    render(state);
  }
}

/** Render once per proposal, independently of the number or contents of assistant messages. */
export function planProposalCard(run: PlanRun, previous: HTMLElement | null): HTMLElement | null {
  const content = submittedPlan(run);
  if (!content) {
    previous?.remove();
    return null;
  }
  const key = JSON.stringify(content);
  if (previous?.dataset.proposal === key) return previous;
  const card = previous ?? el("article", "", "coding-turn coding-plan-proposal");
  card.dataset.proposal = key;
  card.replaceChildren(el("p", uiText.text("coding.plan.proposal")));
  describePlan(card, content);
  return card;
}

/** The plan panel, the plan editor and the planner's proposals in the conversation. Plan drafts are UI inputs; execution state is always projected from Run records. */
export function plansClient(ports: PlanPorts): PlansClient {
  const { lifetime, q } = ports;
  const state: Plans = { ports, region: q("[data-coding-plan]"), dialog: q<HTMLDialogElement>("[data-coding-plan-dialog]"), plan: null, runs: [], owner: "", revision: 0, busy: false, editor: null, renderKey: "" };
  lifetime.listen(q("[data-coding-plan-form]"), "input", () => remember(state, true));
  lifetime.listen(q("[data-coding-plan-close]"), "click", () => {
    remember(state);
    state.dialog.close();
  });
  lifetime.listen(state.dialog, "cancel", () => remember(state));
  lifetime.listen(q("[data-coding-plan-form]"), "submit", event => save(state, event));
  return {
    prepareStepRework(reason) {
      if (!state.plan) throw new Error(uiText.text("coding.plan.unreadable"));
      edit(state);
      const editor = state.editor;
      if (editor) editor.reason.value = [editor.reason.value, reason].filter(Boolean).join("\n");
      remember(state, true);
      q("[data-coding-plan-error]").textContent = uiText.text("coding.plan.rework");
    },
    update(id, value, nextRuns, revision) {
      if (state.owner !== id) {
        remember(state);
        state.dialog.close();
        state.editor = null;
        state.renderKey = "";
        state.plan = null;
        state.revision = 0;
      }
      state.owner = id;
      const held = state.plan;
      if (value && (!held || value.revision > held.revision || (value.revision === held.revision && (!held.confirmed || value.confirmed)))) state.plan = value;
      else if (!value && revision >= state.revision) state.plan = null;
      state.revision = Math.max(state.revision, revision);
      state.runs = nextRuns;
      render(state);
    },
  };
}
