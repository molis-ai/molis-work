import type {
  AssistantContextSnapshot, AssistantLanding, AssistantMaterial, AssistantObjectRef,
  AssistantRelatedWork, AssistantSurfaceContext, AssistantWork,
} from "@molis-ai/molis-work-contracts/services/assistant";
import { sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { createChoosers } from "./choosers.js";
import type { createConversation } from "./conversation.js";
import type { Draft } from "./drafts.js";
import type { createHead } from "./head.js";
import { createSideContext } from "./side-context.js";
import type { createSideKit } from "./side-kit.js";
import { clip, dockRow, el } from "./stage.js";
import { createSurroundings } from "./surroundings.js";
import type { Api, ReadText, SelectedText, Session, Tray } from "./types.js";
import { createUsagePane } from "./usage.js";
import { createWorkObjects } from "./work-objects.js";

interface StripItem {
  key: string; label: string; work?: AssistantRelatedWork; object?: AssistantObjectRef; auto?: boolean;
  source?: string; excerpt?: string; issue?: boolean; retry?: () => void;
  landing?: boolean; put?: boolean; note?: string; inlineNote?: string; optional?: boolean;
  addDisabled?: boolean; disabledReason?: string; infoOnly?: boolean;
}
interface Landing extends Pick<AssistantLanding, "plugin_id" | "position" | "object"> {
  targets?: { text: string }[]; surroundings?: { heading_path?: string[]; before?: string };
}
interface TakenMaterials {
  tray: AssistantMaterial[]; files: AssistantMaterial[]; selection: SelectedText | null;
  removed: string[]; joined: string[];
}

const LANDING_WHERE: Record<string, string> = {
  cursor: "workbench.assistant-context-strip.cursor",
  selection: "workbench.assistant-context-strip.selection",
  end: "workbench.assistant-context-strip.end",
};

function renderStripChip(
  item: StripItem, elFn: typeof el, readText: ReadText,
  previews: ReturnType<typeof sourcePreviews>,
  input: { items(): StripItem[]; go(work: AssistantRelatedWork): void; add(item: StripItem): void; drop(item: StripItem): void },
  dropLanding: () => void,
) {
  const act = (text: string, label: string, run: () => void) => {
    const button = elFn("button", "assistant-strip-act", text); button.type = "button";
    button.setAttribute("aria-label", label); button.addEventListener("click", run); return button;
  };
  if (item.issue) {
    if (!item.retry) return elFn("span", "assistant-strip-chip", item.label);
    const retry = elFn("button", "assistant-strip-chip", item.label); retry.type = "button";
    retry.addEventListener("click", item.retry); return retry;
  }
  if (item.work) {
    const go = elFn("button", "assistant-strip-chip is-work", "→ " + item.work.title); go.type = "button";
    go.title = item.label; go.setAttribute("aria-label", readText("workbench.assistant-context-strip.switch-work-title", { title: item.work.title }));
    go.addEventListener("click", () => input.go(item.work!)); return go;
  }
  const node = elFn("span", "assistant-strip-chip" + (item.optional ? " is-optional" : "") + (item.landing ? " is-landing" : ""));
  const hint = item.disabledReason || item.note || (item.optional ? readText("workbench.assistant-context-strip.not-added-assistant-can-t-see-work-won") : item.auto ? readText("workbench.assistant-context-strip.page") : readText("workbench.assistant-context-strip.added"));
  const label = elFn(item.landing ? "span" : "button", "assistant-strip-label", item.label);
  if (label instanceof HTMLButtonElement) {
    label.type = "button";
    previews.bind(label, { title: item.label, read() {
      const all = input.items(), current = all.find(one => one.key === item.key);
      if (!current) return { problem: readText("workbench.assistant-source.unavailable") };
      const place = current.source ?? (current.key.startsWith("file:") ? readText("workbench.assistant-source.attachment", { n: all.filter(one => one.key.startsWith("file:")).indexOf(current) + 1 }) : undefined);
      return { location: place, excerpt: current.optional ? hint : current.excerpt || hint };
    } });
  } else node.title = hint;
  if (item.landing) { const arrow = elFn("span", "", "→"); arrow.setAttribute("aria-hidden", "true"); label.setAttribute("aria-hidden", "true"); node.append(arrow, elFn("span", "mw-sr-only", item.note)); }
  node.append(label);
  if (item.optional) {
    const plus = act("+", readText("workbench.assistant-context-strip.add-title", { title: item.label }), () => input.add(item));
    if (item.addDisabled) { plus.disabled = true; plus.title = item.disabledReason || ""; }
    node.append(elFn("span", "assistant-strip-note", item.disabledReason || readText("workbench.assistant-context-strip.not-added")), plus);
  } else {
    if (item.inlineNote) node.append(elFn("span", "assistant-strip-note", item.inlineNote));
    if (!item.infoOnly) node.append(act("×", readText("workbench.assistant-context-strip.leave-out-title", { title: item.label }), () => { if (item.landing) dropLanding(); else input.drop(item); }));
  }
  return node;
}

function createContextStrip(input: { signal: AbortSignal; settled(draw: () => void): void; field: HTMLTextAreaElement; onReading(): void; strip: HTMLElement; el: typeof el; readText: ReadText; items(): StripItem[]; open(): boolean; focused(): boolean; go(work: AssistantRelatedWork): void; add(item: StripItem): void; drop(item: StripItem): void }) {
  const { strip, readText, el: elFn } = input;
  const visible = dockRow(strip, input.settled);
  let signature = "", landing: Landing | null = null, from: EventTarget | null = null, left = "";
  const row = elFn("div", "assistant-strip-row");
  row.dataset.overflowFade = ""; strip.append(row);
  const previews = sourcePreviews(strip, {
    loading: readText("workbench.assistant-source.loading"), close: readText("workbench.assistant-source.close"),
    open: readText("workbench.assistant-source.open"), failed: () => readText("workbench.assistant-source.failed"), onReading: input.onReading,
  });
  input.signal.addEventListener("abort", previews.dispose, { once: true });
  row.addEventListener("focusin", (event) => (event.target as Element).scrollIntoView({ block: "nearest", inline: "nearest" }), { signal: input.signal });
  row.addEventListener("mousedown", event => { if (!event.button && input.focused() && (event.target as Element).closest("button")) event.preventDefault(); }, { signal: input.signal });
  row.addEventListener("wheel", (event) => {
    if (row.scrollWidth <= row.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    row.scrollLeft += event.deltaY; event.preventDefault();
  }, { passive: false, signal: input.signal });
  document.addEventListener("molis:surface-landing", (event) => {
    const detail = (event as CustomEvent<Landing>).detail;
    if (detail && detail.object) { landing = detail; from = event.target; } else if (from === event.target) landing = null;
    paint();
  }, { signal: input.signal });
  const kept = (items: StripItem[]) => landing && LANDING_WHERE[landing.position] && left !== landing.object.id
    && items.some((item) => item.key === "object" && !item.optional && item.object && item.object.kind === landing!.object.kind && item.object.id === landing!.object.id) ? landing : null;
  const landingItem = (items: StripItem[]): StripItem | null => {
    const at = kept(items);
    if (!at) return null;
    const heading = ((at.surroundings || {}).heading_path || []).slice(-1)[0] || "", where = readText(LANDING_WHERE[at.position]), name = at.object.title || at.object.id;
    const near = (at.position === "selection" ? ((at.targets || [])[0] || {}).text || "" : ((at.surroundings || {}).before || "").split("\n").pop()!.slice(-12)).replace(/\s+/g, " ").trim();
    const shownHeading = heading ? readText("workbench.assistant-context-strip.heading-quoted", { heading: heading.length > 10 ? heading.slice(0, 10) + "…" : heading }) : "";
    return { key: "landing", landing: true, label: name + " · " + shownHeading + where,
      note: readText("workbench.assistant-context-strip.where-would-go-place", { place: globalThis.listArg([name, heading ? readText("workbench.assistant-context-strip.heading-quoted", { heading }) : "", where].filter(Boolean)) })
        + (near ? (at.position === "selection" ? readText("workbench.assistant-context-strip.replacing-text", { text: near.slice(0, 20) }) : readText("workbench.assistant-context-strip.after-text", { text: near })) : "") };
  };
  const draw = () => {
    const items = input.items(), there = landingItem(items);
    if (there) items.push(there);
    const held = strip.contains(document.activeElement);
    const shown = items.length > 0 && (input.open() || previews.pinned || held || input.focused() || items.some((item) => item.put));
    visible(shown, items.length > 0);
    if (!shown) { previews.dismiss(); signature = ""; if (row.childElementCount) row.replaceChildren(); if (held) input.field.focus({ preventScroll: true }); return; }
    const look = (item: StripItem) => JSON.stringify([item.label, item.optional, item.note, item.inlineNote, item.addDisabled, item.disabledReason, item.infoOnly]);
    const next = JSON.stringify(items.map((item) => [item.key, look(item)]));
    if (next === signature) return;
    signature = next;
    const focused = strip.contains(document.activeElement) ? document.activeElement : null, previous = focused?.closest<HTMLElement>("[data-strip-key]");
    const had = previous?.dataset.stripKey, index = previous ? [...row.children].indexOf(previous) : -1, action = focused?.matches(".assistant-strip-act");
    const old = new Map(([...row.children] as HTMLElement[]).map((node) => [node.dataset.stripKey, node]));
    const nodes = items.map((item) => {
      const prev = old.get(item.key), seen = look(item);
      if (prev && prev.dataset.stripLook === seen) return prev;
      const node = renderStripChip(item, elFn, readText, previews, input, () => { left = landing!.object.id; paint(); });
      node.dataset.stripKey = item.key; node.dataset.stripLook = seen;
      if (!prev || prev.tagName !== node.tagName) return node;
      for (const { name } of [...prev.attributes]) prev.removeAttribute(name);
      for (const { name, value } of [...node.attributes]) prev.setAttribute(name, value);
      prev.replaceChildren(...node.childNodes);
      return prev;
    });
    const place = () => { nodes.forEach((node, i) => { if (row.children[i] !== node) row.insertBefore(node, row.children[i] || null); }); while (row.children.length > nodes.length) row.lastElementChild!.remove(); };
    if (window.molisReflow) window.molisReflow(row, place); else place();
    if (had && !strip.contains(document.activeElement)) {
      const same = nodes.find(node => node.dataset.stripKey === had), nextNode = same ?? nodes[index] ?? nodes[index - 1];
      const focus = same && action && same.querySelector<HTMLElement>(".assistant-strip-act:not(:disabled)");
      (focus || (nextNode?.matches("button") ? nextNode : nextNode?.querySelector<HTMLElement>("button:not(:disabled)")) || input.field).focus({ preventScroll: true });
    }
  };
  const paint = () => input.settled(draw);
  strip.setAttribute("aria-label", readText("workbench.assistant-context-strip.going-send"));
  return {
    paint,
    carried() {
      const at = kept(input.items()), part = at && (at.targets || [])[0];
      return at ? { landing: { plugin_id: at.plugin_id, object: at.object, position: at.position, ...at.surroundings, ...(at.position === "selection" && part ? { selected: part.text } : {}) } } : {};
    },
    resetPage() { landing = null; from = null; left = ""; previews.dismiss(); row.replaceChildren(); signature = ""; },
    dismiss: previews.dismiss,
  };
}

interface Options {
  getWork: () => AssistantWork | null; isLive: (state: string) => boolean;
  choices: ReturnType<typeof createChoosers>;
  externalMentions: () => { id: string; title: string }[];
  addFiles: (files: File[]) => void; toAssistant: () => void; pickFile: () => void;
  conversation: ReturnType<typeof createConversation>;
  stripPending: () => { kind: AssistantMaterial["kind"]; title: string }[];
  api: Api; blocks: Record<string, HTMLElement>; kit: ReturnType<typeof createSideKit>;
  usageBox: HTMLElement | null; panel: HTMLElement; openRelated(id: string): void;
  input: HTMLTextAreaElement; heading: ReturnType<typeof createHead>; island: HTMLElement;
  readText: ReadText; session: Session; settled(draw: () => void): void; tray: Tray;
}

const isExternalSessionObj = (obj?: AssistantObjectRef) => Boolean(obj && obj.kind === "external_session");
const isNodeVisible = (node: HTMLElement | null) => Boolean(node && node.isConnected && node.getClientRects().length && !node.closest<HTMLElement>("[hidden]"));

function createDraftTrayBinder(tray: Tray, signal: AbortSignal, callbacks: { onDismiss: () => void; onSwap: () => void; onScopeChanged: () => void }) {
  // Page picks and Skill chips belong to the same editor as dropped files.
  // The draft adapter survives a first receipt and is released with its owner.
  let scopeVersion = 0;
  const picks = new WeakMap<Draft, Pick<Tray, "files" | "joined" | "removed"> & { scopeVersion: number }>();
  document.addEventListener("molis-work:sessions-scope-changed", () => {
    scopeVersion++;
    for (const key of tray.joined) if (key.startsWith("external_session:")) tray.joined.delete(key);
    if (tray.sel?.externalSession) { tray.sel = null; tray.joined.delete("selection"); }
    callbacks.onScopeChanged();
  }, { signal });
  let active: Draft | undefined;
  return {
    bindDraft(draft: Draft) {
      if (active === draft) return;
      callbacks.onDismiss();
      if (active) {
        // A page handover in flight belongs to this editor, even if we later
        // return to the very same conversation after visiting another one.
        tray.materialRevision++;
        picks.set(active, { scopeVersion, files: tray.files, joined: new Set(tray.joined), removed: tray.removed });
        const kept = picks.get(draft); picks.delete(draft);
        tray.files = kept?.files ?? [];
        // Work object membership reads this same set.
        tray.joined.clear();
        for (const key of kept?.joined ?? []) {
          if (kept?.scopeVersion === scopeVersion || !key.startsWith("external_session:")) tray.joined.add(key);
        }
        tray.removed = kept?.removed ?? new Set(); tray.sel = null;
        callbacks.onSwap();
      }
      active = draft;
    },
    hasPicks(draft: Draft) {
      const selected = draft === active ? tray : picks.get(draft);
      return Boolean(selected?.files.length || selected?.joined.size);
    },
  };
}

function collectStripItems(params: {
  ctx: (AssistantSurfaceContext & { surface?: string }) | null;
  page: { object: AssistantObjectRef; context: AssistantSurfaceContext & { surface?: string }; related: boolean; included: boolean; externalSession: boolean } | null;
  pageToAdd: (page?: { object: AssistantObjectRef; context: AssistantSurfaceContext & { surface?: string }; related: boolean; included: boolean; externalSession: boolean } | null) => { disabled: boolean } | null;
  live: boolean; readText: ReadText; tray: Tray; session: Session;
  objectKey: (obj: AssistantObjectRef) => string;
  relatedWorks: (obj: AssistantObjectRef) => { works: AssistantRelatedWork[]; failed: boolean; denied?: boolean };
  forgetRelated: () => void; kindIssue: "denied" | "failed" | undefined; loadKinds: () => void;
  conversation: ReturnType<typeof createConversation>; externalMentions: () => { id: string; title: string }[];
  paintMats: () => void;
}): StripItem[] {
  const { ctx, page, pageToAdd, live, readText, tray, session, objectKey, relatedWorks, forgetRelated, kindIssue, loadKinds, conversation, externalMentions, paintMats } = params;
  const items: StripItem[] = [];
  const runningWhy = live ? readText("workbench.assistant-context-strip.external-session-running-wait") : "";
  const untrustedOnce = readText("workbench.assistant-context-strip.external-session-untrusted-once");
  const summaryOnce = readText("workbench.assistant-context-strip.external-session-summary-once");
  const summaryHint = readText("workbench.assistant-context-strip.external-session-summary-hint");
  const name = page && (page.object.title || page.object.id), label = page ? readText("workbench.assistant-materials.viewing-title", { title: name! }) : "";
  if (page && page.included) items.push({ key: "object", label, source: ctx?.surface_title, object: page.object, auto: !tray.joined.has(objectKey(page.object)), put: page.externalSession,
    inlineNote: page.externalSession ? (live ? runningWhy : untrustedOnce) : "", note: page.externalSession ? (live ? runningWhy : untrustedOnce) : page.related ? readText("workbench.assistant-materials.objects-work") : "" });
  else {
    const offer = pageToAdd(page);
    if (offer) items.push({ key: "object", label, optional: true, addDisabled: offer.disabled, disabledReason: offer.disabled ? runningWhy : "" });
  }
  if (page && page.included && !page.externalSession && ctx?.unsaved && ctx.draft_text && !tray.removed.has("draft")) items.push({ key: "draft", excerpt: ctx.draft_text, source: ctx.surface_title, label: readText("workbench.assistant-materials.unsaved-edits"), auto: true });
  if (page && !page.externalSession) {
    const related = relatedWorks(page.object);
    if (related.failed) items.push({ key: "related", infoOnly: true, issue: true, label: readText(related.denied ? "workbench.assistant-materials.related-denied" : "workbench.assistant-materials.related-failed"), retry: related.denied ? undefined : () => { forgetRelated(); paintMats(); } });
    const seen = new Set([session.curId]);
    for (const work of related.works) { if (seen.has(work.work_id)) continue; seen.add(work.work_id); items.push({ key: "work:" + work.work_id, label: readText("workbench.assistant-materials.belongs-work-named", { title: work.title }), optional: true, work }); }
  } else {
    forgetRelated();
    if (kindIssue && !ctx?.object && document.querySelector(".tab-item[aria-current='page'][data-item-id]")) {
      items.push({ key: "kinds", infoOnly: true, issue: true, label: readText(kindIssue === "denied" ? "workbench.assistant-materials.kinds-denied" : "workbench.assistant-materials.kinds-failed"), retry: kindIssue === "denied" ? undefined : loadKinds });
    }
  }
  if (tray.sel && !tray.removed.has("selection")) {
    const selLabel = readText("workbench.assistant-materials.selection-named", { text: clip(tray.sel.text.replace(/\s+/g, " "), 28) });
    if (tray.sel.externalSession) {
      if (tray.joined.has("selection")) items.push({ key: "selection", label: selLabel, auto: false, put: true, inlineNote: live ? runningWhy : untrustedOnce, note: live ? runningWhy : untrustedOnce });
      else items.push({ key: "selection", label: selLabel, optional: true, addDisabled: live, disabledReason: runningWhy });
    } else items.push({ key: "selection", excerpt: tray.sel.text, label: selLabel, auto: true });
  }
  tray.files.forEach((file) => {
    const extRef = isExternalSessionObj(file.object);
    items.push({ key: "file:" + file.material_id, source: file.source?.title, excerpt: extRef ? undefined : file.text, label: file.reference ? readText("workbench.assistant-materials.quote-named", { title: file.title }) : conversation.materialTitle(file), auto: false, put: true, ...(extRef ? { inlineNote: live ? runningWhy : summaryOnce, note: live ? runningWhy : summaryHint } : {}) });
  });
  externalMentions().forEach((mention) => { items.push({ key: "ext-mention:" + mention.id, label: "@" + mention.title, infoOnly: true, put: true, inlineNote: live ? runningWhy : summaryOnce, note: live ? runningWhy : summaryHint }); });
  return items;
}

export function createMaterials(options: Options) {
  const {
    getWork, isLive, choices, externalMentions, addFiles, toAssistant, pickFile, conversation, stripPending, api, blocks, kit,
    usageBox, panel, openRelated, input, heading, island, readText, session, settled, tray,
  } = options;
  let contextStrip: ReturnType<typeof createContextStrip> | null = null, lastSurface: HTMLElement | null = null;
  const trayBinder = createDraftTrayBinder(tray, session.signal, {
    onDismiss: () => contextStrip?.dismiss(),
    onSwap: () => { lastSurface = null; },
    onScopeChanged: () => paintMats(),
  });
  const runningRoundNow = () => { const w = typeof getWork === "function" ? getWork() : null; return Boolean(w && typeof isLive === "function" && isLive(w.state)); };
  const noteSurface = (target: EventTarget | null) => { if (target instanceof Element && !island.contains(target)) { const surf = target.closest<HTMLElement>("[data-assistant-context]"); if (surf) lastSurface = surf; } };
  document.addEventListener("focusin", (event) => noteSurface(event.target), { capture: true, signal: session.signal });
  document.addEventListener("pointerdown", (event) => noteSurface(event.target), { capture: true, signal: session.signal });
  document.addEventListener("selectionchange", () => {
    const cur = getSelection(), node = cur && cur.anchorNode, nodeEl = node && (node.nodeType === 1 ? node as Element : node.parentElement);
    if (!nodeEl || island.contains(nodeEl)) return;
    const text = cur.isCollapsed ? "" : cur.toString().trim();
    if (!text) { tray.sel = null; tray.joined.delete("selection"); paintMats(); return; }
    const extSurf = Boolean(nodeEl.closest<HTMLElement>("[data-work-surface='sessions']"));
    tray.sel = { text, surface: nodeEl.closest<HTMLElement>("[data-assistant-context]"), externalSession: extSurf };
    if (extSurf) tray.joined.delete("selection"); tray.removed.delete("selection"); paintMats();
  }, { signal: session.signal });
  let declaredKinds: Record<string, string> = {}, kindRequest: AbortController | undefined, kindIssue: "denied" | "failed" | undefined;
  const loadKinds = () => {
    kindRequest?.abort(); const read = kindRequest = new AbortController();
    declaredKinds = {}; kindIssue = undefined;
    for (const key of Object.keys(kit.kindGlyphs)) delete kit.kindGlyphs[key];
    void api<{ kinds: Record<string, string>; glyphs: Record<string, string> }>("/surface-kinds", "GET", undefined, undefined, read.signal)
      .then(result => { if (read.signal.aborted) return; declaredKinds = result.kinds; Object.assign(kit.kindGlyphs, result.glyphs); paintMats(); },
        error => { if (read.signal.aborted) return; kindIssue = error?.status === 403 ? "denied" : "failed"; paintMats(); });
  };
  session.signal.addEventListener("abort", () => kindRequest?.abort(), { once: true });
  loadKinds();
  const surfaceShown = () => isNodeVisible(lastSurface) ? lastSurface : [...document.querySelectorAll<HTMLElement>("[data-assistant-context]")].find((node) => isNodeVisible(node) && !island.contains(node));
  const pageCtx = (): (AssistantSurfaceContext & { surface?: string }) | null => {
    const surf = surfaceShown();
    if (surf) { try { return JSON.parse(surf.getAttribute("data-assistant-context") || "null"); } catch { return null; } }
    const shown = document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]");
    if (tray.background && tray.background.object && shown && shown.dataset.pluginId === tray.background.source.plugin_id) {
      return { plugin_id: shown.dataset.pluginId!, surface: shown.dataset.workSurfaceOpen, surface_title: tray.background.source.title, object: tray.background.object };
    }
    const tab = document.querySelector<HTMLElement>(".tab-item[aria-current='page'][data-item-id]");
    // Only an authorized transcript can offer an external session. A restored tab may still carry a stale title.
    if (!tab || tab.dataset.plugin === "sessions") return null;
    const kind = tab.dataset.plugin && Object.hasOwn(declaredKinds, tab.dataset.plugin) && declaredKinds[tab.dataset.plugin], title = tab.getAttribute("title") || "";
    return { plugin_id: tab.dataset.tabOwner!, surface: tab.dataset.plugin, surface_title: title, ...(kind ? { object: { kind, id: tab.dataset.itemId!, title } } : {}) };
  };
  /** The page says what it has open, or that it has nothing: it may have left what its tab was opened for. Only where no page says anything does the tab. */
  const standsOpen = (id: string): boolean => {
    const ctx = pageCtx(), open = ctx?.open_id ?? ctx?.object?.id;
    return id === (surfaceShown() ? open : open ?? document.querySelector<HTMLElement>(".tab-item[aria-current='page'][data-item-id]")?.dataset.itemId);
  };
  const { objectKey, belongsToWork, holds, relatedWorks, pickable, forgetRelated } = createWorkObjects({ api, signal: session.signal, joined: tray.joined, open: () => Boolean(panel && !panel.hidden),
    current: () => (session.view && session.view.work.work_id === session.curId ? session.view : null), repaint: () => paintMats() });
  const executorSession = (id: string) => { const offer = id === "assistant" ? null : choices.executorOffer(id), ctx = pageCtx(); return choices.selectedPartition() === session.project?.id && offer && ctx && ctx.object && ctx.object.kind === offer.session_kind ? ctx.object.id : null; };
  const pageObject = () => {
    const ctx = pageCtx();
    if (!ctx || !ctx.object || tray.removed.has("object")) return null;
    const object = ctx.object;
    if (isExternalSessionObj(object)) return { object, context: ctx, related: false, included: tray.joined.has(objectKey(object)), externalSession: true };
    return { object, context: ctx, related: belongsToWork(object), included: holds(object), externalSession: false };
  };
  const pageToAdd = (page = pageObject()) => {
    if (!page || page.included) return null;
    const key = objectKey(page.object);
    if (tray.files.some(file => file.object && objectKey(file.object) === key)) return null;
    const disabled = Boolean(page.externalSession && runningRoundNow());
    return { key, disabled, title: disabled ? readText("workbench.assistant-context-strip.external-session-running-wait") : page.object.title || page.object.id,
      add: () => {
        if (page.externalSession && runningRoundNow()) return;
        tray.joined.add(key);
        paintMats();
      } };
  };
  // An explicit click uses the same one-send material as the composer’s + action.
  document.addEventListener("click", event => {
    const control = event.target instanceof Element && event.target.closest("[data-detail-cite]");
    if (!control || !control.closest('[data-work-surface="sessions"] [data-assistant-context]')) return;
    noteSurface(control);
    const page = pageObject();
    if (!page?.externalSession || !isNodeVisible(lastSurface)) return;
    if (runningRoundNow()) { paintMats(); return; }
    toAssistant();
    pageToAdd(page)?.add();
    input.focus({ preventScroll: true });
  }, { signal: session.signal });
  // The discussion sends none of these, so none is shown as going with its next message.
  const materialsNow = () => island.dataset.receiver === "discussion" ? [] : collectStripItems({ ctx: pageCtx(), page: pageObject(), pageToAdd, live: runningRoundNow(), readText, tray, session, objectKey, relatedWorks, forgetRelated, kindIssue, loadKinds, conversation, externalMentions, paintMats });
  const dropMaterial = (item: StripItem) => {
    const page = item.key === "object" ? pageObject() : null;
    if (page && tray.joined.has(objectKey(page.object))) tray.joined.delete(objectKey(page.object));
    else if (item.key === "selection" && tray.sel?.externalSession && tray.joined.has("selection")) tray.joined.delete("selection");
    else if (item.key.startsWith("file:")) { const at = tray.files.findIndex(file => "file:" + file.material_id === item.key); if (at >= 0) tray.files.splice(at, 1); }
    else tray.removed.add(item.key);
  };
  const stripNode = island.querySelector<HTMLElement>("[data-assistant-context-strip]");
  const sideContext = createSideContext({ readText, el, tile: kit.tile, glyph: kit.glyph, group: kit.group, sideAct: kit.sideAct, paintBlock: kit.paintBlock, keepFocus: kit.keepFocus, sidePanelHere: conversation.sidePanelHere, readBack: conversation.readBack, openObject: kit.openObject, objectState: kit.objectState, objectTitle: kit.objectTitle, objectDetail: kit.objectDetail, objectGlyph: kit.objectGlyph, surfaceName: kit.surfaceName, addFiles,
    current: () => (session.view && session.view.work.work_id === session.curId ? session.view : null), pickFile, expired: conversation.EXPIRED_IMAGE, block: () => blocks.materials,
    pending: () => materialsNow().filter((item) => !item.optional && !item.infoOnly).map((item): Pick<AssistantMaterial, "kind" | "title"> => ({ kind: item.key === "draft" ? "text" : item.key === "selection" ? "selection" : item.key.startsWith("file:") ? tray.files.find((file) => "file:" + file.material_id === item.key)?.kind || "file" : "object", title: item.label })).concat(stripPending()) });
  const surroundings = createSurroundings({ signal: session.signal, el, card: kit.card, group: kit.group, stack: kit.stack, paintBlock: kit.paintBlock, keepFocus: kit.keepFocus, api, environmentBlock: () => blocks.environment, toolsBlock: () => blocks.tools });
  const usagePane = createUsagePane({ el, progress: kit.progress, box: () => usageBox, current: () => (session.view && session.view.work.work_id === session.curId ? session.view : null) });
  contextStrip = stripNode && createContextStrip({ signal: session.signal, settled, field: input, onReading: () => conversation.scrollOwner()?.release(), strip: stripNode, readText, el, items: materialsNow, open: () => Boolean(panel && !panel.hidden), focused: () => document.activeElement === input,
    add: (item) => {
      if (item.addDisabled || (item.key === "selection" && tray.sel?.externalSession && runningRoundNow())) return;
      if (item.key === "selection") { tray.joined.add("selection"); paintMats(); }
      else pageToAdd()?.add();
    },
    drop: (item) => { dropMaterial(item); paintMats(); },
    go: (work) => { openRelated(work.work_id); input.focus({ preventScroll: true }); } });
  function paintMats() {
    sideContext.paint(); heading.paintEmpty(); contextStrip?.paint();
    const live = runningRoundNow();
    for (const cite of document.querySelectorAll<HTMLButtonElement>('[data-work-surface="sessions"] [data-detail-cite]')) {
      cite.disabled = live;
      cite.title = live ? readText("workbench.assistant-context-strip.external-session-running-wait") : "";
    }
  }
  island.addEventListener("focusin", () => contextStrip?.paint(), { signal: session.signal });
  island.addEventListener("focusout", event => { if (event.relatedTarget instanceof Node && island.contains(event.relatedTarget)) return; queueMicrotask(() => { if (!session.signal.aborted) contextStrip?.paint(); }); }, { signal: session.signal });
  const includedSelection = () => tray.sel && !tray.removed.has("selection") && (!tray.sel.externalSession || tray.joined.has("selection")) ? tray.sel : null;
  const pageContext = () => {
    const ctx = pageCtx(), activeRail = document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]");
    const surf = (tray.sel && tray.sel.externalSession && tray.joined.has("selection")) ? "sessions" : ctx?.surface || activeRail?.dataset.workSurfaceOpen || "home";
    const title = ctx?.surface_title || (activeRail ? activeRail.title : "");
    const res: AssistantContextSnapshot = { source: Object.assign({ surface: surf }, ctx?.plugin_id ? { plugin_id: ctx.plugin_id } : {}, title ? { title } : {}), captured_at: new Date().toISOString() };
    const page = pageObject();
    if (page && page.included) res.object = page.object;
    if (ctx?.unsaved && page && page.included && !page.externalSession) res.unsaved = true;
    const selected = includedSelection();
    if (selected) res.selection = { text: selected.text };
    return Object.assign(res, contextStrip ? contextStrip.carried() : {});
  };
  const sendMaterials = () => {
    const ctx = pageCtx(), list = tray.files.slice(), page = pageObject();
    if (page && session.curId && tray.joined.has(objectKey(page.object))) {
      list.push({ material_id: "object", kind: "object", title: page.object.title || page.object.id, explicit: true, object: page.object,
        source: { surface: ctx!.plugin_id || "page", ...(ctx!.plugin_id ? { plugin_id: ctx!.plugin_id } : {}) } });
    }
    if (page && page.included && ctx?.unsaved && ctx.draft_text && !tray.removed.has("draft")) {
      list.unshift({ material_id: "draft", kind: "text", title: readText("workbench.assistant-materials.unsaved-edits-named", { title: (ctx.object && ctx.object.title) || "" }), text: ctx.draft_text,
        explicit: false, draft: true, source: { surface: ctx.plugin_id, plugin_id: ctx.plugin_id }, object: ctx.object });
    }
    return list;
  };
  const takeMaterials = (sent: TakenMaterials, sameTarget: boolean) => {
    for (const selected of sent.files) { const at = sent.tray.indexOf(selected); if (at >= 0) sent.tray.splice(at, 1); }
    if (tray.sel === sent.selection) tray.sel = null;
    if (sameTarget) { sent.removed.forEach(key => tray.removed.delete(key)); sent.joined.forEach(key => tray.joined.delete(key)); }
    paintMats();
  };
  const changeMaterialProject = () => { tray.materialRevision++; tray.sel = null; lastSurface = null; tray.background = null; contextStrip?.resetPage(); forgetRelated(); loadKinds(); };
  return { hasPicks: trayBinder.hasPicks, pickable, executorSession, surroundings, sideContext, usagePane, pageCtx, standsOpen, paintMats, takeMaterials, pageContext, includedSelection, sendMaterials, pageObject, pageToAdd, visible: isNodeVisible, forgetRelated, belongsToWork, changeMaterialProject, bindDraft: trayBinder.bindDraft };
}
