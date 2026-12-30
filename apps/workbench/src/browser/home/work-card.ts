import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceBlockRequest, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeFiguresAnswer } from "@molis-ai/molis-work-design-system";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { escapeHtml as e, icon, renderButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blockSubject, figureBody, variantOf } from "./cells.js";

// A card of several things (decision 132), the same in the conversation it was made in and on the home it was kept on: what each thing is
// called and how it stands is read from its owner each time, and what can be done about it is its owner's own action. The person changes what
// is on it and in which order; the card itself writes no values and knows no plugin.

export type WorkCardThing = ({ kind: "object"; subject: ActionSubject } | { kind: "figure"; plugin_id: string; block_id: string; subject?: ActionSubject }
  | { kind: "action"; id: string; title: string; summary: string }) & { off?: boolean };
type Action = Extract<WorkCardThing, { kind: "action" }>;
export interface WorkCardData { title?: string; said?: string; things: readonly WorkCardThing[] }
/** The things in their new order, each by the place it had in `things`. */
export type WorkCardOrder = { place: number; off: boolean }[];

export interface WorkCardPort {
  /** An object in one line, as its owner has it now; `null` when it cannot be seen here (any more). */
  row(subject: ActionSubject): Promise<string | null>;
  look(subject: ActionSubject, trigger: HTMLElement): void;
  /** Opens what a picture or a line of figures stands for, on its own page. */
  open?(subject: ActionSubject): void;
  figures(asked: { id: string; block: SurfaceBlockRequest }[], signal: AbortSignal): Promise<HomeFiguresAnswer>;
  /** An address of the Host in the space the card is about. */
  address(path: string): string;
  /** How an action stands: `shown` keeps what it says in view, `note` stands in place of the way in once there is none, or beside it when it can be done `again`. */
  stands(action: Action): { shown: boolean; note?: string; again?: boolean };
  /** Draws what an action would do, or did, where it is open. The same node while the action stays on the card. */
  draw(action: Action, place: HTMLElement): void;
  /** The person folded it: what could not be read or is not known to be done is looked at anew when it is opened again. */
  closed?(action: Action): void;
  arrange(order: WorkCardOrder): Promise<void>;
  failed(error: unknown): void;
  /** Keeping it on the home, where it is not there yet; absent on the home itself. */
  keep?: { kept(): boolean; keep(): Promise<void>; go(): Promise<void> };
}

const word = (key: string): string => say.text({ owner: "workbench", key });
type Icon = Parameters<typeof icon>[0];
const act = (label: string, name: string, options: { glyph?: Icon; only?: boolean; disabled?: boolean; variant?: "ghost" | "secondary"; expanded?: boolean } = {}) =>
  renderButton({ label, variant: options.variant ?? "ghost", size: "sm", ...(options.glyph ? { icon: options.glyph } : {}), ...(options.only ? { iconOnly: true } : {}), ...(options.disabled ? { disabled: true } : {}),
    attrs: { "data-work-card-act": name, ...(options.expanded === undefined ? {} : { "aria-expanded": String(options.expanded) }) } });

type Placed = WorkCardThing & { key: string; place: number };
/** A thing keeps its key when it is moved, so what stands on the page for it, and what is half written there, moves with it. */
function placed(things: readonly WorkCardThing[]): Placed[] {
  const met = new Map<string, number>();
  return things.map((thing, place) => {
    const name = JSON.stringify(thing.kind === "object" ? [thing.kind, thing.subject.kind, thing.subject.id] : thing.kind === "figure" ? [thing.kind, thing.plugin_id, thing.block_id, thing.subject?.id] : [thing.kind, thing.id]);
    const again = met.get(name) ?? 0; met.set(name, again + 1);
    return { ...thing, key: `${name}${again}`, place };
  });
}

