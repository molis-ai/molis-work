import { markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record";
import type { UiSerializedFrameAsset } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameAsset, FrameAssetService } from "./frame-blocks.js";
import { type UiRequest, UI_HOST_CLIENT_CODES, type UiRequestFailure, type UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { prefixLocalLinks, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbortError, readStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { composeGoalsPage } from "../page/composition.js";

/**
 * Types the Goals browser client shares: runs inside the plugin's opaque `srcdoc` frame (`factory.ts`) with the
 * standard `UiPluginClientHost` ports and the shared request helper installed by the frame runtime.
 */
declare global {
  /** The page's one request helper (packages/ui-host). */
  var molisWorkRequest: UiRequest;
  /** Turns an address inside the project into the one the page navigates to (the desktop shell adds its own marks). */
}

/** Malformed percent escapes in an incoming route cannot name a document or a section. */
export function goalRoutePart(value: string): string {
  try { return decodeURIComponent(value); }
  catch { return ""; }
}

/** A Goal as the page's data lists it. */
export interface GoalListItem {
  readonly goal: { readonly goal_id: string; readonly title: string };
  readonly status?: string;
  readonly status_label?: string;
  readonly status_meaning?: string;
  readonly status_icon?: string;
}

/** The Goals lists of the page data, and the Goal the project has as current. */
export interface GoalNavigation {
  readonly goals: readonly GoalListItem[];
  readonly archived_goals: readonly GoalListItem[];
  readonly trashed_goals: readonly GoalListItem[];
  readonly active_goal_id?: string | null;
}

/** The page data Goals draws into `#molis-work-data`. */
export interface GoalsPageData extends GoalNavigation {
  readonly project?: { readonly project_id: string; readonly display_name?: string } | null;
  readonly snapshot: { readonly board: { readonly project_id: string } };
}

/** The view of the Goals collection a page shows. */
export type GoalCollection = "current" | "archive" | "trash";

/** Turns a project path into the page's address. */
export type Route = (path: string) => string;
/** A toast the shell shows; `error` marks it as a failure. */
export type ShowToast = (message: string, error?: boolean) => void;
/** The shell's own translator for a stable key. */
export type Translate = (key: string, values?: Readonly<Record<string, unknown>>) => string;
/** The mode of the Goals work area. */
export type WorkspaceMode = "graph" | "focus" | string;
export type SetWorkspaceMode = (mode: WorkspaceMode, persist?: boolean, preserveMobile?: boolean) => void;

/** Small DOM helpers the Goals page shares. */

/** The first element matching `selector` in `root` (the document by default), typed as an HTML element. */
export const find = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T | null => root.querySelector<T>(selector);

/** Every element matching `selector` in `root` (the document by default). */
export const findAll = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] => [...root.querySelectorAll<T>(selector)];

/** The element an event landed on, when it is one. */
export const targetOf = (event: Event): HTMLElement | null => (event.target instanceof HTMLElement ? event.target : null);

/** The element an event landed on, any element kind. */
export const elementOf = (event: Event): Element | null => (event.target instanceof Element ? event.target : null);

/** The HTTP status and code of a failed request (packages/ui-host), when the thrown value is one. */
export const failureOf = (error: unknown): { status?: number; code?: string } => {
  if (!(error instanceof Error)) return {};
  const fields = error as Error & { status?: unknown; code?: unknown };
  return {
    ...(typeof fields.status === "number" ? { status: fields.status } : {}),
    ...(typeof fields.code === "string" ? { code: fields.code } : {}),
  };
};

/** Build the same structured failure that `molisWorkRequest` throws from an already-read non-2xx JSON body. */
export const responseFailure = (body: unknown, status: number, fallback: string): UiRequestFailure => {
  const fields = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
  const field = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
  return Object.assign(new Error(field(fields.error) ?? fallback), {
    code: field(fields.code) ?? UI_HOST_CLIENT_CODES.uncoded,
    status,
    callId: field(fields.call_id),
    body,
    recovery: field(fields.recovery) as UiRequestFailure["recovery"],
  });
};


/** Keep the read's diagnostic ID, but tell the person the write has already succeeded. */
export function savedReadFailed(showError: (fallback: string, error: unknown) => void, error: unknown): void {
  if (isAbortError(error)) return;
  const message = globalThis.t.text("goals.dialogs-client.saved-reload");
  const call_id = error && typeof error === "object" && "callId" in error ? error.callId : undefined;
  showError(message, responseFailure({ call_id }, 0, message));
}

/** The write succeeded. Only the read can be retried, even if the form stays on screen. */
export async function readAfterSave(form: HTMLFormElement, box: HTMLElement, message: string, refresh: () => Promise<unknown>): Promise<void> {
  form.dataset.writeReceipt = "recorded";
  let reading = false;
  const read = async () => {
    if (reading) return;
    reading = true;
    box.hidden = true;
    try { await refresh(); }
    catch (error) {
      if (!form.isConnected || isAbortError(error)) return;
      const call_id = error && typeof error === "object" && "callId" in error ? error.callId : undefined;
      molisWorkRequest.show(box, responseFailure({ call_id, recovery: "retry" }, 0, message), message, {
        retry: () => { if (form.isConnected) void read(); },
      });
      box.hidden = false;
    } finally { reading = false; }
  };
  await read();
}

/** A named form control that carries a value: an input, select, text area or button, or a group of radio buttons. */
export type ValueControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement | RadioNodeList;

/** The control named `name` in `form`, when it is one that carries a value. */
export const named = (form: HTMLFormElement, name: string): ValueControl | null => {
  const item = form.elements.namedItem(name);
  return item instanceof RadioNodeList || item instanceof HTMLInputElement || item instanceof HTMLSelectElement
    || item instanceof HTMLTextAreaElement || item instanceof HTMLButtonElement ? item : null;
};

/** The selected option of the select named `name` in `form`. */
export const selectedOption = (form: HTMLFormElement, name: string): HTMLOptionElement | null => {
  const item = form.elements.namedItem(name);
  return item instanceof HTMLSelectElement ? item.selectedOptions[0] ?? null : null;
};

/** Every enabled control of a form, the ones a pending write turns off. */
export const enabledControls = (root: ParentNode) =>
  findAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>("input:not(:disabled),select:not(:disabled),textarea:not(:disabled),button:not(:disabled)", root);

type GoalHost = Pick<UiPluginClientHost<HTMLElement>, "root" | "scope" | "projectId" | "projectTitle" | "route" | "view">;
type GoalRead =
  | { route_kind: "document"; view: GoalCollection; goal_id: string }
  | { route_kind: "momentum"; view: GoalCollection; goal_id?: string }
  | { route_kind: "refresh"; view: GoalCollection; goal_id?: string; projection?: "collection" };
export type ReadGoalView = (input: GoalRead, signal?: AbortSignal) => Promise<string>;

export function mountGoals(host: GoalHost): ReadGoalView {
  const { root, scope, view: { initial } } = host;
  const { view, stage, documents, selection } = composeGoalsPage(host, initial);
  const id = initial.request?.goal_id;
  const result = stage.render(view, id, selection === "archive", selection === "trash");
  root.className = "goals-stage-root workspace";
  Object.assign(root.dataset, {
    goalSurface: "", workSurface: GOALS_PLUGIN_ID, workSurfaceLabel: uiText.text("goals.directory.name"), boardView: selection,
    initialGoalId: result.selectedId, directGoal: String(Boolean(id)),
  });
  root.innerHTML = prefixLocalLinks(
    `${result.stage}\n${result.frame}\n${documents.renderCreateDialog(view)}\n${documents.renderGoalTrashDialog()}\n<script id="molis-work-data" type="application/json">${documents.dataJson(view)}</script>`,
    view.route_prefix,
  );

  return async (input, signal) => {
    scope.assertCurrent(signal);
    const answer = await host.view.readData({ input, signal });
    scope.assertCurrent(signal);
    const next = composeGoalsPage(host, answer);
    if (next.selection !== input.view) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
    const html = input.route_kind === "document"
      ? next.documents.renderGoalDocumentFragment(next.view, input.goal_id, input.view)
      : input.route_kind === "momentum"
        ? next.documents.renderMolisWorkMomentumFragment(next.view, input.goal_id ?? "", input.view)
        : next.stage.renderMolisWorkRefreshFragment(next.view, input.goal_id, input.view === "archive", input.view === "trash", input.projection === "collection");
    if (!html) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
    return html;
  };
}

export const FOCUS_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
export { isAbortError };

export function requireFormFacts(form: HTMLFormElement, errorBox: HTMLElement | null): boolean {
  const controls = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[required]")];
  const invalid = controls.find((control) => {
    if (control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio")) return !control.checked;
    return !String(control.value || "").trim();
  });
  if (!invalid) return false;
  let disclosure = invalid.closest("details");
  while (disclosure) {
    disclosure.open = true;
    disclosure = disclosure.parentElement?.closest("details") ?? null;
  }
  form.querySelectorAll('[aria-invalid="true"]').forEach((control) => control.removeAttribute("aria-invalid"));
  invalid.setAttribute("aria-invalid", "true");
  const label = invalid.closest("label")?.querySelector(":scope > span")?.textContent?.trim()
    || globalThis.t.text("goals.factory.required-information");
  if (errorBox) {
    errorBox.textContent = globalThis.t.text("goals.factory.complete-field-first-label", { label });
    errorBox.hidden = false;
  }
  requestAnimationFrame(() => invalid.focus());
  return true;
}

export function restoreDisclosures(root: Element | null, keys: unknown): void {
  const open = new Set(Array.isArray(keys) ? keys.map(String) : []);
  root?.querySelectorAll<HTMLDetailsElement>("[data-persist-open]").forEach((item) => {
    item.open = open.has(item.dataset.persistOpen ?? "");
  });
}

/**
 * The same event form in another drawing of its Goal. An answer belongs to its question, and a template's edit to the version it makes:
 * for the next question, or once that version exists, the form is another one, as the old one could no longer be sent.
 */
export const eventFormKey = (form: HTMLFormElement) => JSON.stringify([form.closest<HTMLElement>("[data-goal-view]")?.dataset.goalView, form.dataset.eventForm,
  form.dataset.typeId, form.dataset.typeVersion, ...["request_id", "version"].map((name) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value)]);

/** Where a plan's decision takes its reason. */
export const planReason = (form: HTMLFormElement | null | undefined): HTMLTextAreaElement | null => {
  const reason = form?.elements.namedItem("reason");
  return reason instanceof HTMLTextAreaElement ? reason : null;
};

/**
 * Holds what the person wrote in `root`'s forms and has not sent, folded away or not; call the result once `root` is drawn again to put
 * it back. An event form returns whole, as it was left: an answer whose tick went missing would be another answer (the platform's
 * `formDraft` keeps text only), and the versions it was written against still say, on sending, when the Goal has moved on. A form being
 * sent, or saved already, is drawn new. A plan's decision keeps its reason only: its checks and buttons are always the new ones.
 */
export function keepUnsent(root: Element | null): () => void {
  const unsent = (forms: string) => [...root?.querySelectorAll<HTMLFormElement>(forms + "[data-live-dirty=true]") ?? []];
  const events = new Map(unsent("[data-event-form]:not([aria-busy=true], [data-write-receipt])").map((form) => [eventFormKey(form), form]));
  const plans = [...root?.querySelectorAll<HTMLFormElement>("[data-goal-tree-decision-form]:not([aria-busy=true], [data-write-receipt])") ?? []].filter((form) => planReason(form)?.value !== planReason(form)?.defaultValue);
  return () => {
    for (const fresh of root?.querySelectorAll<HTMLFormElement>("[data-event-form]") ?? []) {
      const written = events.get(eventFormKey(fresh));
      if (written && written !== fresh) fresh.replaceWith(written);
    }
    for (const form of plans) {
      const fresh = root?.querySelector<HTMLFormElement>('[data-live-form="' + CSS.escape(form.dataset.liveForm || "") + '"]');
      const reason = planReason(form), freshReason = planReason(fresh);
      if (!fresh || !reason || !freshReason) continue;
      freshReason.value = reason.value;
      if (form.dataset.liveDirty) fresh.dataset.liveDirty = "true";
    }
  };
}

export function revealDetails(target: Element): void {
  let disclosure = target.matches("details") ? target : target.closest("details");
  while (disclosure instanceof HTMLDetailsElement) {
    disclosure.open = true;
    disclosure = disclosure.parentElement?.closest("details") ?? null;
  }
}

export function toFrameAsset(asset: UiSerializedFrameAsset): FrameAsset {
  return {
    kind: asset.kind,
    id: asset.id,
    title: asset.title,
    caption: asset.caption,
    readingSurface: asset.readingSurface,
    readingObject: asset.readingObject,
    reading: asset.reading,
    source: asset.sourceId ? asset : undefined,
  };
}

export function activateFocusSection(trigger: Element | null | undefined): boolean {
  const card = trigger?.closest<HTMLElement>("[data-focus-section-card]");
  const deck = card?.closest<HTMLElement>("[data-focus-section-deck]");
  if (!card || !deck) return false;
  const sectionKey = card.dataset.focusSectionCard;
  deck.dataset.activeSection = sectionKey;
  deck.querySelectorAll("[data-focus-section-card-row] > [data-focus-section-card]").forEach((candidate) => {
    const active = candidate === card;
    candidate.classList.toggle("is-active", active);
    candidate.querySelector(":scope > [data-focus-section-trigger]")?.setAttribute("aria-expanded", String(active));
  });
  deck.querySelectorAll<HTMLElement>(":scope > [data-focus-section-stage] > [data-focus-section-body]").forEach((body) => {
    const active = body.dataset.focusSectionBody === sectionKey;
    body.classList.toggle("is-active", active);
    body.setAttribute("aria-hidden", String(!active));
    body.toggleAttribute("inert", !active);
  });
  return true;
}

export function revealFocusTarget(target: Element | null | undefined): boolean {
  const card = target?.closest<HTMLElement>("[data-focus-section-card]");
  const body = target?.closest<HTMLElement>("[data-focus-section-body]");
  const deck = card?.closest("[data-focus-section-deck]") || body?.closest("[data-focus-section-deck]");
  const sectionKey = card?.dataset.focusSectionCard || body?.dataset.focusSectionBody;
  const trigger = sectionKey ? deck?.querySelector('[data-focus-section-trigger="' + CSS.escape(sectionKey) + '"]') : null;
  return trigger ? activateFocusSection(trigger) : false;
}

export function revealDeepLinkFromId(targetId: string): HTMLElement | null {
  const target = targetId ? document.getElementById(targetId) : null;
  if (!target) return null;
  revealFocusTarget(target);
  revealDetails(target);
  requestAnimationFrame(() => target.scrollIntoView({ behavior: "auto", block: "start" }));
  return target;
}

export function createFrameAssetService(frameAssets: () => UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>["frameAssets"]): FrameAssetService {
  return {
    async list(readSignal) {
      const assets = frameAssets();
      return assets ? (await assets.list(readSignal)).map(toFrameAsset) : [];
    },
    async resolve(asset, readSignal) {
      const assets = frameAssets();
      if (!assets) return undefined;
      const serialized = asset.source && typeof asset.source === "object" && "sourceId" in asset.source && "reference" in asset.source
        ? asset.source as UiSerializedFrameAsset
        : null;
      if (!serialized) return asset;
      const resolved = await assets.resolve(serialized, readSignal);
      return resolved ? toFrameAsset(resolved) : undefined;
    },
    async drag(value, readSignal) {
      const assets = frameAssets();
      if (!assets) return undefined;
      const resolved = await assets.drag(value, readSignal);
      return resolved ? toFrameAsset(resolved) : undefined;
    },
  };
}

export function showStoredReceipts(goalMoveReceiptKey: string, showToast: ShowToast, showDecisionReceipt: (message: string, context: never) => void): void {
  const goalMoveReceipt = readStoredJson<{ message?: string } | null>(goalMoveReceiptKey, null, "session");
  writeStoredText(goalMoveReceiptKey, null, "session");
  if (goalMoveReceipt?.message) showToast(goalMoveReceipt.message);
  const storedDecisionReceipt = readStoredJson<{ message?: string; context?: unknown } | null>("molis-work-decision-receipt", null, "session");
  writeStoredText("molis-work-decision-receipt", null, "session");
  if (storedDecisionReceipt?.message) showDecisionReceipt(storedDecisionReceipt.message, storedDecisionReceipt.context as never);
}

export function markSearchHit(root: HTMLElement, needle: string, signal: AbortSignal): boolean {
  if (!markRecordText(root, needle, { signal })) return false;
  const lower = needle.trim().toLowerCase();
  document.documentElement.dataset.searchHit = lower;
  const clear = () => { if (document.documentElement.dataset.searchHit === lower) delete document.documentElement.dataset.searchHit; };
  signal.addEventListener("abort", clear, { once: true });
  setTimeout(clear, 6000);
  return true;
}

export function handleCopyTrigger(copyTrigger: HTMLElement, host: Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>, "copyText">, showToast: ShowToast): void {
  const value = copyTrigger.dataset.copyValue || "";
  if (!value) return;
  const copyFn = (window as Window & {
    molisCopy?: (button: HTMLElement, text: string, labels?: { done?: string; failed?: string }) => Promise<boolean>;
  }).molisCopy;
  if (copyFn) {
    void copyFn(copyTrigger, value, {
      done: globalThis.t.text("goals.factory.copied"),
      failed: globalThis.t.text("goals.factory.could-not-copy"),
    }).then((ok) => {
      if (!ok) showToast(globalThis.t.text("goals.factory.clipboard-unavailable-copy-manually"), true);
    });
  } else {
    void host.copyText(value).catch(() => showToast(globalThis.t.text("goals.factory.clipboard-unavailable-copy-manually"), true));
  }
}
