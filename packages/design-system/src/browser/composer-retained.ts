import { letGo, type Composer, type EditorSnapshot } from "./composer-state.js";
import type { Kept, Submitted } from "./composer-storage.js";

export function retainComposer(c: Composer, state: Kept) {
  const pictures = (mount: Composer) => {
    for (const item of state.items) if (!item.thumb && item.file?.type.startsWith("image/") && (item.state === "attached" || mount.options.attachments?.pictures)) {
      item.thumb = URL.createObjectURL(item.file);
    }
  };
  state.current = c;
  pictures(c);
  // A send that failed while this draft was not mounted keeps its text here so returning restores it even if the draft was cleared.
  let recovered = false;
  if (state.recoveredText !== undefined) {
    const text = state.recoveredText;
    delete state.recoveredText;
    if (!c.field.value) {
      c.field.value = text;
      if (state.selection?.text === text) { c.field.setSelectionRange(...state.selection.range); state.selection = undefined; }
      window.molisFit?.(c.field);
      recovered = true;
    }
  }
  const retain = <Key extends keyof Kept>(name: Key) => Object.defineProperty(c, name, { get: () => state[name], set: (value: Kept[Key]) => { state[name] = value; } });
  for (const name of ["heldDrafts", "delivery", "items", "phase", "failure", "recovery", "check", "requestId"] as const) retain(name);
  return {
    recovered,
    current: () => state.current,
    submitted: () => state.submitted,
    restore(text: string) {
      if (state.selection?.text === text) c.field.setSelectionRange(...state.selection.range);
      state.selection = undefined;
    },
    recover(saved: EditorSnapshot) {
      state.items = saved.items; state.delivery = saved.delivery; state.requestId = saved.requestId;
      saved.restoreTarget?.();
      const current = state.current;
      if (!current) {
        state.recoveredText = saved.text;
        state.selection = { text: saved.text, range: saved.selection };
        return;
      }
      delete state.recoveredText;
      pictures(current);
      current.field.value = saved.text; current.field.setSelectionRange(...saved.selection);
      window.molisFit?.(current.field);
    },
    revision: () => state.revision,
    edit: () => { state.revision += 1; },
    save: () => { state.save?.(); },
    remember: (submitted?: Submitted) => { state.submitted = submitted; },
    release() {
      if (state.current !== c) return;
      state.current = undefined;
      delete state.save;
      // Blob URLs are scoped to the visible mount. A retained File can create
      // another on return without keeping a global URL for a closed view.
      const held = new Set([...state.items, ...(state.submitted?.items ?? []), ...state.heldDrafts.flatMap(saved => saved.items)]);
      if (!c.options.draft) {
        state.submitted = undefined;
        letGo([...held]);
        return;
      }
      for (const item of held) if (item.thumb) { URL.revokeObjectURL(item.thumb); delete item.thumb; }
      const { value, selectionStart, selectionEnd, selectionDirection } = c.field;
      state.selection = value ? { text: value, range: [selectionStart, selectionEnd, selectionDirection] } : undefined;
      for (const item of held) if (item.state === "reading") Object.assign(item, { state: "failed", retry: true, reason: c.fill(c.labels.retryFile, { name: item.title }) });
    },
  };
}
export type ComposerRetained = ReturnType<typeof retainComposer>;