export function mountWorkCard(root: HTMLElement, port: WorkCardPort) {
  const doc = root.ownerDocument, life = new AbortController(), shown = new Map<string, string>(), names = new Map<string, string>(), open = new Set<string>(), nodes = new Map<string, HTMLElement>(), drawn = new WeakMap<Element, string>();
  const part = (name: string) => { const node = doc.createElement("div"); node.className = name; return node; };
  const heading = part("work-card__head"), list = part("work-card__list"), written = part("work-card__text"), foot = part("work-card__foot");
  root.classList.add("work-card"); root.replaceChildren(heading, list, written, foot);
  const asked = new Set<string>(), answers = new Map<string, SurfaceBlockResult>();
  let title = "", said = "", things: Placed[] = [], changing = false, text = false, busy = false, readAt: string | null = null, reading: AbortController | undefined;

  /** Only what differs is drawn again: a control under the person's hand keeps the focus. */
  const put = (node: Element, html: string) => { if (drawn.get(node) === html) return false; drawn.set(node, html); node.innerHTML = html; return true; };
  const quiet = (key: string) => `<p class="work-card__quiet">${e(word(key))}</p>`;
  const nameOf = (thing: Placed) => thing.kind === "action" ? thing.title : names.get(thing.key) || word("workbench.work-card.thing");

  function nameIn(html: string) { const made = doc.createElement("template"); made.innerHTML = html; return made.content.querySelector(".mw-presentation__row-title, .mw-block__title")?.textContent?.trim() ?? ""; }

  function itemOf(thing: Placed) {
    let node = nodes.get(thing.key);
    if (!node) {
      node = part("work-card__item"); node.dataset.kind = thing.kind;
      node.append(part("work-card__thing"), part("work-card__acts"), part("work-card__do")); nodes.set(thing.key, node);
    }
    return node;
  }
  function paintItem(thing: Placed, first: boolean, only: boolean) {
    const node = itemOf(thing), [body, acts, doing] = node.children as unknown as [HTMLElement, HTMLElement, HTMLElement];
    let way = "";
    if (thing.kind === "action") {
      const { shown: stays, note, again } = port.stands(thing), wayIn = !stays && (!note || again), opened = !changing && (stays || wayIn && open.has(thing.key));
      put(body, `${icon("sparkles")}<div><b>${e(thing.title)}</b><span>${e(note ?? thing.summary)}</span></div>`);
      if (wayIn) way = act(word(opened ? "workbench.work-card.close" : "workbench.work-card.see"), `see:${thing.key}`, { variant: "secondary", expanded: opened });
      doing.hidden = !opened;
      if (opened) port.draw(thing, doing);
    } else {
      doing.hidden = true;
      if (put(body, shown.get(thing.key) ?? quiet("workbench.home.word.reading"))) for (const name of body.querySelectorAll(".mw-presentation__row-title")) { name.setAttribute("role", "button"); name.setAttribute("aria-haspopup", "dialog"); }
    }
    put(acts, changing ? act(word("workbench.work-card.up"), `up:${thing.key}`, { glyph: "chevron-up", only: true, disabled: busy || first })
      + act(word("workbench.work-card.off"), `off:${thing.key}`, { glyph: "x", only: true, disabled: busy || only }) : way);
    return node;
  }
  /** The card in words, without its buttons: to read through, or to copy. */
  function lineOf(node: HTMLElement) {
    const copy = node.firstElementChild!.cloneNode(true) as HTMLElement, parts: string[] = [];
    for (const drawing of copy.querySelectorAll("svg, [hidden], .mw-presentation__owner")) drawing.remove();
    const walk = (from: Node) => { for (const child of from.childNodes) if (child.nodeType === Node.TEXT_NODE) { const words = child.textContent!.trim(); if (words) parts.push(words); } else walk(child); };
    walk(copy);
    return parts.join(" · ");
  }
  function paint() {
    const on = things.filter(thing => !thing.off), off = things.filter(thing => thing.off);
    // Under a title of its own it says when it was read; on the home the page says so for everything on it.
    const at = readAt && title ? say.text({ owner: "workbench", key: "workbench.home.read-at", args: [{ name: "at", kind: "date", at: readAt, style: "time" }] }) : "";
    put(heading, `${title ? `<div><h3>${e(title)}</h3>${at ? `<small>${e(at)}</small>` : ""}</div>` : ""}${said ? `<p>${e(said)}</p>` : ""}`);
    on.forEach((thing, index) => { const node = paintItem(thing, !index, on.length < 2); if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null); });
    for (const [key, node] of nodes) if (!on.some(thing => thing.key === key)) { node.remove(); nodes.delete(key); }
    list.hidden = text; written.hidden = !text;
    if (text) put(written, [...list.children].map(node => `<p>${e(lineOf(node as HTMLElement))}</p>`).join(""));
    const back = changing && off.length ? `<div class="work-card__off"><span>${e(word("workbench.work-card.taken-off"))}</span>${off.map(thing => act(nameOf(thing), `on:${thing.key}`, { glyph: "plus", disabled: busy })).join("")}</div>` : "";
    const kept = !port.keep || changing ? "" : port.keep.kept() ? `<span>${e(word("workbench.work-card.kept"))}</span>${act(word("workbench.work-card.go"), "go")}`
      : act(word("workbench.work-card.keep"), "keep", { glyph: "home", variant: "secondary", disabled: busy });
    put(foot, `${back}<div>${kept}<i></i>${changing ? act(word("workbench.home.layout.done"), "change", { variant: "secondary" })
      : act(word("workbench.work-card.change"), "change") + act(word(text ? "workbench.work-card.as-card" : "workbench.work-card.as-text"), "text")}</div>`);
  }

  async function read(): Promise<void> {
    reading?.abort(); for (const { key } of things) asked.add(key);
    const mine = reading = new AbortController(), until = AbortSignal.any([life.signal, mine.signal]);
    const take = (thing: Placed, html: string) => {
      if (until.aborted) return;
      names.set(thing.key, nameIn(html));
      shown.set(thing.key, html); paint();
    };
    const figures = things.flatMap(thing => thing.kind === "figure" ? [thing] : []);
    await Promise.all([
      ...things.flatMap(thing => thing.kind !== "object" ? [] : [port.row(thing.subject).then(html => take(thing, html ?? quiet("workbench.work-card.gone")), () => take(thing, quiet("workbench.home.word.unreadable")))]),
      ...(figures.length ? [port.figures(figures.map(({ key, plugin_id, block_id, subject }) => ({ id: key, block: { plugin_id, block_id, ...(subject ? { subject } : {}) } })), until).catch((): HomeFiguresAnswer => ({ figures: {} })).then(async ({ figures: answer }) => {
        // Several figures can be of one kind: each says which object it is about, by the name its owner gives it now.
        const about = await Promise.all(figures.map(({ subject }) => subject ? port.row(subject).then(html => nameIn(html ?? ""), () => "") : ""));
        if (until.aborted) return;
        for (const [index, thing] of figures.entries()) { const found = answer[thing.key] ?? { state: "unreadable" as const }; answers.set(thing.key, found); // The flattest look a set of figures has, so one thing on the card does not push the rest away.
          take(thing, figureBody(found, thing.plugin_id, "share", { title: [about[index], found.title ? say.text(found.title) : "", variantOf(found, thing.plugin_id, "")].filter(Boolean).join(" · "), media: path => port.address(pluginRouteBase(thing.plugin_id) + path) })); }
      })] : []),
    ]);
    if (until.aborted) return;
    readAt = new Date().toISOString(); paint();
  }
  const control = (name: string) => root.querySelector<HTMLElement>(`[data-work-card-act="${CSS.escape(name)}"]:not(:disabled)`);
  async function arrange(order: readonly Placed[], focus: string) {
    busy = true; paint();
    try { await port.arrange(order.map(({ place, off }) => ({ place, off: Boolean(off) }))); } catch (error) { if (!life.signal.aborted) port.failed(error); }
    busy = false;
    if (life.signal.aborted) return;
    paint(); (control(focus) ?? control("change"))?.focus({ preventScroll: true });
  }
  function press(name: string) {
    const at = name.indexOf(":"), verb = at < 0 ? name : name.slice(0, at), key = name.slice(at + 1), index = things.findIndex(thing => thing.key === key);
    if (verb === "change" || verb === "text" || verb === "see") {
      if (verb === "change") { changing = !changing; text = false; } else if (verb === "text") text = !text; else if (!open.delete(key)) open.add(key);
      else { const thing = things[index]; if (thing?.kind === "action") port.closed?.(thing); }
      paint(); control(name)?.focus({ preventScroll: true });
    } else if (verb === "off" || verb === "on") void arrange(things.map(thing => thing.key === key ? { ...thing, off: verb === "off" } : thing), "change");
    else if (verb === "up") {
      // Over the one above it that is on the card: what was taken off keeps its place and is stepped over.
      let above = index - 1;
      while (above >= 0 && things[above]!.off) above--;
      if (above >= 0) void arrange([...things.slice(0, above), things[index]!, ...things.slice(above, index), ...things.slice(index + 1)], name);
    } else if (verb === "keep") {
      busy = true; paint();
      void port.keep!.keep().catch(error => { if (!life.signal.aborted) port.failed(error); }).finally(() => { busy = false; if (!life.signal.aborted) { paint(); control("go")?.focus({ preventScroll: true }); } });
    } else if (verb === "go") void port.keep!.go().catch(error => { if (!life.signal.aborted) port.failed(error); });
  }
  /** A picture, or a line of figures, that stands for something of its owner's. */
  const openFigure = (event: Event): boolean => {
    const at = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-presentation-open]") : null, node = at?.closest<HTMLElement>(".work-card__item");
    const thing = node && things.find(one => nodes.get(one.key) === node), subject = at && thing && blockSubject(answers.get(thing.key), Number(at.dataset.presentationOpen));
    if (subject) port.open?.(subject);
    return Boolean(at);
  };
  const look = (event: Event) => {
    const name = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-kind="object"] .mw-presentation__row-title') : null;
    const node = name?.closest<HTMLElement>(".work-card__item"), thing = node && things.find(one => nodes.get(one.key) === node);
    if (name && thing?.kind === "object") port.look(thing.subject, name);
    return Boolean(name);
  };
  root.addEventListener("click", event => {
    const name = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-work-card-act]")?.dataset.workCardAct : undefined;
    if (name) press(name); else if (!openFigure(event)) look(event);
  }, { signal: life.signal });
  root.addEventListener("keydown", event => { if ((event.key === "Enter" || event.key === " ") && look(event)) event.preventDefault(); }, { signal: life.signal });
  return {
    update(next: WorkCardData) {
      title = next.title ?? ""; said = next.said ?? ""; things = placed(next.things);
      paint();
      if (things.some(thing => thing.kind !== "action" && !asked.has(thing.key))) void read();
    },
    /** Something on it may have changed: what stands there stays until the new answer is in. */
    refresh() { if (things.length) void read(); },
    /** Folds an action the person decided against. */
    close(id: string) {
      const thing = things.find(one => one.kind === "action" && one.id === id);
      if (!thing || !open.delete(thing.key)) return;
      paint(); control(`see:${thing.key}`)?.focus({ preventScroll: true });
    },
    /** An action moved on: drawn again without reading anything. */
    redraw: paint,
    destroy() { life.abort(); root.replaceChildren(); },
  };
}
export type WorkCardView = ReturnType<typeof mountWorkCard>;
