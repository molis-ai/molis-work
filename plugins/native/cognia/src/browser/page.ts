import { cogniaApi } from "./request.js";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CogniaApi, CogniaClientHost, Draft, Flow, Material, Preview, Receipt, Workspace } from "./types.js";

const uiText = globalThis.t;

/** The page's state and the few things every part of it needs. The parts (list, reader, dialog, actions) each own their DOM. */
export interface CogniaPage {
  readonly host: CogniaClientHost;
  readonly root: HTMLElement;
  readonly api: CogniaApi;
  readonly dialog: HTMLDialogElement;
  readonly form: HTMLFormElement;
  readonly content: HTMLElement;
  readonly submit: HTMLButtonElement;
  state: Workspace;
  selected: Set<string>;
  /** The material open in the reader. */
  cur: Material | null;
  preview: Preview | null;
  receipt: Receipt | null;
  draft: Draft | null;
  /** The question asked and its one-time key: the same ask sent again carries the same key until a draft comes back. */
  askAttempt?: { readonly fingerprint: string; readonly key: string } | null;
  flow: Flow;
  busy: boolean;
  /** True after the initial workspace list load succeeds at least once. */
  loaded: boolean;
  /** Counts the list loads; an answer that is not the latest is dropped. */
  seq: number;
  nextCursor: string | null;
  filterKey: string;
  fixedRevision?: string | number;
  /** A newer selection or a return to the list cancels the reader's pending request. */
  opening?: AbortController;
  timer: number | undefined;
  /** Runs after each read of the list paints the model: the resume prompt waiting for the model the settings just set up. */
  modelRead?: () => void;
  returnFocus: HTMLElement | null;
  listScroll: number;
  listFocus: HTMLElement | null;
}

export function cogniaPage(host: CogniaClientHost, root: HTMLElement): CogniaPage {
  const part = <T extends HTMLElement>(selector: string): T => {
    const node = root.querySelector<T>(selector);
    if (!node) throw new Error(`Cognia page is missing ${selector}`);
    return node;
  };
  return {
    host, root, api: cogniaApi(host),
    dialog: part<HTMLDialogElement>("[data-cognia-dialog]"), form: part<HTMLFormElement>("[data-cognia-form]"),
    content: part("[data-cognia-dialog-content]"), submit: part<HTMLButtonElement>("[data-cognia-submit]"),
    state: { materials: [], domains: [], sources: [], drafts: [], ai_available: false, ai_runtime: null, ai_unavailable_reason: null },
    selected: new Set(), cur: null, preview: null, receipt: null, draft: null, flow: "", busy: false, loaded: false, seq: 0, nextCursor: null, filterKey: "",
    timer: undefined, returnFocus: null, listScroll: 0, listFocus: null,
  };
}

/** A part of the page the server drew; the page cannot work without it. */
export function q<T extends HTMLElement = HTMLElement>(page: CogniaPage, selector: string): T {
  const node = page.root.querySelector<T>(selector);
  if (!node) throw new Error(`Cognia page is missing ${selector}`);
  return node;
}
export const maybe = (page: CogniaPage, selector: string): HTMLElement | null => page.root.querySelector<HTMLElement>(selector);

/** The words for a key, safe to put into markup. */
export const tx = (_page: CogniaPage, key: string): string => uiText(key);

export function notice(page: CogniaPage, message: string): void {
  const el = q(page, "[data-cognia-notice]");
  el.hidden = !message;
  const text = el.querySelector("span");
  if (text) text.textContent = message;
}
export function fail(page: CogniaPage, message: string, reply?: string): void {
  const el = q(page, "[data-cognia-error]");
  el.hidden = !message;
  el.textContent = message;
  if (reply !== undefined) {
    const original = document.createElement("span");
    original.textContent = reply;
    el.append(original);
    el.scrollTop = 0;
  }
}

/** A failure in the dialog as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
export function failure(page: CogniaPage, error: unknown, reply?: string, steps?: UiFailureSteps): void {
  const el = q(page, "[data-cognia-error]");
  el.hidden = false;
  molisWorkRequest.show(el, error, undefined, steps);
  if (reply !== undefined) {
    const original = document.createElement("span");
    original.textContent = reply;
    el.append(original);
    el.scrollTop = 0;
  }
}

/** The same in the page's notice, outside the dialog. */
export function noticeFailure(page: CogniaPage, error: unknown, steps?: UiFailureSteps): void {
  const el = q(page, "[data-cognia-notice]"), text = el.querySelector("span");
  el.hidden = false;
  if (text) molisWorkRequest.show(text, error, undefined, steps);
}

export const filterValue = (page: CogniaPage, name: "search" | "domain" | "source"): string => q<HTMLInputElement>(page, `[data-cognia-${name}]`).value;
