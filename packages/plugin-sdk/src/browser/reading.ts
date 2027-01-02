/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

/**
 * What a page does with the parts of a turn (`ui/reading.ts`): draw them again without disturbing the person, and open a change in place.
 * Scrolling belongs to `molisFollow`, a citation's preview and the way back from it to `sourcePreviews`. Neither is done again here.
 */

/** Keep the model's reply intact, including bound sources and code controls. Repainting a receipt leaves the person's disclosure choice alone. */
export function setOriginalReply(reply: HTMLElement, label?: string): void {
  const fold = reply.querySelector<HTMLDetailsElement>(":scope > details[data-reading-original]");
  if (fold) {
    if (!label) fold.replaceWith(...Array.from(fold.childNodes).slice(1));
    else if (fold.firstChild?.textContent !== label) fold.firstChild!.textContent = label;
    return;
  }
  if (!label || !reply.hasChildNodes()) return;
  const doc = reply.ownerDocument, details = doc.createElement("details"), summary = doc.createElement("summary");
  details.className = "mw-disclosure";
  details.dataset.readingOriginal = "";
  summary.textContent = label;
  details.append(summary, ...reply.childNodes);
  reply.append(details);
}

export interface TakingBack {
  /** The page's own client, as its host gives it. */
  readonly host: Pick<import("@molis-ai/molis-work-contracts/platform/ui").UiPluginClientHost, "invokeAction">;
  /** The runtime session of the conversation on show; null while there is none. */
  session(): { readonly runtime_id: string; readonly session_id: string } | null;
  /** It was taken back, or was not and says so at its row now: the conversation is read again. */
  settled(): void;
  /** What the person is told of one that could not be asked. */
  failed(error: unknown): void;
}

/** 「撤销」 under an answer (`ReadingStep.undos`): the platform undoes that one change as the person's own act. The page keeps nothing of it. */
export function bindTakeBack(root: HTMLElement, { host, session, settled, failed }: TakingBack): { dispose(): void } {
  const lifetime = new AbortController();
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-agent-undo]"), at = session();
    if (!button || !at || !root.contains(button) || button.getAttribute("aria-busy") === "true") return;
    button.setAttribute("aria-busy", "true");
    const { agentUndo: undo_id, agentUndoRun: run_id } = button.dataset;
    void host.invokeAction({ capability_id: "agent.conversation.undo" }, { session: at, run: { session_id: at.session_id, run_id }, undo_id })
      .catch((error: unknown) => { if (!lifetime.signal.aborted) failed(error); })
      .finally(() => { button.removeAttribute("aria-busy"); if (!lifetime.signal.aborted) settled(); });
  }, { signal: lifetime.signal });
  return { dispose() { lifetime.abort(); } };
}

/** What each target was last drawn from, and the first node that stood there then. A repaint applies the difference between two drawings, never the drawing itself. */
const drawnFrom = new WeakMap<Element, { readonly drawing: Element; readonly first: Node | null }>();

const keyOf = (node: Node, seen: Map<string, number>): string => {
  const element = node.nodeType === 1 ? node as HTMLElement : null;
  // An opened change and its button are known by what they show (`id`, `aria-controls`): another version of it is another change, closed and not read.
  const name = element ? element.dataset.readingKey ?? (element.id || element.getAttribute("aria-controls") || `${element.localName}.${element.getAttribute("class") ?? ""}`) : `#${node.nodeType}`;
  const count = seen.get(name) ?? 0;
  seen.set(name, count + 1);
  return `${name}\u0000${count}`;
};
const keyed = (parent: Element): Array<[string, Node]> => { const seen = new Map<string, number>(); return [...parent.childNodes].map(node => [keyOf(node, seen), node]); };

