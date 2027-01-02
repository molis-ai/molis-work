import { readLocaleText } from "../micro-rules.js";
import { announce, installAnnouncer } from "./announce.js";
import type {
  AutosaveController,
  AutosaveOptions,
  AutosaveState,
  MolisBusyOptions,
  MolisToastOptions,
  OptimisticToggleOptions,
} from "@molis-ai/molis-work-plugin-sdk/page-globals";

/**
 * Shared platform feedback & interaction runtime primitives (Decision 60 / UXP-01..05):
 * - `window.molisBusy(button, work, options)` — button-only lock with 250ms silent spinner threshold (never freezes whole page).
 * - `window.molisToast(message, options)` — 3 duration tiers (2600 / 4200 / 7000ms), hover/focus pause, undo/action, --helm-h clearance.
 * - `window.molisAutosave(target, save, options)` — 5-state autosave (idle -> dirty -> saving -> saved | error) with 250ms threshold.
 * - `window.molisOptimisticToggle(control, work, options)` — instant flip with error rollback + toast.
 * - `window.molisEnhanceDateInputs(root)` — progressive enhancement for `[data-mw-date]` / `[data-mw-time]` inputs.
 */

const TOAST_MS = {
  short: 2600,
  normal: 4200,
  long: 7000,
} as const;

const busyButtons = new WeakSet<HTMLElement>();
const busyToggles = new WeakSet<HTMLElement>();

async function molisBusy<T>(
  button: HTMLButtonElement | HTMLElement,
  work: () => Promise<T>,
  options: MolisBusyOptions = {},
): Promise<T> {
  if (busyButtons.has(button)) {
    return Promise.reject(new Error("Action already in progress"));
  }
  busyButtons.add(button);
  const delayMs = typeof options.delayMs === "number" && Number.isFinite(options.delayMs) && options.delayMs >= 0
    ? options.delayMs
    : 250;
  const wasDisabled = "disabled" in button ? Boolean((button as HTMLButtonElement).disabled) : false;
  if ("disabled" in button) {
    (button as HTMLButtonElement).disabled = true;
  }
  button.setAttribute("aria-busy", "true");
  const dialog = button.closest("dialog");
  const blockDialogCancel = (event: Event) => {
    event.preventDefault();
  };
  dialog?.addEventListener("cancel", blockDialogCancel);
  const holder: {
    spinner: HTMLSpanElement | null;
    hiddenIcon: SVGElement | null;
    previousIconDisplay: string;
    shown: boolean;
  } = {
    spinner: null,
    hiddenIcon: null,
    previousIconDisplay: "",
    shown: false,
  };
  const showSpinner = () => {
    if (!button.isConnected) {
      return;
    }
    holder.shown = true;
    button.setAttribute("data-loading", "");
    if (!button.querySelector(":scope > .mw-spinner")) {
      const node = document.createElement("span");
      node.className = "mw-spinner";
      node.setAttribute("aria-hidden", "true");
      node.dataset.slot = "button-loading-indicator";
      const leadingIcon = button.querySelector<SVGElement>(":scope > svg:first-of-type");
      if (leadingIcon) {
        holder.hiddenIcon = leadingIcon;
        holder.previousIconDisplay = leadingIcon.style.display;
        leadingIcon.style.display = "none";
        leadingIcon.before(node);
      } else {
        button.prepend(node);
      }
      holder.spinner = node;
    }
  };
  const timer = delayMs === 0 ? (showSpinner(), 0) : window.setTimeout(showSpinner, delayMs);
  try {
    return await work();
  } finally {
    if (timer) {
      window.clearTimeout(timer);
    }
    dialog?.removeEventListener("cancel", blockDialogCancel);
    busyButtons.delete(button);
    button.removeAttribute("aria-busy");
    if (holder.shown) {
      button.removeAttribute("data-loading");
    }
    if (holder.spinner && holder.spinner.isConnected) {
      holder.spinner.remove();
    }
    if (holder.hiddenIcon) {
      holder.hiddenIcon.style.display = holder.previousIconDisplay;
    }
    if ("disabled" in button) {
      (button as HTMLButtonElement).disabled = wasDisabled;
    }
  }
}

let hostToastNode: HTMLDivElement | null = null;
/** What `molisToast` said last. A failure said on the same node since (`molisWorkRequest.toast`) took it away, and is not hidden with it. */
let hostToastLabel: HTMLElement | null = null;
let hostToastOwned = false;
let hostToastTimer = 0;
let hostToastRemaining = 0;
let hostToastStartedAt = 0;
let hostToastPaused = false;
let hostToastPointerInside = false;
let hostToastFocusInside = false;

