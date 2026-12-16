import type { MemoryPair } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryApi } from "./api.js";
import type { MemoryState } from "./state.js";

/** One instance per settings root. Never share a selection, pending write or reader across pages. */
export interface MemoryPage {
  root: HTMLElement;
  state: MemoryState;
  api: MemoryApi;
  part: ReturnType<typeof memoryParts>;
  fail: (failure: unknown) => void;
  paint: () => void;
  paintPairs: (pairs: MemoryPair[]) => void;
  paintRetries: () => void;
}

type ButtonPart =
  | "reload"
  | "previous"
  | "next"
  | "selection-reset"
  | "add"
  | "clear"
  | "upkeep-run"
  | "export"
  | "pairs-read"
  | "preference-inherit";
type Part =
  | ButtonPart
  | "import"
  | "batch"
  | "list"
  | "batch-results"
  | "selected"
  | "error"
  | "title"
  | "intro"
  | "clear-title"
  | "clear-status"
  | "session-owner"
  | "summary"
  | "page-status"
  | "new"
  | "preference-source"
  | "retry-list"
  | "retries"
  | "candidates"
  | "candidates-section"
  | "changes"
  | "changes-section"
  | "pairs"
  | "pairs-section"
  | "upkeep";
type ElementFor<K> = K extends ButtonPart ? HTMLButtonElement : K extends "import" ? HTMLInputElement : HTMLElement;

export function memoryParts(root: HTMLElement) {
  return <K extends Part>(name: K) => root.querySelector<ElementFor<K>>("[data-memory-" + name + "]")!;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(text: string, variant = "mw-btn--ghost", label?: string) {
  const node = el("button", "mw-btn " + variant + " mw-btn--sm", text);
  node.type = "button";
  if (label) node.setAttribute("aria-label", label);
  return node;
}

const board = () => document.querySelector<HTMLElement>("[data-settings-toast], [data-toast]");
export const toast = (text: string) => {
  const box = board();
  if (!box) return;
  box.textContent = text;
  box.classList.remove("is-error");
  box.classList.add("is-visible");
  setTimeout(() => box.classList.remove("is-visible"), 2600);
};

export function showFailure(error: HTMLElement, failure: unknown) {
  molisWorkRequest.show(error, failure);
  error.hidden = false;
  const box = board();
  if (box) molisWorkRequest.toast(box, failure, undefined, { ms: 5000 });
}