function patch(live: Element, before: Element, next: Element): void {
  for (const { name } of [...before.attributes]) if (!next.hasAttribute(name)) live.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (before.getAttribute(name) !== value) live.setAttribute(name, value);
  if (before.innerHTML === next.innerHTML) return;
  const olds = keyed(before), lives = [...live.childNodes];
  // Something else drew inside this one (a mounted ring): it cannot be matched piece by piece, so what changed replaces it.
  if (lives.length !== olds.length) { live.replaceChildren(...[...next.childNodes].map(node => node.cloneNode(true))); return; }
  const nexts = keyed(next), wanted = new Map(nexts), known = new Map<string, { node: Node; live: ChildNode }>();
  // What is gone leaves first: then nothing that stays has to move past it.
  olds.forEach(([key, node], at) => { if (wanted.get(key)?.nodeName === node.nodeName) known.set(key, { node, live: lives[at]! }); else lives[at]!.remove(); });
  let place: ChildNode | null = live.firstChild;
  for (const [key, node] of nexts) {
    const held = known.get(key);
    let mine: ChildNode;
    if (held) {
      mine = held.live;
      if (!held.node.isEqualNode(node)) {
        // A glyph or a ring is one thing: its client moves it by itself, so another state is another ring.
        if (node.nodeName.toLowerCase() === "svg") { const fresh = node.cloneNode(true) as ChildNode; if (mine === place) place = fresh; mine.replaceWith(fresh); mine = fresh; }
        else if (node.nodeType === 1) patch(mine as Element, held.node as Element, node as Element);
        else mine.nodeValue = node.nodeValue;
      }
    } else mine = node.cloneNode(true) as ChildNode;
    // Moving a node takes the focus and the selection out of it, so one already in its place is left there.
    if (mine === place) place = place.nextSibling;
    else live.insertBefore(mine, place);
  }
}

const CONTROL = "button:not(:disabled), summary, a[href]";

/**
 * Draws `markup` in `target`. The first time as it is; after that only what differs from the last drawing is touched, by key
 * (`data-reading-key`) and then by kind. A line the person opened stays open, a change they are reading stays, and text they selected in a
 * part that did not change stays selected, whatever comes or goes around it. When the control in hand is gone, the focus goes to the part
 * it was in, or to `target` (its parent when nothing is drawn there now).
 */
export function paintReading(target: HTMLElement, markup: string): boolean {
  const document = target.ownerDocument, next = document.createElement("div");
  next.innerHTML = markup;
  const last = drawnFrom.get(target), ours = last && last.first === target.firstChild;
  if (ours && last.drawing.isEqualNode(next)) return false;
  const held = target.contains(document.activeElement) && document.activeElement !== target ? document.activeElement as HTMLElement : null;
  const part = held?.closest<HTMLElement>("[data-reading-key]");
  // The target's own attributes are the page's; only what is inside it was drawn here. All of it the first time, or when the page has put
  // something else there since, or emptied it.
  if (ours) patch(target, last.drawing, next); else target.replaceChildren(...[...next.childNodes].map(node => node.cloneNode(true)));
  drawnFrom.set(target, { drawing: next, first: target.firstChild });
  if (!held || document.activeElement === held) return true;
  // Still there, but it changed places: moving a node takes the focus out of it.
  if (held.isConnected) held.focus({ preventScroll: true });
  if (document.activeElement === held) return true;
  // A step has one key wherever it is said: the same kind of part first (the strip that was pressed), never one folded away.
  const all = part ? [...target.querySelectorAll<HTMLElement>("[data-reading-key]")].filter(node => node.dataset.readingKey === part.dataset.readingKey && node.checkVisibility()) : [];
  const now = all.find(node => node.className === part!.className) ?? all[0], place = now ?? (target.checkVisibility() ? target : target.parentElement ?? target);
  const controls = !now ? [] : [...now.querySelectorAll<HTMLElement>(CONTROL)], control = controls.find(node => node.className === held.className) ?? controls[0];
  if (control) control.focus({ preventScroll: true });
  else { place.tabIndex = -1; place.focus({ preventScroll: true }); }
  return true;
}

export interface ReadingChanges {
  /** The markup of what changed, from the owner that keeps it: the platform's comparison, already escaped. `button` is the one that was pressed. */
  read(id: string, signal: AbortSignal, button: HTMLElement): Promise<string>;
  /** What the button says is its row's own (`changes.label`, `changes.closeLabel`). */
  readonly words: { readonly loading: string;
    /** Its owner has nothing to show for it. */
    readonly empty: string };
  /** The person is about to read something here: the page lets go of the end of the conversation. */
  opening?(button: HTMLElement): void;
}

