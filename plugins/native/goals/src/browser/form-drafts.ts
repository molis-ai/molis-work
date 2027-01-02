import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { DraftStore, isDraftChanged } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { eventFormKey, planReason, responseFailure } from "./dom.js";
import { type Cited, citedIn, editedTicks, syncConcernForm, type Tick, typeFieldRow } from "./event-forms.js";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** What the person entered in a form and has not sent. */
interface KeptForm {
  readonly at: string;
  /** Every named control but the deliverables list, the versions the form was written against among them. */
  readonly controls: Readonly<Record<string, string | boolean>>;
  /** How many fields a record template's form lists. */
  readonly rows: number;
  readonly cited: readonly Cited[];
  readonly ticks: readonly Tick[];
  /** The version a decision was read at. */
  readonly review?: string;
  /** The key the form was sent under without an answer: sent again, it is the same write. */
  readonly sending?: string;
  /** Edited text fields and drawn baselines, kept in team spaces so revocation recovers only typed deltas. */
  readonly fields?: Readonly<Record<string, string>>;
  readonly original?: Readonly<Record<string, string>>;
}

export interface FormDraftsHost {
  readonly root: HTMLElement;
  readonly drafts: UiPageDrafts;
  readonly signal: AbortSignal;
  /** A draft could not be read or kept. */
  readonly failed: (error: unknown, retry: () => void) => void;
}

const EVENT_FORM = "[data-event-form]", PLAN_FORM = "[data-goal-tree-decision-form]", CREATE_FORM = "[data-create-form]", TRASH_FORM = "[data-goal-trash-form]";
const FORMS = [EVENT_FORM, PLAN_FORM, CREATE_FORM, TRASH_FORM].join(", ");
/** Where a press changes the form without a control saying so: a template's fields, and the objects a concern cites. */
const PRESSED_IN = "[data-add-type-field], [data-remove-type-field], [data-reference-results], [data-reference-selected]";
const rowsOf = (form: HTMLFormElement) => form.querySelectorAll(".type-field-row").length;
const isToggle = (control: Control): control is HTMLInputElement => control.type === "checkbox" || control.type === "radio";
const TEXT_TYPES = new Set(["", "text", "email", "url", "tel", "number"]);
const isTextControl = (control: Control): control is HTMLInputElement | HTMLTextAreaElement =>
  control.tagName === "TEXTAREA" || control.tagName === "INPUT" && TEXT_TYPES.has(control.type);

function teamRecoveryFields(controls: Map<string, Control>): Pick<KeptForm, "fields" | "original"> | null {
  const occurrences = new Map<string, number>();
  const fields: Record<string, string> = {};
  const original: Record<string, string> = {};
  for (const control of controls.values()) {
    if (!isTextControl(control) || control.disabled || control.readOnly) continue;
    const index = occurrences.get(control.name) ?? 0;
    const id = control.id || index;
    const key = id === 0 && !control.name.startsWith("\0") ? control.name : "\0" + JSON.stringify([control.name, id]);
    if (!control.id) occurrences.set(control.name, index + 1);
    if (asDrawn(control)) continue;
    fields[key] = control.value;
    original[key] = control.defaultValue;
  }
  return Object.keys(fields).length ? { fields, original } : null;
}

/** The form's named controls, each under a name that finds it again in another drawing of the form. */
function controlsOf(form: HTMLFormElement): Map<string, Control> {
  const found = new Map<string, Control>();
  for (const control of form.querySelectorAll<Control>("input[name], textarea[name], select[name]")) {
    if (control.closest("[data-closure-deliverables]")) continue;
    const name = control.name + "\n" + (isToggle(control) ? control.value : "") + "\n";
    let nth = 0;
    while (found.has(name + nth)) nth += 1;
    found.set(name + nth, control);
  }
  return found;
}

/** Whether the control says what the page drew in it. */
function asDrawn(control: Control): boolean {
  if (isToggle(control)) return control.checked === control.defaultChecked;
  if (!(control instanceof HTMLSelectElement)) return control.value === control.defaultValue;
  const options = [...control.options];
  return options.some((option) => option.defaultSelected) ? options.every((option) => option.selected === option.defaultSelected) : control.selectedIndex <= 0;
}

/** Says when what is back in the form was written, and offers to do without it. */
function sayRestored(form: HTMLFormElement, at: string): void {
  const status = form.querySelector<HTMLElement>("[data-form-status]");
  if (!status?.hidden) return;
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "mw-btn mw-btn--link";
  clear.dataset.formDraftClear = "";
  clear.textContent = globalThis.t.text("common.control.clear");
  const said = document.createElement("span");
  // The line is otherwise where a refusal stands, in red.
  said.className = "form-note";
  said.textContent = globalThis.t.text("common.form-draft.restored", { time: { kind: "date", at, style: "relative" } });
  status.hidden = false;
  status.replaceChildren(said, " ", clear);
}

