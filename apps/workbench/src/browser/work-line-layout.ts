/**
 * How the work line and the task panel sit (specs/work-line §4.1, §4.5, §4.9, §4.10; rules in styles/work-line.ts), in one
 * place for the component board's frame and the product's line: which row gives up its note, and where the task float stands. Call it after each draw of a line or a dialog under `root`; it keeps itself right when sizes change.
 * It reads no data and changes no state but scroll positions, a count, and the attributes and properties the sheet reads.
 */
/** The narrowest a float is drawn: a task card's facts and a conversation's input need this much. */
const FLOAT_MIN = 320;
/** A capsule that cannot hold its name whole drops its note first: the name and the state word say more. */
function fitEvents(scope: ParentNode): void {
  const events = [...scope.querySelectorAll<HTMLElement>(".work-event")]
    .flatMap((event) => { const name = event.querySelector<HTMLElement>(".work-event-name"); return name && event.querySelector(".work-event-note") ? [{ event, name }] : []; });
  // Every write, then every read, then every write: one layout for the lot.
  for (const { event } of events) event.removeAttribute("data-tight");
  const tight = events.map(({ name }) => name.scrollWidth > name.clientWidth + 1);
  events.forEach(({ event }, index) => event.toggleAttribute("data-tight", tight[index]));
}

/**
 * A task's card and a sub-agent's conversation take the information column's place (specs/work-line §2「后台任务在哪看」,
 * decision 49): over the column while the conversation is open. A column narrower than the float needs lets the float grow
 * leftwards from its right edge. A dialog with no information column (Home's Assistant) keeps the
 * float beside it, top edges level, or over its right side where there is no room. The sheet places it from these properties;
 * on a phone the sheet makes it a layer that stands clear of the line (`--line-clear`) and ignores the others. It stops
 * watching once the float is gone from the page.
 */
export function installTaskFloatLayout(float: HTMLElement): () => void {
  if (installed.has(float)) return () => {};
  const dialog = document.getElementById(float.dataset.workTaskFloat ?? "");
  if (!dialog) return () => {};
  installed.add(float);
  // A fixed box is placed in the viewport, or in the nearest ancestor that says it frames it (the component board's stage).
  const frame = float.closest<HTMLElement>("[data-work-float-frame]");
  // The line may be drawn after the dialog: it is looked up at each placing, and watched once found.
  let line: HTMLElement | null = null;
  const watch = new ResizeObserver(() => place());
  const stop = () => { watch.disconnect(); changed.disconnect(); window.removeEventListener("resize", place); installed.delete(float); };
  const place = (): void => {
    if (!float.isConnected || !dialog.isConnected) { stop(); return; }
    const found = (frame ?? document).querySelector<HTMLElement>(".work-line[data-work-line], .arrival-bar[data-dock]");
    if (found !== line) { if (line) watch.unobserve(line); line = found; if (line) watch.observe(line); }
    const within = frame?.getBoundingClientRect() ?? new DOMRect(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight);
    const shut = dialog.hidden, box = (shut ? dialog.parentElement ?? dialog : dialog).getBoundingClientRect(), panel = float.getBoundingClientRect();
    const column = shut ? null : dialog.querySelector<HTMLElement>("[data-assistant-side]");
    // In the column the float stands under its tabs, inside its 12px margin: the tabs stay in reach while a task is open.
    const tabs = column?.offsetWidth ? column.querySelector<HTMLElement>("[data-info-tabs]") : null, whole = column?.offsetWidth ? column.getBoundingClientRect() : null;
    const under = whole && tabs?.offsetHeight ? tabs.getBoundingClientRect().bottom + 8 : 0;
    const at = whole ? under ? new DOMRect(whole.left + 12, under, whole.width - 24, Math.max(120, whole.bottom - 12 - under)) : whole : null;
    if (at) {
      const width = Math.min(Math.max(at.width, FLOAT_MIN), within.width - 20);
      float.style.setProperty("--col-left", `${Math.max(10, at.right - width - within.left)}px`);
      float.style.setProperty("--col-width", `${width}px`);
      float.style.setProperty("--col-top", `${at.top - within.top}px`);
      float.style.setProperty("--col-height", `${at.height}px`);
      float.style.setProperty("--col-bottom", `${within.bottom - at.top + 12}px`);
    }
    // With no column to stand in: closed, above the input with its right edge on the composer's (WLN-35); open, beside the dialog or over its right side.
    float.dataset.place = at ? "column" : shut ? "closed" : within.right - box.right >= (panel.width || 340) + 12 ? "beside" : "over";
    float.style.setProperty("--dialog-top", `${box.top - within.top}px`);
    float.style.setProperty("--dialog-right", `${box.right - within.left}px`);
    float.style.setProperty("--dialog-inset", `${within.right - box.right + 8}px`);
    // Over the dialog the panel ends inside it: what is at its foot (reconnecting, when the connection is lost) stays in reach.
    float.style.setProperty("--dialog-room", `${Math.max(160, box.height - 60)}px`);
    // On a phone the panel is a layer above the line: it never lies over the track or the composer (WLN-18).
    float.style.setProperty("--line-clear", `${line ? Math.max(0, within.bottom - line.getBoundingClientRect().top) : 0}px`);
  };
  const changed = new MutationObserver(place);
  place();
  watch.observe(dialog); watch.observe(float); watch.observe(frame ?? document.documentElement);
  changed.observe(dialog, { attributes: true, attributeFilter: ["hidden", "data-max", "data-side"] });
  // The viewport growing taller or shorter moves a dialog fixed to its bottom without resizing anything watched.
  window.addEventListener("resize", place, { passive: true });
  return stop;
}

const installed = new WeakSet<Element>();

export function installWorkLineLayout(root: ParentNode = document): void {
  fitEvents(root);
  for (const node of root.querySelectorAll<HTMLElement>("[data-work-task-float]")) installTaskFloatLayout(node);
}