/**
 * What is behind a row or a word of a turn (`data-made-changes`) opens under it and leaves the focus on what was pressed. Read once; a read that failed
 * says so there with a way to read it again, as the next press does. Of the words of one line only one stands open. Without `changes` everything is there already.
 */
export function bindReadingChanges(root: HTMLElement, changes?: ReadingChanges): { dispose(): void } {
  const lifetime = new AbortController(), reads = new Map<Element, AbortController>();
  const label = (button: HTMLElement, open: boolean) => { const slot = button.querySelector("[data-slot=button-label]"); if (slot) slot.textContent = (open ? button.dataset.closeLabel : button.dataset.openLabel) ?? ""; };
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-made-changes]");
    if (!button || !root.contains(button)) return;
    const region = root.querySelector<HTMLElement>(`#${CSS.escape(button.getAttribute("aria-controls") ?? "")}`);
    if (!region) return;
    const show = (open: boolean) => { button.setAttribute("aria-expanded", String(open)); label(button, open); };
    const open = button.getAttribute("aria-expanded") !== "true";
    if (open) changes?.opening?.(button);
    if (open && button.dataset.oneAtATime !== undefined) for (const other of button.parentElement!.querySelectorAll<HTMLElement>(":scope > [data-made-changes][aria-expanded=true]")) other.click();
    region.hidden = !open;
    show(open);
    if (open) region.querySelector<HTMLElement>("[data-opens-along][aria-expanded=false]")?.click();
    if (!open) { reads.get(region)?.abort(); reads.delete(region); return; }
    if (!changes || region.childNodes.length && region.dataset.failed === undefined) return;
    const read = new AbortController(), signal = AbortSignal.any([lifetime.signal, read.signal]);
    reads.set(region, read);
    delete region.dataset.failed;
    region.setAttribute("aria-busy", "true");
    // One line that is announced, from the wait to what came of it; the changes themselves are not read out.
    const line = region.ownerDocument.createElement("span");
    line.setAttribute("role", "status");
    line.textContent = changes.words.loading;
    region.replaceChildren(line);
    const done = (write: () => void) => { if (signal.aborted) return; reads.delete(region); region.removeAttribute("aria-busy"); write(); };
    void changes.read(button.dataset.madeChanges!, signal, button).then(html => done(() => { if (html.trim()) region.innerHTML = html; else line.textContent = changes.words.empty; }),
      (error: unknown) => done(() => { region.dataset.failed = ""; show(false); molisWorkRequest.show(line, error, undefined, { read_again() { button.focus({ preventScroll: true }); button.click(); } }); }));
    signal.addEventListener("abort", () => { if (region.getAttribute("aria-busy")) { region.removeAttribute("aria-busy"); region.replaceChildren(); } }, { once: true });
  }, { signal: lifetime.signal });
  return { dispose() { lifetime.abort(); reads.clear(); } };
}

/**
 * Puts a record that is drawn whole (`renderStepWork`) in its place: what the person had opened of it is open again, and the control they were on in hand. `of`: whose record it is; for another
 * one, what opens together with it does (`along`).
 */
export function putRecord(place: HTMLElement, html: string, of: string): void {
  const open = new Set(Array.from(place.querySelectorAll<HTMLElement>("[data-made-changes][aria-expanded=true]"), button => button.dataset.madeChanges)), fresh = place.dataset.recordOf !== of;
  const held = place.contains(document.activeElement) ? document.activeElement : null;
  // Nothing drawn yet: what comes first is still to be opened with it.
  if (html) place.dataset.recordOf = of;
  place.innerHTML = html;
  for (const button of place.querySelectorAll<HTMLElement>("[data-made-changes]")) if (fresh ? button.dataset.opensAlong !== undefined : open.has(button.dataset.madeChanges)) button.click();
  // What they were on can be in what was open.
  if (held && !fresh) Array.from(place.querySelectorAll<HTMLElement>(CONTROL)).find(control => control.className === held.className && control.textContent === held.textContent)?.focus({ preventScroll: true });
}