function bindHostToastListeners(node: HTMLDivElement): void {
  if (node.dataset.molisToastBound === "true") {
    return;
  }
  node.dataset.molisToastBound = "true";
  node.addEventListener("pointerenter", () => {
    hostToastPointerInside = true;
    pauseHostToast();
  });
  node.addEventListener("pointerleave", () => {
    hostToastPointerInside = false;
    if (!hostToastFocusInside) {
      resumeHostToast();
    }
  });
  node.addEventListener("focusin", () => {
    hostToastFocusInside = true;
    pauseHostToast();
  });
  node.addEventListener("focusout", (event) => {
    const next = (event as FocusEvent).relatedTarget;
    if (next instanceof Node && node.contains(next)) {
      return;
    }
    hostToastFocusInside = false;
    if (!hostToastPointerInside) {
      resumeHostToast();
    }
  });
}

function ensureHostToast(): HTMLDivElement {
  if (hostToastNode && hostToastNode.isConnected) {
    return hostToastNode;
  }
  const existing = document.querySelector<HTMLDivElement>("[data-toast], [data-molis-host-toast]");
  if (existing) {
    hostToastNode = existing;
    hostToastOwned = existing.hasAttribute("data-molis-host-toast");
    bindHostToastListeners(existing);
    return existing;
  }
  const node = document.createElement("div");
  node.className = "mw-toast mw-toast--host";
  node.dataset.molisHostToast = "";
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  node.hidden = true;
  bindHostToastListeners(node);
  document.body.append(node);
  hostToastNode = node;
  hostToastOwned = true;
  return node;
}

function cancelHostToastTimer(): void {
  window.clearTimeout(hostToastTimer);
  hostToastTimer = 0;
  hostToastRemaining = 0;
  hostToastPaused = false;
  hostToastPointerInside = false;
  hostToastFocusInside = false;
}

function hideHostToast(): void {
  cancelHostToastTimer();
  if (!hostToastNode || !hostToastLabel || !hostToastNode.contains(hostToastLabel)) {
    return;
  }
  if (hostToastOwned) {
    hostToastNode.hidden = true;
  }
  hostToastNode.style.pointerEvents = "";
  hostToastNode.classList.remove("is-visible", "is-error");
}

function pauseHostToast(): void {
  if (!hostToastTimer || hostToastPaused) {
    return;
  }
  hostToastPaused = true;
  window.clearTimeout(hostToastTimer);
  hostToastTimer = 0;
  const elapsed = Date.now() - hostToastStartedAt;
  hostToastRemaining = Math.max(800, hostToastRemaining - elapsed);
}

function resumeHostToast(): void {
  if (!hostToastPaused || !hostToastNode || !hostToastNode.classList.contains("is-visible")) {
    return;
  }
  hostToastPaused = false;
  hostToastStartedAt = Date.now();
  hostToastTimer = window.setTimeout(hideHostToast, hostToastRemaining);
}

function resolveToastDuration(opts: MolisToastOptions): number {
  if (typeof opts.duration === "number" && Number.isFinite(opts.duration)) {
    return Math.min(30_000, Math.max(1200, opts.duration));
  }
  if (typeof opts.duration === "string" && opts.duration in TOAST_MS) {
    return TOAST_MS[opts.duration];
  }
  if (opts.tone === "error" || opts.action || opts.undo) {
    return TOAST_MS.long;
  }
  if (opts.tone === "warning") {
    return TOAST_MS.normal;
  }
  return TOAST_MS.short;
}

type RequestToastHost = {
  text?: (error: unknown, fallback?: string) => string;
  toast?: (target: HTMLElement, error: unknown, fallback?: string, options?: { ms?: number; steps?: MolisToastOptions["steps"]; onHide?: () => void }) => void;
  cancelToast?: (target: HTMLElement) => void;
};

function requestToastHost(): RequestToastHost | undefined {
  return (globalThis as { molisWorkRequest?: RequestToastHost }).molisWorkRequest;
}

