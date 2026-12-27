import type {
  PlacedObject,
  PlacementDescription,
  PlacementOpen,
  PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PlacementHost } from "./ports.js";

export type PlacementFollowUp = { label: string; primary?: boolean; run(): void };

export interface PlacementCtx {
  host: PlacementHost;
  t: PlacementHost["translate"];
  route: PlacementHost["route"];
  here(): string | null;
  title(): string;
  api<T = unknown>(path: string, body?: unknown, page?: string | null, signal?: AbortSignal): Promise<T>;
  spaces(): Promise<PlacementSpaceView[]>;
  clearSpaces(): void;
  desc(object: PlacedObject, fresh: boolean, page?: string, current?: () => boolean): Promise<PlacementDescription>;
  dirty(): void;
  draw(): void;
  open(open: PlacementOpen, title?: string): void;
  card(
    title: string,
    detail: unknown,
    actions: PlacementFollowUp[] | null,
    tone: string,
    onDismiss?: () => void,
  ): HTMLElement;
  pub(view: PlacementDescription): (() => void) | null;
  hasKind(kind: string): boolean;
  panel(): { el: HTMLElement | null; anchor: HTMLElement | null };
  openPanel(bar: HTMLElement, object: PlacedObject): Promise<void>;
  painted: WeakMap<HTMLElement, { signature: string; page: string | undefined }>;
  follow(view?: PlacementDescription | null): PlacementFollowUp[];
  use(view?: PlacementDescription): Promise<void>;
  move(view: PlacementDescription, mode: "move" | "copy"): Promise<void>;
  bind(view?: PlacementDescription): Promise<void>;
  addIn(targetId: string, targetKind: string): Promise<void>;
  create(
    station: string,
    kind: string,
    attachTo: { kind: string; id: string },
  ): Promise<{ kind: string; id: string; title: string; targetKind: string; targetId: string } | null>;
  mats(container?: ParentNode): void;
  rel(attempt?: number): Promise<void>;
}

export function domNode<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const value = document.createElement(tag);
  if (text !== undefined && text !== null) value.textContent = text;
  if (className) value.className = className;
  return value;
}

// A name that may be long: the row shortens it on screen only, and hovering shows it whole.
export function titledNode<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const value = domNode(tag, text);
  value.title = text || "";
  return value;
}

export function ghostButton(text: string) {
  const value = domNode("button", text, "mw-btn mw-btn--ghost mw-btn--sm");
  value.type = "button";
  return value;
}

export function namedVerb(readText: PlacementHost["translate"], verb: string, title?: string) {
  return title ? readText("workbench.placement.verb-title", { verb, title }) : verb;
}

/**
 * Closing the dialog while `run` works aborts `signal`. Work that stops for it says no more. Work that goes on, or was done already, tells
 * how it went with its own card, or with an error card (`failed`) once the dialog can no longer say so.
 */
export function openPlacementDialog(
  c: PlacementCtx,
  title: string,
  lede: string,
  body: HTMLElement[],
  confirm: string,
  run: (data: FormData, signal: AbortSignal) => void | Promise<void>,
  failed = c.t("workbench.placement.couldn-t-do-that-right-now"),
) {
  const lifetime = new AbortController();
  const { el: panel, anchor: lastPanelAnchor } = c.panel();
  const active =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
  const opener = active && !panel?.contains(active) ? active : lastPanelAnchor;
  const shell = domNode("dialog", undefined, "mw-dialog placement-dialog");
  const form = domNode("form", undefined, "placement-dialog-form");
  form.method = "dialog";
  const header = domNode("header", undefined, "placement-dialog-head");
  header.append(domNode("h2", title));
  if (lede) header.append(domNode("p", lede));
  const content = domNode("div", undefined, "placement-dialog-body");
  content.append(...body);
  const error = domNode("p", "", "placement-dialog-error");
  error.setAttribute("role", "alert");
  const footer = domNode("footer", undefined, "placement-dialog-foot");
  const cancel = domNode("button", c.t("common.control.cancel"), "mw-btn mw-btn--secondary");
  cancel.type = "button";
  cancel.onclick = () => shell.close();
  const ok = domNode("button", confirm, "mw-btn mw-btn--primary");
  ok.type = "submit";
  ok.dataset.placementConfirm = "";
  footer.append(cancel, ok);
  form.append(header, content, error, footer);
  shell.append(form);
  document.body.append(shell);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    ok.disabled = true;
    error.textContent = "";
    try {
      await run(new FormData(form), lifetime.signal);
      shell.close();
    } catch (failure) {
      if (!shell.open) {
        if (!isAbort(failure) && (failure as { code?: unknown } | null)?.code !== "actions.cancelled") c.card(failed, failure, [], "error");
        return;
      }
      molisWorkRequest.show(error, failure);
      ok.disabled = false;
    }
  });
  shell.addEventListener("close", () => {
    lifetime.abort();
    shell.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });
  shell.showModal();
  return shell;
}

// A place that went away while the dialog was open leaves the choices, so it cannot be picked again; the error still shows.
export async function dropGoneSpace(c: PlacementCtx, name: string, error: unknown): Promise<never> {
  c.clearSpaces();
  try {
    const now = new Set((await c.spaces()).map((space) => space.project_id));
    const inputs = [
      ...document.querySelectorAll<HTMLInputElement>('dialog.placement-dialog input[name="' + name + '"]'),
    ];
    inputs.forEach((input) => {
      if (!now.has(input.value)) input.closest<HTMLElement>(".placement-choice")?.remove();
    });
    const left = inputs.filter((input) => input.isConnected);
    if (left.length && !left.some((input) => input.checked)) left[0].checked = true;
  } catch {
    /* Preserve original error even if stale-option cleanup fails. */
  }
  throw error;
}

export function choiceRow(name: string, value: string, title: string, detail: string, checked: boolean) {
  const label = domNode("label", undefined, "placement-choice");
  const input = domNode("input");
  input.type = "radio";
  input.name = name;
  input.value = value;
  input.checked = !!checked;
  const text = domNode("span");
  text.append(titledNode("strong", title));
  if (detail) text.append(titledNode("small", detail));
  label.append(input, text);
  return label;
}

// A target takes an input one of two ways (specs/artifact-positioning 五.1, one entry): following the object as it changes, or
// a version fixed now in the 成果库. A version that is already in the 成果库 is fixed by nature.
export function inputModeFieldset(readText: PlacementHost["translate"]) {
  const set = domNode("fieldset", undefined, "placement-linked-mode");
  set.append(
    domNode("legend", readText("workbench.placement.which-version-target-uses")),
    choiceRow(
      "mode",
      "live",
      readText("workbench.placement.follow-original"),
      readText("workbench.placement.target-sees-now"),
      true,
    ),
    choiceRow(
      "mode",
      "fixed",
      readText("workbench.placement.fix-version"),
      readText("workbench.placement.save-version-now-later-edits-original-don-t"),
      false,
    ),
  );
  return set;
}
