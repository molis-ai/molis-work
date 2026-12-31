import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openSide } from "./open.js";

/** Something with a name: whose it is (a plugin; none for the Assistant's own), what it is, and what it is called now. */
export interface NamedThing { readonly project_id: string | null; readonly by?: string; readonly kind: string; readonly id: string; readonly name: string }

/** The memory a thing's name goes by, while it still has the name it was given; undefined where it goes by none, or that cannot be read. */
export async function habitOf({ project_id, name, by, kind, id }: NamedThing, signal?: AbortSignal): Promise<string | undefined> {
  const { memory_ids } = await molisWorkRequest<{ memory_ids: string[] }>(`${project_id ? "/projects/" + encodeURIComponent(project_id) : ""}/api/memory/named?${new URLSearchParams({ ...(by ? { by } : {}), kind, id, name })}`, signal ? { signal } : {});
  return memory_ids[0];
}
/** 「参考了你的命名习惯」: where a name is being changed, what it went by, to look at. */
export function namedByHabit(memory_id: string, pressed?: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button"; button.className = "mw-btn mw-btn--ghost mw-btn--sm memory-named"; button.dataset.memoryNamed = memory_id;
  button.innerHTML = `<span>${escapeHtml(globalThis.t.text("workbench.memory-page.named-by"))}</span>`;
  // The field being written in keeps the keyboard until this is really pressed: leaving it would save, and take this away under the press.
  button.addEventListener("pointerdown", event => event.preventDefault());
  button.addEventListener("mousedown", event => event.preventDefault());
  button.addEventListener("click", () => { pressed?.(); openSide({ view: "one", id: memory_id }); });
  return button;
}
/** The same in a place of the shell's own, over one a plugin's page keeps. */
export async function mountNamed(place: HTMLElement, thing: NamedThing, signal: AbortSignal): Promise<void> {
  delete place.dataset.memoryNamedChecked;
  const memory_id = await habitOf(thing, signal).catch(() => undefined);
  if (signal.aborted) return;
  place.replaceChildren(...memory_id ? [namedByHabit(memory_id)] : []);
  place.dataset.memoryNamedChecked = memory_id ? "yes" : "none";
}