function molisToast(message: unknown, options: boolean | MolisToastOptions = {}): void {
  const opts: MolisToastOptions = typeof options === "boolean"
    ? { tone: options ? "error" : "default" }
    : options;
  const node = ensureHostToast();
  const requestHost = requestToastHost();
  if (typeof message !== "string") {
    const fallback = opts.fallback ?? readLocaleText("common.confirm-box.action-failed", "Action failed");
    if (requestHost?.toast) {
      const spoken = requestHost.text ? requestHost.text(message, fallback) : fallback;
      if (!spoken) return;
      cancelHostToastTimer();
      node.hidden = false;
      requestHost.toast(node, message, fallback, {
        ms: resolveToastDuration({ ...opts, tone: opts.tone ?? "error" }),
        ...(opts.steps ? { steps: opts.steps } : {}),
        onHide: () => {
          if (hostToastOwned) node.hidden = true;
          node.classList.remove("is-error");
          delete node.dataset.mwState;
        },
      });
      // Keep the toast's own copy of the words out of screen-reader live-region playback so the failure is announced
      // once urgently via the page announcer, matching the string toast path below.
      const lead = node.firstChild;
      if (lead && lead.nodeType === 3) {
        const hiddenText = document.createElement("span");
        hiddenText.setAttribute("aria-hidden", "true");
        hiddenText.textContent = lead.textContent;
        lead.replaceWith(hiddenText);
      }
      announce(spoken, { urgent: true });
      return;
    }
    if (typeof message === "object" && message !== null && (message as { name?: unknown }).name === "AbortError") {
      return;
    }
    message = fallback;
  }
  requestHost?.cancelToast?.(node);
  const text = message as string;
  const actionSpec = opts.action ?? (opts.undo
    ? {
        label: opts.undoLabel ?? readLocaleText("common.control.undo", "Undo"),
        onClick: opts.undo,
      }
    : undefined);
  // A failure said here before (`molisWorkRequest.toast`) keeps a time of its own, which ends with it.
  node.dispatchEvent(new Event("molis:toast-taken"));
  // replaceChildren() tears down any previously focused action button without firing focusout;
  // passive toasts (pointer-events: none) also never receive pointerleave after replacing an interactive toast.
  hostToastFocusInside = false;
  if (!actionSpec) {
    hostToastPointerInside = false;
  }
  const keepPaused = Boolean(actionSpec) && hostToastPointerInside && node.classList.contains("is-visible");
  window.clearTimeout(hostToastTimer);
  hostToastTimer = 0;
  hostToastPaused = keepPaused;
  node.replaceChildren();
  const label = document.createElement("span");
  label.textContent = text;
  // The words are said once by the page's announcer, a failure urgently. The toast keeps the one role it was made with and its
  // own copy of the words stays out of the reading, so they are neither said twice nor said by a region that changed its role.
  label.setAttribute("aria-hidden", "true");
  node.append(label);
  hostToastLabel = label;
  const isError = opts.tone === "error";
  announce(text, { urgent: isError });
  node.classList.toggle("is-error", isError);
  if (opts.tone === "success") {
    node.dataset.mwState = "done";
  } else if (opts.tone === "error") {
    node.dataset.mwState = "failed";
  } else if (opts.tone === "warning") {
    node.dataset.mwState = "waiting";
  } else {
    delete node.dataset.mwState;
  }
  if (actionSpec) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mw-toast__action";
    btn.dataset.toastAction = "";
    btn.textContent = actionSpec.label;
    btn.addEventListener("click", () => {
      hideHostToast();
      actionSpec.onClick();
    }, { once: true });
    node.append(btn);
  }
  node.hidden = false;
  node.style.pointerEvents = actionSpec ? "auto" : "none";
  node.classList.add("is-visible");
  hostToastRemaining = resolveToastDuration(opts);
  hostToastStartedAt = Date.now();
  if (!keepPaused) {
    hostToastTimer = window.setTimeout(hideHostToast, hostToastRemaining);
  }
}

function molisAutosave(
  target: HTMLElement,
  save: () => Promise<unknown>,
  options: AutosaveOptions = {},
): AutosaveController {
  const debounceMs = options.debounceMs ?? 600;
  const delayMs = options.delayMs ?? 250;
  const savedHoldMs = options.savedHoldMs ?? 2200;
  let state: AutosaveState = "idle";
  let debounceTimer = 0;
  let savingTimer = 0;
  let savedTimer = 0;
  let disposed = false;
  let sequence = 0;

  const setState = (next: AutosaveState, error?: unknown) => {
    state = next;
    target.dataset.autosaveState = next;
    if (options.statusEl) {
      const text = options.labels?.[next] ?? "";
      options.statusEl.textContent = text;
      options.statusEl.dataset.autosaveState = next;
    }
    options.onStateChange?.(next, error);
  };

  const clearTimers = () => {
    window.clearTimeout(debounceTimer);
    window.clearTimeout(savingTimer);
    window.clearTimeout(savedTimer);
    debounceTimer = 0;
    savingTimer = 0;
    savedTimer = 0;
  };

  const runSave = async (): Promise<boolean> => {
    if (disposed) {
      return false;
    }
    clearTimers();
    sequence += 1;
    const current = sequence;
    savingTimer = window.setTimeout(() => {
      if (disposed || current !== sequence) {
        return;
      }
      setState("saving");
    }, delayMs);
    try {
      await save();
      if (disposed || current !== sequence) {
        return false;
      }
      window.clearTimeout(savingTimer);
      savingTimer = 0;
      setState("saved");
      savedTimer = window.setTimeout(() => {
        if (!disposed && current === sequence && state === "saved") {
          setState("idle");
        }
      }, savedHoldMs);
      return true;
    } catch (error) {
      if (disposed || current !== sequence) {
        return false;
      }
      window.clearTimeout(savingTimer);
      savingTimer = 0;
      setState("error", error);
      return false;
    }
  };

  setState("idle");

  return {
    get state() {
      return state;
    },
    markDirty() {
      if (disposed) {
        return;
      }
      sequence += 1;
      clearTimers();
      setState("dirty");
      debounceTimer = window.setTimeout(() => {
        void runSave();
      }, debounceMs);
    },
    flush() {
      return runSave();
    },
    retry() {
      return runSave();
    },
    dispose() {
      disposed = true;
      clearTimers();
    },
  };
}

