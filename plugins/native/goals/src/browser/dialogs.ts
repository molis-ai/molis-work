import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { GOALS_PLUGIN_API } from "../plugin-api.js";
import { goalRoutePart, savedReadFailed } from "./dom.js";
import { codeOf, composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createTrashDialogController, drawnAnew, forgetWritten, textField, type DialogsHost } from "./dialogs-trash.js";

export type { DialogsHost };

/** What the create form held when the board was drawn again, so the redraw keeps it. */
export interface CreateDraft {
  readonly values: Record<string, string | string[]>;
  readonly focus: { name: string; value: string; start: number | null; end: number | null; direction: "forward" | "backward" | "none" | null } | null;
}

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement;
const isControl = (item: Element): item is FormControl => item instanceof HTMLInputElement || item instanceof HTMLSelectElement
  || item instanceof HTMLTextAreaElement || item instanceof HTMLButtonElement;

function readCreateFormDraft(form: HTMLFormElement | null): CreateDraft | null {
  if (!form) return null;
  const values: Record<string, string | string[]> = {};
  [...form.elements].filter(isControl).forEach((control) => {
    if (!control.name) return;
    if (control instanceof HTMLInputElement && control.type === "checkbox") {
      const list = Array.isArray(values[control.name]) ? values[control.name] as string[] : [];
      values[control.name] = list;
      if (control.checked) list.push(control.value);
      return;
    }
    values[control.name] = control.value;
  });
  const active = document.activeElement;
  return {
    values,
    focus: (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && form.contains(active) && active.name
      ? { name: active.name, value: active.value, start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
      : null,
  };
}

function applyCreateFormDraft(form: HTMLFormElement | null, draft: CreateDraft | null, updateRelationPreviews: () => void): void {
  if (!form || !draft) return;
  [...form.elements].filter(isControl).forEach((control) => {
    if (!control.name || !(control.name in draft.values)) return;
    const saved = draft.values[control.name];
    if (control instanceof HTMLInputElement && control.type === "checkbox") {
      control.checked = Array.isArray(saved) && saved.includes(control.value);
      return;
    }
    if (typeof saved === "string" && control.value !== saved) control.value = saved;
  });
  updateRelationPreviews();
  const focus = draft.focus;
  if (!focus) return;
  const focused = [...form.elements].filter(isControl).find((control) =>
    control.name === focus.name &&
    (!(control instanceof HTMLInputElement && control.type === "checkbox") || control.value === focus.value)
  );
  if (!focused) return;
  focused.focus({ preventScroll: true });
  if ((focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) && focus.start != null) {
    focused.setSelectionRange(focus.start, focus.end, focus.direction ?? undefined);
  }
}

async function submitGoalCreateForm(
  host: DialogsHost,
  form: HTMLFormElement,
  formError: HTMLElement | null,
  emptyCreate: () => void,
): Promise<void> {
  const { dialog, route, drafts, refreshBoard, clearCurrentGoalUiState } = host;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (form.inert) return;
  form.inert = true;
  form.setAttribute("aria-busy", "true");
  if (submit) submit.disabled = true;
  if (formError) formError.hidden = true;
  const values = new FormData(form);
  const payload = {
    goal_id: String(values.get("goal_id") || "").trim() || undefined,
    title: String(values.get("title") || "").trim(),
    outcome: String(values.get("outcome") || "").trim(),
    why: String(values.get("why") || "").trim(),
    business_logic: String(values.get("business_logic") || "").trim(),
    priority: Number(values.get("priority") || 0),
    parent_goal_id: String(values.get("parent_goal_id") || "").trim() || undefined,
    dependency_goal_ids: values.getAll("dependency_goal_ids").map(String),
    acceptance_criteria: String(values.get("acceptance_criteria") || "").split("\n").map((line) => line.trim()).filter(Boolean),
  };
  try {
    const key = form.dataset.idempotencyKey || (globalThis.crypto?.randomUUID?.() || (String(Date.now()) + Math.random()));
    form.dataset.idempotencyKey = key;
    drafts.save(form);
    const result = await molisWorkRequest<{ goal_path?: string; goal?: { goal_id?: string } }>(route(GOALS_PLUGIN_API + "/goals"), {
      method: "POST",
      body: { ...payload, idempotency_key: key },
      fallback: globalThis.t.text("goals.dialogs-client.create-failed"),
    });
    clearCurrentGoalUiState();
    emptyCreate();
    dialog?.close();
    const createdId = result?.goal?.goal_id
      || (typeof result?.goal_path === "string" ? goalRoutePart(result.goal_path.replace(/^\/goals\//, "")) : "");
    // Refresh and select in place so side-panel / [data-surface-host] views never lock on dropped navigate-own messages (129-2).
    try {
      await refreshBoard(true);
      if (createdId) await host.selectGoal(createdId);
    } catch (readError) {
      savedReadFailed(host.showError, readError);
    }
  } catch (error) {
    // What this key made is an earlier sending: what the form says now is still to be sent, as another Goal.
    if (codeOf(error) === "goals.request.idempotency_key_reused") {
      delete form.dataset.idempotencyKey;
      drafts.save(form);
    }
    if (formError) {
      molisWorkRequest.show(formError, error, globalThis.t.text("goals.dialogs-client.create-failed-retry"));
      formError.hidden = false;
    }
  } finally {
    form.inert = false;
    form.removeAttribute("aria-busy");
    if (submit) submit.disabled = false;
  }
}

/** The create and trash dialogs of the Goals page. */
export function dialogsClient(host: DialogsHost) {
  const { dialog, form, drafts, refreshBoard, updateRelationPreviews } = host;
  const formError = document.querySelector<HTMLElement>("[data-create-error]");
  const [openGoalTrashDialog, closeGoalTrashDialog, submitGoalTrashForm, restoreGoal, clearTrashDraft, isTrashOpen] = createTrashDialogController(host);

  const composeExample = dialog?.querySelector<HTMLElement>("[data-create-example]");
  const composeOutcome = dialog?.querySelector<HTMLElement>(".create-compose-outcome");
  const titleField = () => textField(form, "title");
  const syncExample = () => {
    if (composeExample) composeExample.hidden = Boolean(titleField()?.value.trim());
  };
  const prepareCompose = () => {
    if (composeOutcome) {
      composeOutcome.style.height = "";
      (window as Window & { molisFit?: (node: HTMLElement) => void }).molisFit?.(composeOutcome);
    }
    syncExample();
  };
  titleField()?.addEventListener("input", syncExample);

  const readCreateDraft = (): CreateDraft | null => readCreateFormDraft(form);
  const refreshCreateChoices = (nextDialog: Element, draft: unknown) => {
    const parent = form?.elements.namedItem("parent_goal_id");
    const nextParent = nextDialog.querySelector('[name="parent_goal_id"]');
    if (parent instanceof Element && nextParent) parent.innerHTML = nextParent.innerHTML;
    const choices = form?.querySelector(".goal-choice-list"), nextChoices = nextDialog.querySelector(".goal-choice-list");
    if (choices && nextChoices) choices.innerHTML = nextChoices.innerHTML;
    applyCreateFormDraft(form, draft as CreateDraft | null, updateRelationPreviews);
  };
  const openCreate = () => {
    if (!dialog || !form || dialog.open || form.getAttribute("aria-busy") === "true") return;
    if (formError) formError.hidden = true;
    // Its choices may have been drawn again since it was closed, without the ones made: the draft puts them back.
    drawnAnew(form);
    dialog.showModal();
    void drafts.restore(form).then(() => {
      updateRelationPreviews();
      prepareCompose();
      requestAnimationFrame(() => titleField()?.focus());
    });
  };
  /** The create form as the page drew it, for the next Goal. */
  const emptyCreate = (discard = false) => {
    if (!form) return;
    forgetWritten(form, drafts, discard);
    delete form.dataset.idempotencyKey;
    form.reset();
    updateRelationPreviews();
    prepareCompose();
  };
  const handleGoalDialogClick = (target: Element) => {
    if (target.closest("[data-open-create]")) {
      openCreate();
      return true;
    }
    if (target.closest("[data-close-create]")) {
      dialog?.close();
      void refreshBoard();
      return true;
    }
    if (target.closest("[data-create-form] [data-form-draft-clear]")) {
      emptyCreate(true);
      titleField()?.focus();
      return true;
    }
    if (target.closest("[data-goal-trash-form] [data-form-draft-clear]")) {
      if (clearTrashDraft()) return true;
    }
    const trashAction = target.closest<HTMLElement>("[data-open-goal-trash]");
    if (trashAction) {
      openGoalTrashDialog(trashAction);
      return true;
    }
    const restoreAction = target.closest<HTMLElement>("[data-open-goal-restore]");
    if (restoreAction) {
      void restoreGoal(restoreAction);
      return true;
    }
    if (target.closest("[data-close-goal-trash]")) {
      closeGoalTrashDialog();
      return true;
    }
    return false;
  };
  const handleGoalTrashSubmit = (submittedForm: EventTarget | null, event: Event) => {
    if (!(submittedForm instanceof Element) || !submittedForm.closest("[data-goal-trash-form]")) return null;
    event.preventDefault();
    return submitGoalTrashForm();
  };
  const bindGoalCreateEvents = () => {
    dialog?.addEventListener("cancel", event => { if (form?.getAttribute("aria-busy") === "true") event.preventDefault(); });
    form?.addEventListener("change", updateRelationPreviews);
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      await submitGoalCreateForm(host, form, formError, emptyCreate);
    });
  };
  const handleGoalDialogEscape = (event: KeyboardEvent) => {
    if (composing(event)) return;
    if (event.key === "Escape" && dialog?.open && form?.getAttribute("aria-busy") !== "true") {
      dialog.close();
      void refreshBoard();
    }
    if (event.key === "Escape" && isTrashOpen()) closeGoalTrashDialog();
  };
  return {
    readCreateDraft, refreshCreateChoices, openCreate, handleGoalDialogClick, handleGoalTrashSubmit,
    bindGoalCreateEvents, handleGoalDialogEscape,
  };
}
