import type { ComposerDraftAdapter, ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { composerDraft, composerDraftKey } from "../composer-rules.js";
import type { Composer, EditorSnapshot } from "./composer-state.js";

function owner(root: HTMLElement, options: ComposerOptions) {
  const { draft } = options;
  return !draft ? null : "adapter" in draft ? draft.adapter : composerDraftKey({
    project: document.body.dataset.projectId || "home",
    install: root.closest<HTMLElement>("[data-plugin-owner]")?.dataset.pluginOwner || document.body.dataset.pluginId || "workbench",
    entry: options.entry, conversation: draft.conversation,
  });
}

/** The same owner-derived platform draft for the first screen and the loaded composer. */
export function composerLocalDraft(root: HTMLElement, options: ComposerOptions) {
  const key = owner(root, options);
  return typeof key === "string" ? composerDraft(() => localStorage, key) : null;
}

export type Submitted = EditorSnapshot & { revision: number };
export type Kept = Pick<Composer, "heldDrafts" | "recovery" | "delivery" | "items" | "phase" | "failure" | "check" | "requestId"> & {
  revision: number; submitted?: Submitted; selection?: { text: string; range: EditorSnapshot["selection"] };
  current?: Composer; waitingFiles?: File[];
};
const roots = new WeakMap<HTMLElement, { local: Map<string, Kept>; owned: WeakMap<ComposerDraftAdapter, Kept> }>();

/** The loader owns the slot from the first edit. The lazy program receives
 * this exact slot. Files and selection never enter persistent storage. */
export function composerMemory(root: HTMLElement, options: ComposerOptions): Kept {
  let here = roots.get(root);
  if (!here) roots.set(root, here = { local: new Map(), owned: new WeakMap() });
  const key = owner(root, options);
  const prior = typeof key === "string" ? here.local.get(key) : key && here.owned.get(key);
  if (prior) return prior;
  const state: Kept = { delivery: "next-boundary", heldDrafts: [], items: [], phase: "", failure: "", check: null, requestId: "", revision: 0 };
  if (typeof key === "string") here.local.set(key, state);
  else if (key) here.owned.set(key, state);
  return state;
}