async function molisOptimisticToggle(
  control: HTMLInputElement | HTMLButtonElement,
  work: (next: boolean) => Promise<unknown>,
  options: OptimisticToggleOptions = {},
): Promise<boolean> {
  const isCheckbox = control instanceof HTMLInputElement;
  const current = isCheckbox
    ? control.checked
    : control.getAttribute("aria-pressed") === "true";
  if (busyToggles.has(control)) {
    return current;
  }
  busyToggles.add(control);
  const previous = current;
  const next = !previous;
  const apply = (value: boolean) => {
    if (isCheckbox) {
      control.checked = value;
    } else {
      control.setAttribute("aria-pressed", String(value));
    }
  };
  apply(next);
  control.setAttribute("aria-busy", "true");
  try {
    await work(next);
    return next;
  } catch (error) {
    apply(previous);
    options.onRollback?.(error);
    molisToast(error, {
      tone: "error",
      fallback: options.errorMessage ?? readLocaleText("common.confirm-box.action-failed", "Action failed"),
    });
    return previous;
  } finally {
    busyToggles.delete(control);
    control.removeAttribute("aria-busy");
  }
}

function molisEnhanceDateInputs(root: ParentNode = document): void {
  const selector = 'input[type="date"][data-mw-date], input[type="time"][data-mw-time], input[type="datetime-local"][data-mw-date], input[type="month"][data-mw-date]';
  const inputs = root.querySelectorAll<HTMLInputElement>(selector);
  for (const input of inputs) {
    if (input.dataset.mwDateBound === "true") {
      continue;
    }
    input.dataset.mwDateBound = "true";
    input.classList.add("mw-input", "mw-date-input");
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        input.blur();
      }
    });
    if (!input.required && input.dataset.mwDateClear !== "false" && input.parentNode) {
      const wrap = document.createElement("span");
      wrap.className = "mw-date-wrap";
      input.parentNode.insertBefore(wrap, input);
      wrap.append(input);
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "mw-date-clear";
      clearBtn.dataset.mwDateClearButton = "";
      const clearLabel = readLocaleText("common.control.clear", "Clear");
      clearBtn.setAttribute("aria-label", clearLabel);
      clearBtn.title = clearLabel;
      clearBtn.textContent = "×";
      const syncClear = () => {
        clearBtn.hidden = input.disabled || input.readOnly || input.value === "";
      };
      syncClear();
      input.addEventListener("input", syncClear);
      input.addEventListener("change", syncClear);
      clearBtn.addEventListener("click", () => {
        if (input.disabled || input.readOnly) {
          return;
        }
        input.value = "";
        syncClear();
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.focus();
      });
      wrap.append(clearBtn);
    }
  }
}

function bindSliderProgress(): void {
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "range" || target.dataset.slot !== "slider") return;
    const min = Number(target.min || 0), max = Number(target.max || 100), span = max - min;
    target.style.setProperty("--slider-progress", `${span === 0 ? 0 : ((Number(target.value) - min) / span) * 100}%`);
    const output = target.closest(".mw-slider-field")?.querySelector("output");
    if (output) output.value = target.value;
  });
}

window.molisBusy ??= molisBusy;
window.molisToast ??= molisToast;
(globalThis as { __molisCancelHostToast?: (target?: unknown) => void }).__molisCancelHostToast = (target) => {
  if (!target || target === hostToastNode) cancelHostToastTimer();
};
installAnnouncer();
window.molisAutosave ??= molisAutosave;
window.molisOptimisticToggle ??= molisOptimisticToggle;
window.molisEnhanceDateInputs ??= molisEnhanceDateInputs;
bindSliderProgress();

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => molisEnhanceDateInputs(document), { once: true });
} else {
  molisEnhanceDateInputs(document);
}
