import { keepNote } from "../decision-note.js";
import { addLocalDays, format, localDate, renderButton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { WorkPath, WorkPathNow } from "@molis-ai/molis-work-contracts/services/mainline";
import {
  type MatterThingView, type PathNowView, type PathView, renderMatterDay, renderMatterJot, renderMatterList, renderMatterRename, renderMatterStart, renderMatterThings,
  renderMattersEmpty, renderMattersFailed, renderMattersHead, renderMattersLoading, renderPath, renderPathRail, renderPathStrip,
} from "../../matters-parts.js";
import { MATTERS_STYLES } from "../../styles/matters.js";
import type { MainlineContentEntryView } from "../mainline-ui.js";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { addNotificationStyles } from "../notifications/entry.js";
import { openChoices } from "../notifications/later.js";
import { fly, type Marks, marksOf, still } from "./fly.js";
import { arrangedWords, bindDragging, finishMatter, type ListPorts, type ListState, moveByKey, openArrange, openGroupMenu, openMatterMenu, tail } from "./list.js";
import { aheadRow, asksDay, clearWords, dayWords, itemName, leadOf, listGroups, placeOf, readPath, sourceOf, subjectId, titleOf, whyOf } from "./model.js";
import type { MattersHost } from "./ports.js";

/** How long what was just answered stands there with what it set going, and how long the next one takes no press: a second Enter was meant for the first. */
const SETTLES_MS = 1500, CALM_MS = 450, EARLIER = 3;

function addStyles(): void {
  addNotificationStyles();
  if (document.querySelector("style[data-matters-styles]")) return;
  const style = document.createElement("style");
  style.dataset.mattersStyles = ""; style.textContent = MATTERS_STYLES; document.head.append(style);
}

/** The line stands beside another page: what the column shows. */
interface Beside { side: "line" | "directory" }
/** The step that was just answered: kept as it stood, since the line no longer has it. */
interface Just { readonly step: WorkPathNow; readonly title: string; readonly undo?: () => void }

/** The platform's own places that open beside a page, not in it. */
const STANDS_BESIDE: ReadonlySet<string> = new Set(["assistant", "discussion"]);

export function createMatters(host: MattersHost) {
  addStyles();
  const RIDE = `molis.matters.beside:${host.projectId}`;
  const list: ListState = { by: "group", editing: "", adding: false, renaming: "", doneOpen: false };
  const things = new Map<string, readonly MainlineContentEntryView[]>(), begun = new Set<string>();
  const settled: { key: string; title: string; undo?: () => void }[] = [];
  let face: "line" | "all" = "line", open = "", starting = "", askingDay: { id: string; kind: string } | undefined, earlierOpen = false;
  let page: HTMLElement | null = null, just: Just | undefined, calm = 0, calmTimer = 0, beat = 0, stood: WorkPathNow | undefined, answered = "", drawn = "";
  let shown = false, beside = null as Beside | null, rail: HTMLElement | null = null, strip: HTMLElement | null = null;
  const syncCalm = () => {
    const left = calm - Date.now(), on = left > 0;
    for (const part of [page, rail, strip]) part?.toggleAttribute("data-calm", on);
    clearTimeout(calmTimer);
    if (on) calmTimer = window.setTimeout(syncCalm, left);
  };
  const holdCalm = (ms: number) => { calm = Math.max(calm, Date.now() + ms); syncCalm(); };

  const view = () => host.view.read(), asksOf = (step: WorkPathNow) => JSON.stringify(step.asks.map(task => task.decisions.map(one => one.id)));
  /** The line as it is worked: what stands before the person stays there for as long as it waits, and whatever has come since is behind it. */
  const path = () => {
    const read = readPath(view(), host.line.read()), at = read.now.findIndex(step => step.key === stood?.key);
    return at > 0 ? { ...read, now: [read.now[at]!, ...read.now.filter((_, other) => other !== at)] } : read;
  };
  const matterOf = (step: WorkPathNow) => step.item_id && itemName(view(), step.item_id) || undefined;
  const completes = (step: WorkPathNow) => view().sources.some(source => source.complete && source.kind === step.subject.kind);
  const isHere = (step: WorkPathNow | undefined) => { const at = step && placeOf(step), front = host.front(); return Boolean(at && front && at.surface === front.surface && (!at.id || at.id === front.id)); };
  /** The object the matter is, when it is one of a plugin, then what is in it. */
  const inIt = (id: string): readonly MainlineContentEntryView[] | undefined => {
    const inside = things.get(id), item = view().resolved[id];
    if (!inside || !item?.source) return inside;
    const own = subjectId(item.source);
    const open = item.open?.id ? { surface: item.open.surface, id: item.open.id, title: item.open.title } : null;
    return [{ subject: item.source, origin: "association", removable: false, state: item.state, title: item.title, kind_label: "", plugin_title: item.plugin_title, open }, ...inside.filter(entry => subjectId(entry.subject) !== own)];
  };
  const thingViews = (id: string): MatterThingView[] | undefined => inIt(id)?.map(entry => ({ key: subjectId(entry.subject), title: entry.state === "ok" ? entry.title : t.text(entry.state === "denied" ? "workbench.mainline.item-denied" : "workbench.mainline.item-missing"),
    plugin: placeName(entry.open?.surface) || entry.plugin_title || "", gone: entry.state !== "ok", removable: entry.removable }));
  /** The two places that are the platform's own are named by it, a plugin's page by the plugin. */
  const placeName = (surface: string | undefined) => surface === undefined ? "" : surface === "assistant" ? t.text("workbench.assistant-line.assistant") : surface === "discussion" ? t.text("workbench.provider.discussion") : host.pluginTitle(surface);
  const inside = (id: string) => renderMatterThings(id, thingViews(id));

  /* ---- what the line says ---- */
  const nowView = (step: WorkPathNow): PathNowView => {
    const questions = step.asks.some(task => task.decisions.length) ? host.line.questions(step.asks) : "", source = sourceOf(step, placeName), can = completes(step);
    const go = source ? renderButton({ variant: questions ? "ghost" : "primary", size: "sm", label: t.text(can ? "workbench.matters.go-on" : "workbench.matters.go-look"), attrs: { "data-mt-go": step.key } }) : "";
    const pass = questions ? "" : can ? renderButton({ variant: go ? "secondary" : "primary", size: "sm", label: t.text("workbench.matters.is-done"), attrs: { "data-mt-finish": step.key } })
      : renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.matters.next-one"), attrs: { "data-mt-pass": step.key } });
    const there = questions ? undefined : renderButton({ variant: "primary", size: "sm", label: t.text(can ? "workbench.matters.done-next" : "workbench.matters.next-one"), attrs: { [can ? "data-mt-finish" : "data-mt-pass"]: step.key } });
    const who = step.reason.code === "asked" || step.reason.code === "chosen" && step.asks.length ? step.asks[0]!.executor.label : "";
    return { key: step.key, state: "now", lead: leadOf(step.reason), why: whyOf(step, matterOf(step)), title: titleOf(step), canPutOff: true, ...(questions ? { body: questions } : {}), ...(source ? { source } : {}),
      actions: questions ? "" : go + pass, ...(there ? { there } : {}), ...(who && questions ? { after: { lead: t.text("workbench.matters.after"), rows: [t.text("workbench.matters.goes-on", { who, title: step.asks[0]!.title })] } } : {}) };
  };
  const justView = ({ step, title, undo }: Just): PathNowView => {
    const on = path().ahead.find(one => one.key === step.key || one.item_id !== undefined && one.item_id === step.item_id);
    return { key: step.key, state: "just", lead: t.text(step.asks.length ? "workbench.matters.decided" : "workbench.matters.done"), why: "", title, canPutOff: false,
      actions: undo ? renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.mainline.undo"), attrs: { "data-mt-undo": step.key } }) : "",
      ...(on ? { after: { lead: t.text("workbench.matters.moving"), rows: [on.way.code === "running" ? t.text("workbench.matters.goes-on", { who: on.way.who, title: on.title }) : `${"at" in on.way && on.way.at ? dayWords(on.way.at) : ""} ${on.title}`.trim()] } } : {}) };
  };
  const days = () => { const now = localDate(new Date()); return [0, 1, 2].map(after => { const date = addLocalDays(now, after); return { date, label: dayWords(new Date(date + "T00:00").toISOString()) }; }); };
  const dayAsk = (asked: { id: string; kind: string } | undefined, id: string) => { const source = asked?.id === id ? view().sources.find(one => one.kind === asked.kind) : undefined; return source ? renderMatterDay(id, source.kind, days(), source.date === "optional") : ""; };
  /** Something is in it or it is an object of a plugin: it was begun, though nothing about it goes on now. */
  const begunBefore = (id: string) => Object.values(view().subject_items).includes(id) || view().mainline.items.some(item => item.item_id === id && item.source);
  const startView = (id: string): PathNowView => ({ key: "idle:" + id, state: "now", lead: t.text(begunBefore(id) ? "workbench.matters.carry-on" : "workbench.matters.lead-start"), why: t.text(begunBefore(id) ? "workbench.matters.why-resting" : "workbench.matters.why-start"), title: itemName(view(), id), canPutOff: false,
    body: dayAsk(askingDay, id) || renderMatterStart(id, [...view().resolved[id]?.light ? view().sources.filter(source => source.create).map(source => ({ key: "convert:" + source.kind, label: source.create_title ?? t.text("workbench.mainline.convert-to", { kind: source.label }), icon: "flag" as PluginIconName })) : [],
      ...view().makes.map(make => ({ key: "make:" + make.station, label: t.text("workbench.matters.make", { kind: make.label }), icon: make.icon as PluginIconName }))]) + inside(id), actions: "" });
  const quiet = (read: WorkPath, begun: boolean) => read.idle.filter(id => id !== starting && begunBefore(id) === begun).map(id => ({ key: id, title: itemName(view(), id) }));
  const pathView = (read: WorkPath): PathView => {
    const now = just ? justView(just) : starting ? startView(starting) : read.now[0] ? nowView(read.now[0]) : undefined, rest = just || starting ? read.now : read.now.slice(1);
    return { earlier: read.done.slice(0, earlierOpen ? undefined : EARLIER).map(event => ({ key: event.id, when: dayWords(event.occurred_at), title: event.title })).reverse(), earlierMore: !earlierOpen && read.done.length > EARLIER,
      settled: settled.map(one => ({ key: one.key, title: one.title, undo: Boolean(one.undo) })), ...(now ? { now } : {}), next: rest.map(step => ({ key: step.key, title: titleOf(step) })), clear: clearWords(read, view()),
      ahead: read.ahead.map(step => ({ ...aheadRow(step, view()), ...(open === "ahead:" + step.key && step.item_id ? { open: true, inside: inside(step.item_id) } : {}) })), resting: quiet(read, true), idle: quiet(read, false) };
  };

  /* ---- drawing ---- */
  const holds = () => { const at = document.activeElement; return at instanceof HTMLElement && page?.contains(at) && at.matches("input:not([type=checkbox]),textarea"); };
  const scroller = () => page?.querySelector<HTMLElement>(".mt-scroll") ?? null;
  /** What stands before the person stays at one height; what is done goes up past it. */
  const park = () => {
    const box = scroller(), stage = box?.querySelector<HTMLElement>('[data-stop="now"],[data-stop="just"]');
    if (box && stage && face === "line") box.scrollTop = Math.max(0, stage.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 96);
  };
  const faceHtml = () => {
    const read = path(), state = host.view.state(), all = view();
    if (state === "error" && !all.mainline.revision) return renderMattersFailed();
    if (!all.mainline.revision || !host.line.read().ready) return renderMattersLoading();
    if (!all.mainline.items.length && !read.now.length && !read.ahead.length) return renderMattersEmpty();
    if (face === "line") return `<div class="mt-face">${renderPath(pathView(read))}</div>`;
    const under = (id: string) => (list.renaming === id ? renderMatterRename(id, itemName(all, id)) : dayAsk(list.asking, id)) || (open === id ? inside(id) : undefined);
    return `<div class="mt-face">${renderMatterList(listGroups(all, read, list.by, { open, plugin: host.pluginTitle, editing: list.editing, ...(list.selected ? { selected: list.selected } : {}), under }),
      { count: all.mainline.completed_total, open: list.doneOpen, rows: all.mainline.completed.map(id => ({ id, title: itemName(all, id) })) }, { movable: list.by === "group" && !list.selected, adding: list.adding, ...(list.selected ? { selected: list.selected.size } : {}) })}</div>`;
  };
  const drawPage = (focus?: string) => {
    if (!page) return;
    const loaded = Boolean(view().mainline.revision), empty = !view().mainline.items.length && !path().now.length;
    const html = renderMattersHead(face, format.date(new Date().toISOString(), "date"), face === "all" && loaded && !empty ? arrangedWords(list.by) : null) + `<div class="mt-scroll">${faceHtml()}</div>`;
    if (html === drawn && !focus) return;
    // What is being typed is the person's: a read that lands meanwhile waits for them.
    if (!focus && holds()) return;
    const box = scroller(), top = box?.scrollTop ?? 0, at = document.activeElement instanceof HTMLElement && page.contains(document.activeElement) ? focusKey(document.activeElement) : "", from = marksOf(page), first = !drawn;
    drawn = html; keepNote(page, () => { page!.innerHTML = html; });
    window.molisEnhanceDateInputs?.(page);
    const now = scroller(); if (now) now.scrollTop = top;
    if (face === "line" && !first) { park(); fly(from, page, 380); }
    const wanted = focus ?? at; if (wanted) page.querySelector<HTMLElement>(wanted)?.focus({ preventScroll: true });
  };
  const focusKey = (node: HTMLElement) => {
    const key = [...node.attributes].find(one => one.name.startsWith("data-mt-") && one.name !== "data-mt-text");
    return key ? `[${key.name}="${CSS.escape(key.value)}"]` : "";
  };
  const drawBeside = () => {
    const { list: column } = host.column, lent = () => column?.closest(".workbench-directory")?.toggleAttribute("data-lent-to-line", rail !== null);
    if (!beside) { rail?.remove(); strip?.remove(); rail = strip = null; lent(); return; }
    const read = path(), said = pathView(read), here = !starting && isHere(read.now[0]), wide = Boolean(column && host.column.isOpen() && column.parentElement!.getClientRects().length);
    if (wide) {
      strip?.remove(); strip = null;
      if (!rail) { rail = document.createElement("div"); rail.dataset.mattersRail = ""; rail.addEventListener("click", press); column!.before(rail); }
      const from = marksOf(rail), html = renderPathRail(said, here, beside.side), at = document.activeElement instanceof HTMLElement && rail.contains(document.activeElement) ? focusKey(document.activeElement) : "";
      rail.dataset.side = beside.side;
      if (rail.dataset.drawn !== html) { rail.innerHTML = html; rail.dataset.drawn = html; fly(from, rail, 380); if (at) rail.querySelector<HTMLElement>(at)?.focus({ preventScroll: true }); }
    } else {
      rail?.remove(); rail = null;
      if (!strip) { strip = document.createElement("div"); strip.dataset.mattersStrip = ""; strip.addEventListener("click", press); document.querySelector("[data-tab-panes]")?.before(strip); }
      const html = renderPathStrip(said.now, here), at = document.activeElement instanceof HTMLElement && strip.contains(document.activeElement) ? focusKey(document.activeElement) : "";
      if (strip.dataset.drawn !== html) { strip.innerHTML = html; strip.dataset.drawn = html; if (at) strip.querySelector<HTMLElement>(at)?.focus({ preventScroll: true }); }
    }
    syncCalm();
    lent();
  };
  const draw = (focus?: string) => { drawPage(focus); drawBeside(); };
  /** What comes by itself waits for a press under way: a button drawn anew between its press and its release gets no click. */
  const unpressed = afterPress(target => [page, rail, strip].some(part => part?.contains(target)));

  /* ---- what was before the person is answered: it stands a moment with what it set going, then the next one comes up ---- */
  const withLine = () => { const at = document.activeElement; return !at || at === document.body || Boolean(page?.contains(at) && !holds() || rail?.contains(at) || strip?.contains(at)); };
  const settle = () => {
    clearTimeout(beat);
    if (!just) return;
    settled.push({ key: just.step.key, title: just.title, ...(just.undo ? { undo: just.undo } : {}) });
    just = undefined; holdCalm(CALM_MS); stood = path().now[0]; draw();
    // The keyboard goes on with the line only when it was there: whoever has begun to write somewhere else is not taken away from it.
    const here = withLine();
    if (here) page?.querySelector<HTMLElement>('[data-stop="now"] .mw-btn--primary, [data-stop="clear"] .mt-title')?.focus({ preventScroll: true });
    if (beside && stood && !isHere(stood)) goTo(stood, here);
  };
  const showJust = (step: WorkPathNow, title: string, undo?: () => void) => { clearTimeout(beat); just = { step, title, ...(undo ? { undo } : {}) }; starting = ""; draw(); beat = window.setTimeout(() => unpressed(settle), still() ? 900 : SETTLES_MS); };
  /** Something changed in what was read. When the step before the person went because they answered it, here or where it stands, it says so. */
  const changed = () => {
    const now = path().now, was = stood;
    if (!just && was && answered === was.key && !now.some(step => step.key === was.key && asksOf(step) === asksOf(was))) {
      answered = ""; showJust(was, titleOf(was)); return;
    }
    if (!just) {
      // Something else came up in its place, or it asks something else now: a press on its way was not meant for that.
      if (was && now[0] && (now[0].key !== was.key || asksOf(now[0]) !== asksOf(was))) holdCalm(CALM_MS);
      stood = now[0]; forgetFirst(now);
    }
    if (starting && !view().mainline.items.some(item => item.item_id === starting)) starting = "";
    draw();
  };
  /** What the person chose to do first is through or put off: the line goes back to its own order. */
  let forgetting = "";
  const forgetFirst = (now: readonly WorkPathNow[]) => {
    const { first, revision } = view().mainline;
    if (!first || !shown || !host.line.read().ready || forgetting === revision || now.some(step => step.subject.kind === first.kind && step.subject.id === first.id)) return;
    forgetting = revision;
    void host.call("/api/mainline/first", { subject: null }).then(() => host.view.refresh(), () => { /* it is tried again after the next change */ });
  };
  const change = async (to: string, body: Record<string, unknown>, focus?: string): Promise<boolean> => {
    try { await host.call(to, body); await host.view.refresh(); unpressed(() => draw(focus)); return true; }
    catch (error) { host.toast(error, true); unpressed(() => draw(focus)); return false; }
  };
  const ports = (): ListPorts => ({ host, state: list, draw, change, inside: id => { open = ""; void unfold(id, id); } });

  /* ---- going to the page a step stands on: the line comes along ---- */
  const keep = () => { try { if (beside) sessionStorage.setItem(RIDE, JSON.stringify(beside)); else sessionStorage.removeItem(RIDE); } catch { /* this window only */ } };
  const goTo = (step: WorkPathNow, move = true) => {
    const place = placeOf(step), from: Marks = marksOf(rail ?? page);
    // A conversation or a message opens beside the page and covers none of it: the line stays where it is.
    if (place && STANDS_BESIDE.has(place.surface)) { host.openPlace(place); return; }
    if (!beside) { beside = { side: "line" }; keep(); host.line.whole(true); host.column.lend(true); }
    if (place) host.openPlace(place); else void host.openObject(step.subject);
    if (path().now[0]?.key !== step.key) { stood = step; void change("/api/mainline/first", { subject: step.subject }); }
    requestAnimationFrame(() => { drawBeside(); if (move) (rail ?? strip)?.querySelector<HTMLElement>(".mt-title")?.focus({ preventScroll: true }); if (rail) fly(from, rail, 720); });
  };
  const leave = () => { if (!beside) return; beside = null; keep(); drawBeside(); host.column.lend(false); host.line.whole(shown); };
  const wide = () => { const from = marksOf(rail); leave(); face = "line"; host.openPage(); requestAnimationFrame(() => { draw(); park(); if (page) fly(from, page, 720); }); };

  /* ---- a matter and what is in it ---- */
  const load = async (id: string) => { try { const read = await host.call<{ entries: MainlineContentEntryView[] }>("/api/mainline/items/contents/view", { item_id: id }); things.set(id, read.entries); } catch (error) { host.toast(error, true); things.set(id, things.get(id) ?? []); } unpressed(draw); };
  const openThing = (id: string, entry: MainlineContentEntryView) => {
    const step = path().now.find(one => one.item_id === id && placeOf(one)?.id === entry.open?.id);
    if (step) goTo(step); else if (entry.open) host.openPlace({ kind: "item", ...entry.open }); else void host.openObject(entry.subject);
  };
  /** `choose`: with one thing in it there is nothing to choose, so that one opens. */
  const unfold = async (key: string, id: string, choose = false) => {
    open = open === key ? "" : key; draw();
    if (!open) return;
    await load(id);
    const only = choose && open === key ? inIt(id) : undefined;
    if (only?.length === 1 && only[0]!.state === "ok") { open = ""; draw(); openThing(id, only[0]!); }
  };
  const begin = async (id: string, way: string) => {
    const [how, what = ""] = [way.slice(0, way.indexOf(":") < 0 ? undefined : way.indexOf(":")), way.slice(way.indexOf(":") + 1)], name = itemName(view(), id);
    if (begun.has(id)) return;
    if (how === "assistant") { starting = ""; host.ask(name, id); draw(); return; }
    if (how === "convert") {
      if (asksDay(view(), id, what)) { askingDay = { id, kind: what }; draw(".mt-day button"); return; }
      if (await change("/api/mainline/items/convert", { item_id: id, kind: what, request_id: crypto.randomUUID() })) { starting = ""; draw(); }
      return;
    }
    begun.add(id);
    try {
      const made = await host.call<{ open: { surface: string; id: string; title: string } | null; title: string }>("/api/placement/create", { station: what, project_id: host.projectId, title: name, attach_to: { kind: "work_item", id }, request_id: crypto.randomUUID() });
      starting = ""; await host.view.refresh(); draw();
      if (made.open) host.openPlace({ kind: "item", ...made.open });
    } catch (error) { host.toast(error, true); } finally { begun.delete(id); }
  };
  const chooseDay = async (node: HTMLElement, date: string) => {
    const id = node.dataset.mtOf!, kind = node.dataset.mtKind!;
    askingDay = list.asking = undefined;
    if (await change("/api/mainline/items/convert", { item_id: id, kind, request_id: crypto.randomUUID(), ...(date ? { date } : {}) }, face === "all" ? tail(id) : '[data-stop="now"] .mt-title') && starting === id) { starting = ""; draw(); }
  };
  const finish = async (step: WorkPathNow, completed = true) => {
    try { await host.call("/api/mainline/objects/complete", { subject: step.subject, completed }); }
    catch (error) { host.toast(error, true); return; }
    if (completed) { stood = undefined; showJust(step, titleOf(step), () => { void finish(step, false); }); document.dispatchEvent(new CustomEvent("molis-work:attention-refresh")); }
    else { just = undefined; clearTimeout(beat); const at = settled.findIndex(one => one.key === step.key); if (at >= 0) settled.splice(at, 1); stood = step; document.dispatchEvent(new CustomEvent("molis-work:attention-refresh")); }
  };

  /* ---- a way to note a matter that asks only for its name ---- */
  const note = async (name: string, again: () => void) => { if (await change("/api/mainline/items/create", { name }, "[data-mt-jot]")) host.toast(t.text("workbench.matters.noted", { name })); else again(); };
  /** A name is all it takes. `named`: what the name is for, a new matter by itself unless said; `written`: what could not be saved a moment ago. */
  const openJot = (from: HTMLElement, named?: (name: string) => void, written = "") => {
    const holder = document.createElement("div"), { signal, abort } = (() => { const ended = new AbortController(); return { signal: ended.signal, abort: () => ended.abort() }; })();
    holder.className = "mw-menu"; holder.setAttribute("popover", "manual"); holder.setAttribute("role", "dialog"); holder.setAttribute("aria-label", t.text("workbench.matters.add")); holder.innerHTML = renderMatterJot();
    const close = (back = false) => { if (signal.aborted) return; abort(); holder.remove(); from.setAttribute("aria-expanded", "false"); if (back && from.isConnected) from.focus({ preventScroll: true }); };
    holder.addEventListener("submit", event => { event.preventDefault(); const name = holder.querySelector("input")!.value.trim(); if (!name) return; close(); if (named) named(name); else void note(name, () => { const button = page?.querySelector<HTMLElement>("[data-mt-jot]"); if (button) openJot(button, undefined, name); }); });
    holder.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); close(true); } });
    document.addEventListener("pointerdown", event => { const trail = event.composedPath(); if (!trail.includes(holder) && !trail.includes(from)) close(); }, { capture: true, signal });
    document.body.append(holder); holder.showPopover();
    const at = from.getBoundingClientRect(); holder.style.position = "fixed"; holder.style.inset = "auto"; holder.style.margin = "0"; holder.style.left = `${Math.max(10, Math.min(at.left, innerWidth - holder.offsetWidth - 10))}px`; holder.style.top = `${at.bottom + 4}px`;
    from.setAttribute("aria-expanded", "true"); const input = holder.querySelector("input")!; input.value = written; input.focus();
  };

  /** Something elsewhere in the workbench (one message of the discussion) goes into a matter the person picks, or into a new one. */
  const putInto = async (subject: ActionSubject, to: { readonly item_id: string } | { readonly name: string }) => {
    try {
      const made = "name" in to, target = made ? (await host.call<{ targets: ActionSubject[] }>("/api/mainline/holds/create", { subject, name: to.name })).targets[0]! : { kind: "work_item", id: to.item_id };
      if (!made) await host.call("/api/mainline/holds/bind", { subject, target });
      await host.view.refresh(); draw();
      host.undoable(t.text("workbench.discussion.put-in-named", { name: itemName(view(), target.id) }), () => void (made ? change("/api/mainline/items/remove", { item_id: target.id }) : change("/api/mainline/holds/release", { subject, target })));
    } catch (error) { host.toast(error, true); }
  };
  const choose = async (subject: ActionSubject, from: HTMLElement) => {
    if (host.view.state() !== "ready") await host.view.refresh();
    if (!from.isConnected) return;
    openChoices({ from, within: document.body, title: t.text("workbench.discussion.which-matter"), groups: [
      view().mainline.groups.flatMap(group => group.items).map(({ item_id }) => ({ label: itemName(view(), item_id), note: "", pick: () => void putInto(subject, { item_id }) })),
      [{ label: t.text("workbench.discussion.new-matter"), note: "", pick: () => openJot(from, name => void putInto(subject, { name })) }]].filter(group => group.length) });
  };

  /* ---- presses ---- */
  const press = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("button,a,input") : null;
    if (!target) return;
    if (Date.now() < calm && target.closest('[data-stop="now"]')) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    const read = path(), at = (key: string | undefined) => read.now.find(step => step.key === key), data = target.dataset;
    if (target.closest("[data-task-decision]")) { stood = read.now[0]; answered = stood?.key ?? ""; return; }
    if (data.mtFace) { face = data.mtFace as typeof face; open = ""; starting = ""; draw(`[data-mt-face="${face}"]`); if (face === "line") park(); }
    else if ("mtJot" in data) openJot(target);
    else if ("mtArrange" in data) openArrange(ports(), target);
    else if (data.mtOff) { const step = at(data.mtOff); if (step) host.line.putOff(step, target, document.body); }
    else if (data.mtGo || data.mtBack) { const step = at(data.mtGo || data.mtBack); if (step) goTo(step); }
    else if (data.mtFinish) { const step = at(data.mtFinish); if (step) void finish(step); }
    else if (data.mtPass) { const step = at(data.mtPass); if (step) { host.line.passOver(step); stood = undefined; } }
    else if (data.mtUndo) { const one = just?.step.key === data.mtUndo ? just : settled.find(row => row.key === data.mtUndo); one?.undo?.(); }
    else if (data.mtFirst) { const step = at(data.mtFirst); starting = ""; if (step) void change("/api/mainline/first", { subject: step.subject }).then(done => { if (done) { stood = step; draw(); holdCalm(250); page?.querySelector<HTMLElement>(".mt-title")?.focus({ preventScroll: true }); if (beside && stood) goTo(stood); } }); }
    else if (data.mtAhead) { const step = read.ahead.find(one => one.key === data.mtAhead); if (step?.way.code === "put_off") { stood = { ...step, reason: { code: "chosen" } }; host.line.takeBack(step.subject.id); } else if (step?.item_id) void unfold("ahead:" + step.key, step.item_id, true); else if (step) { const place = placeOf(step); if (place) host.openPlace(place); } }
    else if (data.mtStart) { starting = data.mtStart; draw(); void load(starting); park(); page?.querySelector<HTMLElement>('[data-stop="now"] .mw-btn--primary')?.focus({ preventScroll: true }); }
    else if (data.mtWay) void begin(data.mtOf!, data.mtWay);
    else if ("mtDay" in data) void chooseDay(target, data.mtDay!);
    else if ("mtEarlier" in data) { earlierOpen = true; draw(); }
    else if (data.mtThing) { const entry = inIt(data.mtOf!)?.find(one => subjectId(one.subject) === data.mtThing); if (entry) openThing(data.mtOf!, entry); }
    else if (data.mtOut) { const id = data.mtOf!, entry = things.get(id)?.find(one => subjectId(one.subject) === data.mtOut), to = { subject: entry?.subject, target: { kind: "work_item", id } };
      if (entry) void change("/api/mainline/holds/release", to).then(done => { if (done) { void load(id); host.undoable(t.text("workbench.mainline.taken-out-toast"), () => void change("/api/mainline/holds/bind", to).then(() => load(id))); } }); }
    else if (data.mtPut) host.putIn(data.mtPut);
    else if (data.mtAsk) host.ask(itemName(view(), data.mtAsk), data.mtAsk);
    else if (data.mtOpen) void unfold(data.mtOpen, data.mtOpen, true);
    else if (data.mtDone) finishMatter(ports(), data.mtDone);
    else if (data.mtMenu) openMatterMenu(ports(), target, data.mtMenu);
    else if (data.mtGroupMenu) openGroupMenu(ports(), target, data.mtGroupMenu);
    else if (data.mtSelect && list.selected) { if (list.selected.has(data.mtSelect)) list.selected.delete(data.mtSelect); else list.selected.add(data.mtSelect); draw(`[data-mt-select="${CSS.escape(data.mtSelect)}"]`); }
    else if (data.mtSend && list.selected) { const ids = [...list.selected]; delete list.selected; void (async () => { for (const id of ids) if (!await change("/api/mainline/items/move", { item_id: id, group_id: data.mtSend, index: Number.MAX_SAFE_INTEGER })) break; })(); }
    else if ("mtSelectEnd" in data) { delete list.selected; draw("[data-mt-arrange]"); }
    else if ("mtEndedOpen" in data) { list.doneOpen = !list.doneOpen; draw("[data-mt-ended-open]"); }
    else if (data.mtRestore) void change("/api/mainline/items/complete", { item_id: data.mtRestore, completed: false });
    else if ("mtRetry" in data) void host.view.refresh();
    else if (data.mtSide && beside) { beside.side = data.mtSide as "line" | "directory"; keep(); drawBeside(); }
    else if ("mtWide" in data) wide();
    else if ("mtLeave" in data) leave();
  };
  const submitName = (event: SubmitEvent) => {
    const form = (event.target as Element).closest<HTMLFormElement>("[data-mt-name]"), name = form?.querySelector("input")?.value.trim();
    if (!form || form.dataset.mtName === "jot") return;
    event.preventDefault();
    if (!name) return;
    const [what, id] = form.dataset.mtName!.split(/:(.*)/su) as [string, string | undefined];
    (document.activeElement as HTMLElement | null)?.blur(); list.editing = list.renaming = ""; list.adding = false;
    // What could not be saved stands in its field again, as it was written.
    const field = `[data-mt-name="${CSS.escape(form.dataset.mtName!)}"] input`, again = (reopen: () => void) => { reopen(); draw(field); const input = page?.querySelector<HTMLInputElement>(field); if (input) input.value = name; };
    if (what === "item") void note(name, () => again(() => { /* the empty page has it already */ }));
    else if (what === "group" && !id) void change("/api/mainline/groups/edit", { op: "add", name }).then(done => { if (!done) again(() => { list.adding = true; }); });
    else if (what === "group") void change("/api/mainline/groups/edit", { op: "rename", group_id: id, name }).then(done => { if (!done) again(() => { list.editing = id!; }); });
    else void change("/api/mainline/items/rename", { item_id: id, name }, tail(id!)).then(done => { if (!done) again(() => { list.renaming = id!; }); });
  };
  const keys = (event: KeyboardEvent) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-mt-item]");
    if (event.altKey && row && list.by === "group" && (event.key === "ArrowUp" || event.key === "ArrowDown")) { event.preventDefault(); moveByKey(ports(), row.dataset.mtItem!, event.key === "ArrowDown"); }
    else if (event.key === "Escape" && !event.isComposing && (list.adding || list.editing || list.renaming || list.asking || list.selected || askingDay)) { event.preventDefault(); event.stopPropagation(); list.adding = false; list.editing = list.renaming = ""; list.asking = askingDay = undefined; delete list.selected; (document.activeElement as HTMLElement | null)?.blur(); draw(); }
  };

  host.line.changed(() => unpressed(changed)); host.view.changed(() => unpressed(changed));
  document.addEventListener("molis-work:place-changed", () => { if (beside) requestAnimationFrame(drawBeside); });
  addEventListener("resize", () => { if (beside) drawBeside(); });
  host.column.changed(() => { if (beside) drawBeside(); });
  try { const kept = JSON.parse(sessionStorage.getItem(RIDE) ?? "null") as Beside | null; if (kept?.side) { beside = kept; host.line.whole(true); host.column.lend(true); } } catch { /* starts closed */ }

  return {
    /** The page's own tab is open: `root` is where it is drawn, null once it is closed; `inView`: it is in one of the panes now. */
    show(root: HTMLElement | null, inView = false): void {
      const came = inView && !shown;
      shown = inView; host.line.whole(shown || Boolean(beside));
      // Coming back to it is a new look: what stands first now stands before the person.
      if (came && !beside) stood = undefined;
      if (root === page) { if (came) stood = path().now[0]; draw(); return; }
      page = root; drawn = "";
      if (!root) return;
      if (!root.dataset.mattersBound) {
        root.dataset.mattersBound = "";
        root.addEventListener("click", press, true); root.addEventListener("submit", submitName); root.addEventListener("keydown", keys); bindDragging(ports, root);
        root.addEventListener("change", event => { const input = event.target as HTMLInputElement;
          // While a year is typed the field already gives whole dates, of the year 2, then 20.
          if ("mtDayOther" in input.dataset && Number(input.value.slice(0, 4)) >= 1000) void chooseDay(input, input.value); });
      }
      void host.view.refresh(); stood = path().now[0]; draw(); syncCalm(); park();
      if (document.activeElement === document.body) root.querySelector<HTMLElement>('[data-stop="now"] .mw-btn--primary')?.focus({ preventScroll: true });
    },
    /** The page came to the front: the line beside another page is over. */
    front(): void { if (beside) leave(); },
    beside: () => { if (beside) drawBeside(); },
    choose,
    /** The matter open on the face that lists them all. */
    openItem(id: string): void { face = "all"; starting = ""; open = id; void load(id); draw(`[data-mt-open="${CSS.escape(id)}"]`); },
  };
}
export type Matters = ReturnType<typeof createMatters>;
