import { e, icon, type PlaceMode, placeMode, samePlaces, segments, spacesOf } from "./words.js";
import { say } from "./store.js";

/**
 * 哪里能用: everywhere, only in the personal space, or in the projects ticked. The one control for it, here and where a package is imported.
 * A press is the choice; with no project ticked nothing is chosen, and what is chosen already is not chosen again.
 */
export function spacesPicker(options: { value: readonly string[]; projects: ReadonlyArray<{ project_id: string; display_name: string }>; choose(spaces: string[]): void;
  /** Several projects are ticked before anything is done: the words of the button that does it. */
  confirm?: string; draft?: { ticked?: Set<string> } }): HTMLElement {
  const node = document.createElement("div");
  node.className = "memory-places";
  let chosen = options.value, mode: PlaceMode | "" = options.draft?.ticked ? "projects" : chosen.length ? placeMode(chosen) : "";
  const ticked = options.draft?.ticked ?? new Set(mode === "projects" ? chosen : []);
  // A project that is not in the list any more is said to be unavailable, never left out.
  const projects = [...options.projects, ...[...ticked].filter(id => !options.projects.some(one => one.project_id === id)).map(project_id => ({ project_id, display_name: say("common.text.unavailable") }))];
  const hint = () => mode === "projects" ? say(!projects.length ? "workbench.memory-page.where-no-project" : ticked.size ? "workbench.memory-page.where-one-copy" : "workbench.memory-page.where-tick")
    : mode === "personal" ? say("workbench.memory-page.where-personal-hint") : mode ? say("workbench.memory-page.where-everywhere-hint") : "";
  const paint = () => {
    node.innerHTML = segments(say("workbench.memory-page.where"), "place", [["everywhere", say("workbench.memory-page.where-everywhere")], ["personal", say("workbench.memory-page.where-personal")], ["projects", say("workbench.memory-page.where-projects")]], mode)
      + (mode === "projects" ? `<div class="memory-ticks" role="group" aria-label="${e(say("workbench.memory-page.where-projects"))}">${projects.map(one => `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" aria-pressed="${ticked.has(one.project_id)}" data-memory-tick="${e(one.project_id)}">${ticked.has(one.project_id) ? icon("check") : ""}<span>${e(one.display_name)}</span></button>`).join("")}</div>` : "")
      + (hint() ? `<p class="memory-hint">${e(hint())}</p>` : "")
      + (options.confirm && mode === "projects" && ticked.size ? `<button type="button" class="mw-btn mw-btn--primary mw-btn--sm" data-memory-confirm>${e(options.confirm)}</button>` : "");
  };
  node.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-memory-act='place'], [data-memory-tick], [data-memory-confirm]");
    if (!button) return;
    event.stopPropagation();
    if (button.hasAttribute("data-memory-confirm")) { options.choose([...ticked]); return; }
    const tick = button.dataset.memoryTick, arg = button.dataset.memoryArg as PlaceMode;
    if (tick) { if (!ticked.delete(tick)) ticked.add(tick); } else mode = arg;
    if (options.draft && mode === "projects") options.draft.ticked = ticked;
    paint();
    node.querySelector<HTMLElement>(tick ? `[data-memory-tick="${CSS.escape(tick)}"]` : `[data-memory-arg="${arg}"]`)?.focus();
    const next = mode && mode !== "projects" ? spacesOf(mode) : tick && !options.confirm ? [...ticked] : [];
    if (next.length && (options.confirm || !samePlaces(next, chosen))) options.choose(chosen = next);
  });
  paint();
  return node;
}
