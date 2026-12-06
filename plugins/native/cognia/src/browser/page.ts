import { cogniaApi } from "./request.js";
import type { CogniaApi, CogniaClientHost, Draft, DraftSummary, Flow, Material, Preview, Receipt, Workspace } from "./types.js";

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
  selected: Map<string, number>;
  filterKey: string;
  draftRows: readonly DraftSummary[];
  draftCursor: string | null;
  draftSeq: number;
  reading: { id: string; revision?: string | number } | null;
  /** The material open in the reader. */
  cur: Material | null;
  etag: string;
  preview: Preview | null;
  receipt: Receipt | null;
  draft: Draft | null;
  flow: Flow;
  busy: boolean;
  /** True after the initial workspace list load succeeds at least once. */
  loaded: boolean;
  /** Counts the list loads; an answer that is not the latest is dropped. */
  seq: number;
  /** Counts the materials opened; only the one opened last takes the reader. */
  opened: number;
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
    state: { items: [], next_cursor: null, domains: [], sources: [], ai_available: false, ai_runtime: null, ai_unavailable_reason: null },
    selected: new Map(), filterKey: "", draftRows: [], draftCursor: null, draftSeq: 0, reading: null, cur: null, etag: "", preview: null, receipt: null, draft: null, flow: "", busy: false, loaded: false, seq: 0, opened: 0,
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
export function fail(page: CogniaPage, message: string): void {
  const el = q(page, "[data-cognia-error]");
  el.hidden = !message;
  el.textContent = message;
}

export const filterValue = (page: CogniaPage, name: "search" | "domain" | "source"): string => q<HTMLInputElement>(page, `[data-cognia-${name}]`).value;