/**
 * The Goals page's drafts: a form left half filled in comes back whole when the person returns to its Goal or loads the page again.
 * The platform's `formDraft` keeps text only, and an answer whose tick went missing would be another answer, as a new Goal without its
 * parent would be another Goal, so a form is kept as a value of its own; a plan's decision, whose only entry is its reason, needs no
 * more than that text.
 */
export function formDrafts(host: FormDraftsHost) {
  const { root, signal } = host;
  const kept = () => store.state !== "failed";
  // The platform asks before a reload about text no draft holds.
  const mark = () => { for (const form of root.querySelectorAll(FORMS)) form.toggleAttribute("data-draft-kept", kept()); };
  /** The person may save again: over what another window wrote, when that is why, and they are told so. */
  const failure = (reason: unknown) => {
    const said = isDraftChanged(reason)
      ? globalThis.t.text("common.form-draft.changed-elsewhere")
      : globalThis.t.text("goals.form-drafts.not-kept");
    return responseFailure({ error: said, recovery: "retry_save" }, 0, said);
  };
  const unread = new Map<string, (form: HTMLFormElement) => Promise<void>>();
  let failing = false, problem: unknown;
  // A retry of a failed read must show what comes back, never replay an edit the person made since.
  const say = (reason: unknown) => host.failed(failure(reason), async () => {
    if (!failing || signal.aborted) return;
    if (unread.size) {
      const retries = new Map(unread);
      unread.clear();
      await Promise.all([...root.querySelectorAll<HTMLFormElement>(FORMS)].map(form =>
        form.closest("dialog:not([open])") ? undefined : retries.get(keyOf(form))?.(form)));
      if (failing && (unread.size || store.unsaved)) say(problem);
    } else if (isDraftChanged(problem) && reason !== problem) say(problem);
    else if (store.unsaved) await store.retry(reason).catch(say);
  });
  const store: DraftStore = new DraftStore(host.drafts, { changed: (state, reason) => {
    problem = reason;
    if (state === "ready") unread.clear();
    if (failing !== (state === "failed")) { failing = !failing; mark(); if (failing) say(reason); }
  } });
  /** How many template fields the page drew in each form. */
  const drawn = new WeakMap<HTMLFormElement, number>();
  const reading = new WeakMap<HTMLFormElement, symbol>();
  const planKey = (form: HTMLFormElement) => "plan:" + (form.dataset.goalTreeProposalId || "");
  const keyOf = (form: HTMLFormElement) => form.matches(PLAN_FORM) ? planKey(form) : form.matches(CREATE_FORM) ? "create"
    : form.matches(TRASH_FORM) ? "trash:" + form.dataset.trashGoal : "form:" + eventFormKey(form);

  const entered = (form: HTMLFormElement): KeptForm | null => {
    const controls = controlsOf(form), rows = rowsOf(form), cited = citedIn(form), ticks = editedTicks(form);
    if (!cited.length && !ticks.length && rows === (drawn.get(form) ?? rows) && [...controls.values()].every(asDrawn)) return null;
    const recovery = store.teamRecovery ? teamRecoveryFields(controls) : null;
    return { at: new Date().toISOString(), rows, cited, ticks,
      controls: Object.fromEntries([...controls].map(([name, control]) => [name, isToggle(control) ? control.checked : control.value])),
      ...(recovery ?? {}),
      ...(form.dataset.reviewVersion ? { review: form.dataset.reviewVersion } : {}),
      ...(form.dataset.idempotencyKey ? { sending: form.dataset.idempotencyKey } : {}) };
  };
  // The list can be drawn again with just its reason carried over. Another view may have edited the same plan since.
  const seen = new WeakMap<HTMLFormElement, KeptForm | string>();
  const clear = (form: HTMLFormElement) => {
    reading.delete(form);
    const value = seen.get(form) ?? (form.matches(PLAN_FORM) ? planReason(form)?.value : undefined);
    if (value === undefined) return;
    seen.delete(form);
    const key = keyOf(form);
    if (store.entry(key).value === value) store.edit(key, null);
  };
  /** Keeps what the form holds now; one that says again what the page drew has no draft. */
  const save = (form: HTMLFormElement) => {
    reading.delete(form);
    const reason = form.matches(PLAN_FORM) ? planReason(form) : null;
    const value = reason ? asDrawn(reason) ? null : reason.value : entered(form);
    if (value === null) clear(form);
    else { seen.set(form, value); store.edit(keyOf(form), value); }
    form.toggleAttribute("data-draft-kept", kept());
  };

  const putBack = (form: HTMLFormElement, value: KeptForm, cite?: (form: HTMLFormElement, cited: Cited) => void) => {
    const list = form.querySelector("[data-type-fields]");
    while (list && rowsOf(form) < value.rows) list.append(typeFieldRow());
    while (list && rowsOf(form) > value.rows) list.querySelector(".type-field-row:last-of-type")?.remove();
    for (const [name, control] of controlsOf(form)) {
      const was = value.controls[name];
      if (typeof was === "boolean") { if (isToggle(control)) control.checked = was; continue; }
      // An option that is gone leaves the choice as the page drew it.
      if (was !== undefined && (!(control instanceof HTMLSelectElement) || [...control.options].some((option) => option.value === was))) control.value = was;
    }
    // What is back shows, also where the form folds it away.
    for (const fold of form.querySelectorAll("details")) fold.open ||= [...fold.querySelectorAll<Control>("input[name], textarea[name], select[name]")].some((control) => !asDrawn(control));
    for (const one of value.cited) cite?.(form, one);
    const deliverables = form.querySelector<HTMLElement>("[data-closure-deliverables]");
    if (deliverables && value.ticks.length) deliverables.dataset.ticks = JSON.stringify(value.ticks);
    if (value.review) form.dataset.reviewVersion = value.review;
    if (value.sending) form.dataset.idempotencyKey = value.sending;
    if (form.dataset.eventForm === "concern") syncConcernForm(form, "");
    form.dataset.liveDirty = "true";
  };

  const changed = (event: Event) => {
    // A row the press took out is no longer in the form: the way the event came still leads through it.
    const way = event.composedPath().filter((node): node is HTMLElement => node instanceof HTMLElement);
    const form = way.find((node): node is HTMLFormElement => node instanceof HTMLFormElement && node.matches(FORMS));
    if (!form) return;
    if (event.type === "click") {
      if (!way.some((node) => node.matches(PRESSED_IN))) return;
      form.dataset.liveDirty = "true";
    }
    save(form);
  };
  for (const type of ["input", "change", "click"]) root.addEventListener(type, changed, { signal });

  const read = <T>(form: HTMLFormElement, show: (target: HTMLFormElement, value: T) => void) => {
    const key = keyOf(form), before = store.entry(key).saved, token = Symbol();
    reading.set(form, token);
    // The list can redraw before or during a retry. The same plan may also be open in the detail.
    const matches = (target: HTMLFormElement) => target.isConnected && keyOf(target) === key && !target.closest("dialog:not([open])");
    const attempt = async (initial: HTMLFormElement) => {
      const entry = await store.read<T>(key).catch(() => null);
      if (signal.aborted || (initial === form && reading.get(initial) !== token)) return;
      if (entry) unread.delete(key); else unread.set(key, attempt);
      const targets = matches(initial) ? [initial] : [...root.querySelectorAll<HTMLFormElement>(FORMS)].filter(matches);
      for (const target of targets) {
        target.toggleAttribute("data-draft-kept", kept());
        if (entry && entry.value !== null && entry.saved === before && !target.dataset.writeReceipt) show(target, entry.value);
      }
    };
    return attempt(form);
  };

  return {
    save, clear,
    /** Puts the draft of a form now shown back into it and says so. The form takes nothing until its draft was read. */
    async restore(form: HTMLFormElement, cite?: (form: HTMLFormElement, cited: Cited) => void, afterRetry?: () => void): Promise<void> {
      if (form.dataset.liveDirty === "true") return;
      if (!drawn.has(form)) drawn.set(form, rowsOf(form));
      let retry = false;
      form.inert = true;
      try {
        await read<KeptForm>(form, (target, value) => {
          if (target.dataset.liveDirty === "true") return;
          putBack(target, value, cite);
          seen.set(target, value);
          sayRestored(target, value.at);
          if (retry && target === form) afterRetry?.();
        });
      } finally { retry = true; form.inert = false; }
    },
    /** Puts back the reasons half written for the plans `within` shows. They hold no refresh back: drawn again, they are put back again. */
    async restorePlans(within: ParentNode) {
      await Promise.all([...within.querySelectorAll<HTMLFormElement>(PLAN_FORM)].map(form => read<string>(form, (target, value) => {
        const reason = planReason(target);
        if (reason && asDrawn(reason)) {
          reason.value = value;
          seen.set(target, value);
        }
      })));
    },
  };
}
export type FormDrafts = ReturnType<typeof formDrafts>;
