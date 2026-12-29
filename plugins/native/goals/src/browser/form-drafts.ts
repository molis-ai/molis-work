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
  /** Said once for a stretch of failures, not for every key pressed in it, and again when the person's own retry fails too. */
  const say = (reason: unknown) => { host.failed(failure(reason), () => { void store.retry(reason).catch(say); }); };
  /** Keys whose initial read failed in this window, so post-submit cleanup can clear stale server drafts without touching unrelated keys. */
  const failedReads = new Set<string>();
  let failing = false;
  const store: DraftStore = new DraftStore(host.drafts, { changed: (state, reason) => {
    if (state === "ready") failedReads.clear();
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
  /** Keeps what the form holds now; one that says again what the page drew has no draft. */
  const save = (form: HTMLFormElement) => {
    if (form.matches(PLAN_FORM)) reading.delete(form);
    const key = keyOf(form), reason = form.matches(PLAN_FORM) ? planReason(form) : null;
    const value = reason ? asDrawn(reason) ? null : reason.value : entered(form);
    if (value !== null || store.entry(key).value !== null) store.edit(key, value);
    form.toggleAttribute("data-draft-kept", kept());
  };
  /** The form was sent: take down its draft, including a stale one whose read failed earlier in this window. */
  const clear = (form: HTMLFormElement) => {
    const key = keyOf(form);
    const pending = reading.delete(form);
    if (failedReads.delete(key)) { void store.clear(key, { force: true }).catch(() => {}); return; }
    if (pending || store.entry(key).value !== null) store.edit(key, null);
  };
  /** The person starts the form over: drop only what this window read or wrote, never an unseen draft from another window. */
  const discard = (form: HTMLFormElement) => {
    const key = keyOf(form);
    reading.delete(form);
    if (store.entry(key).value !== null) store.edit(key, null);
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

  return {
    save, clear, discard,
    /** Puts the draft of a form now shown back into it and says so. The form takes nothing until its draft was read. */
    async restore(form: HTMLFormElement, cite?: (form: HTMLFormElement, cited: Cited) => void): Promise<void> {
      const key = keyOf(form), written = () => form.dataset.liveDirty === "true";
      if (written()) return;
      if (!drawn.has(form)) drawn.set(form, rowsOf(form));
      const token = Symbol();
      reading.set(form, token);
      form.inert = true;
      try {
        const { value } = await store.read<KeptForm>(key);
        failedReads.delete(key);
        // The trash dialog may have been opened for another Goal by now.
        if (reading.get(form) !== token || !value || written() || keyOf(form) !== key || !form.isConnected || signal.aborted) return;
        putBack(form, value, cite);
        sayRestored(form, value.at);
      } catch { failedReads.add(key); /* Said through `failed`; the form stays as the page drew it. */ }
      finally {
        if (reading.get(form) === token || !reading.has(form)) {
          reading.delete(form);
          form.inert = false;
          form.toggleAttribute("data-draft-kept", kept());
        }
      }
    },
    /** Puts back the reasons half written for the plans `within` shows. They hold no refresh back: drawn again, they are put back again. */
    async restorePlans(within: ParentNode) {
      await Promise.all([...within.querySelectorAll<HTMLFormElement>(PLAN_FORM)].map(async (form) => {
        const reason = planReason(form), key = planKey(form), token = Symbol();
        reading.set(form, token);
        let value: string | null = null;
        try {
          value = (await store.read<string>(key)).value;
          failedReads.delete(key);
        } catch {
          failedReads.add(key);
        }
        if (reading.get(form) !== token || signal.aborted || key !== planKey(form)) return;
        reading.delete(form);
        if (typeof value === "string" && reason?.isConnected && asDrawn(reason) && !form.dataset.liveDirty && !form.dataset.writeReceipt) reason.value = value;
        form.toggleAttribute("data-draft-kept", kept());
      }));
    },
  };
}
export type FormDrafts = ReturnType<typeof formDrafts>;
