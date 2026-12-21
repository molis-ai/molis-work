import type { Intent } from "./send.js";
import type {
  AssistantWork, AssistantMaterial, AssistantSurfaceContext, AssistantObjectRef, AssistantContextSnapshot,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type { createChoosers } from "./choosers.js";
import { createContextStrip, type StripItem } from "./context-strip.js";
import type { createConversation } from "./conversation.js";
import type { createHead } from "./head.js";
import { clip } from "./shared.js";
import { createSideContext } from "./side-context.js";
import type { createSideKit } from "./side-kit.js";
import { el } from "./stage.js";
import { createSurroundings } from "./surroundings.js";
import type { Draft } from "./drafts.js";
import type { ReadText, Session, Tray, Api } from "./types.js";
import { createUsagePane } from "./usage.js";
import { createWorkObjects } from "./work-objects.js";

interface Options {
  getWork: () => AssistantWork | null;
  isLive: (state: string) => boolean;
  choices: ReturnType<typeof createChoosers>;
  externalMentions: () => { id: string; title: string }[];
  addFiles: (files: File[]) => void;
  pickFile: () => void;
  conversation: ReturnType<typeof createConversation>;
  stripPending: () => { kind: AssistantMaterial["kind"]; title: string }[];
  api: Api;
  blocks: Record<string, HTMLElement>;
  kit: ReturnType<typeof createSideKit>;
  usageBox: HTMLElement | null;
  panel: HTMLElement;
  openRelated(id: string): void;
  input: HTMLTextAreaElement;
  heading: ReturnType<typeof createHead>;
  island: HTMLElement;
  readText: ReadText;
  session: Session;
  settled(draw: () => void): void;
  tray: Tray;
}

export function createMaterials({
  getWork, isLive, choices, externalMentions, addFiles, pickFile, conversation, stripPending, api, blocks, kit,
  usageBox, panel, openRelated, input, heading, island, readText, session, settled, tray,
}: Options) {
  /* ─── Sending ──────────────────────────────────────────────────────────── */
  /* ─── What the person is looking at, and what goes with this Send ──────── */
  let contextStrip: ReturnType<typeof createContextStrip> | null = null;
  let lastSurface: HTMLElement | null = null;

  // Page picks and Skill chips belong to the same editor as dropped files.
  // The draft adapter survives a first receipt and is released with its owner.
  let scopeVersion = 0;
  const picks = new WeakMap<Draft, Pick<Tray, "files" | "joined" | "removed"> & { scopeVersion: number }>();
  document.addEventListener("molis-work:sessions-scope-changed", () => {
    scopeVersion++;
    for (const key of tray.joined) if (key.startsWith("external_session:")) tray.joined.delete(key);
    if (tray.sel?.externalSession) { tray.sel = null; tray.joined.delete("selection"); }
    paintMats();
  }, { signal: session.signal });
  let active: Draft | undefined;
  const bindDraft = (draft: Draft) => {
    if (active === draft) return;
    contextStrip?.dismiss();
    if (active) {
      // A page handover in flight belongs to this editor, even if we later
      // return to the very same conversation after visiting another one.
      tray.materialRevision++;
      picks.set(active, { scopeVersion, files: tray.files, joined: new Set(tray.joined), removed: tray.removed });
      const kept = picks.get(draft);
      picks.delete(draft);
      tray.files = kept?.files ?? [];
      // Work object membership reads this same set.
      tray.joined.clear();
      for (const key of kept?.joined ?? []) {
        if (kept?.scopeVersion === scopeVersion || !key.startsWith("external_session:")) tray.joined.add(key);
      }
      tray.removed = kept?.removed ?? new Set();
      tray.sel = null;
      lastSurface = null;
    }
    active = draft;
  };
  const changeMaterialProject = () => {
    tray.materialRevision++;
    tray.sel = null; lastSurface = null; tray.background = null;
    contextStrip?.resetPage();
    forgetRelated();
    loadKinds();
  };

  const visible = (node: HTMLElement | null) => Boolean(node && node.isConnected && node.getClientRects().length && !node.closest<HTMLElement>("[hidden]"));
  const isExternalSessionObj = (obj?: AssistantObjectRef) => Boolean(obj && obj.kind === "external_session");
  const runningRoundNow = () => { const w = typeof getWork === "function" ? getWork() : null; return Boolean(w && typeof isLive === "function" && isLive(w.state)); };
  const noteSurface = (target: EventTarget | null) => {
    if (!(target instanceof Element) || island.contains(target)) return;
    const surf = target.closest<HTMLElement>("[data-assistant-context]");
    if (surf) lastSurface = surf;
  };
  document.addEventListener("focusin", (event) => noteSurface(event.target), { capture: true, signal: session.signal });
  document.addEventListener("pointerdown", (event) => noteSurface(event.target), { capture: true, signal: session.signal });
  document.addEventListener("selectionchange", () => {
    const cur = getSelection();
    const node = cur && cur.anchorNode;
    const nodeEl = node && (node.nodeType === 1 ? node as Element : node.parentElement);
    if (!nodeEl || island.contains(nodeEl)) return;
    const text = cur.isCollapsed ? "" : cur.toString().trim();
    if (!text) { tray.sel = null; tray.joined.delete("selection"); paintMats(); return; }
    const extSurf = Boolean(nodeEl.closest<HTMLElement>("[data-work-surface='sessions']"));
    tray.sel = { text, surface: nodeEl.closest<HTMLElement>("[data-assistant-context]"), externalSession: extSurf };
    if (extSurf) tray.joined.delete("selection");
    tray.removed.delete("selection");
    paintMats();
  }, { signal: session.signal });
  // Which object a surface's tab item is, and each kind's icon, as plugins declare their searchable objects (kind, the surface it
  // opens in, glyph; M8): the shell keeps no list of its own.
  let declaredKinds: Record<string, string> = {}, kindRequest: AbortController | undefined;
  let kindIssue: "denied" | "failed" | undefined;
  const loadKinds = () => {
    kindRequest?.abort();
    const read = kindRequest = new AbortController();
    declaredKinds = {}; kindIssue = undefined;
    for (const key of Object.keys(kit.kindGlyphs)) delete kit.kindGlyphs[key];
    void api<{ kinds: Record<string, string>; glyphs: Record<string, string> }>("/surface-kinds", "GET", undefined, undefined, read.signal)
      .then(result => {
        if (read.signal.aborted) return;
        declaredKinds = result.kinds;
        Object.assign(kit.kindGlyphs, result.glyphs);
        paintMats();
      }, error => {
        if (read.signal.aborted) return;
        kindIssue = error?.status === 403 ? "denied" : "failed";
        paintMats();
      });
  };
  session.signal.addEventListener("abort", () => kindRequest?.abort(), { once: true });
  loadKinds();

  const pageCtx = (): (AssistantSurfaceContext & { surface?: string }) | null => {
    const surf = visible(lastSurface) ? lastSurface : [...document.querySelectorAll<HTMLElement>("[data-assistant-context]")].find((node) => visible(node) && !island.contains(node));
    if (surf) {
      try { return JSON.parse(surf.getAttribute("data-assistant-context") || "null"); } catch { return null; }
    }
    const shown = document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]");
    // A page’s background message only applies while that plugin is on show.
    if (tray.background && tray.background.object && shown && shown.dataset.pluginId === tray.background.source.plugin_id) {
      return { plugin_id: shown.dataset.pluginId!, surface: shown.dataset.workSurfaceOpen, surface_title: tray.background.source.title, object: tray.background.object };
    }
    // No declaration: the open tab still says which object the person is on.
    const tab = document.querySelector<HTMLElement>(".tab-item[aria-current='page'][data-item-id]");
    // Only an authorized transcript can offer an external session. A restored tab may still carry a stale title.
    if (!tab || tab.dataset.plugin === "sessions") return null;
    const kind = tab.dataset.plugin && Object.hasOwn(declaredKinds, tab.dataset.plugin) && declaredKinds[tab.dataset.plugin];
    const title = tab.getAttribute("title") || "";
    return { plugin_id: tab.dataset.tabOwner!, surface: tab.dataset.plugin, surface_title: title, ...(kind ? { object: { kind, id: tab.dataset.itemId!, title } } : {}) };
  };
  /* What the person looks at is not what they work on. A page object goes with a Send only when it already belongs to
     the current work (opened from it, produced by it) or the person adds it with +; then the model sees it and the work
     is linked under it, otherwise neither (spec §21.5). What a page hands over brings its object along. */

  const { objectKey, belongsToWork, holds, relatedWorks, pickable, forgetRelated } = createWorkObjects({ api, signal: session.signal, joined: tray.joined, open: () => Boolean(panel && !panel.hidden),
    current: () => (session.view && session.view.work.work_id === session.curId ? session.view : null), repaint: () => paintMats() });
  /** The page's session of the plugin a new work aims at, which it continues instead of starting another. */
  const executorSession = (id: string) => { const offer = id === "assistant" ? null : choices.executorOffer(id), ctx = pageCtx(); return choices.selectedPartition() === session.project?.id && offer && ctx && ctx.object && ctx.object.kind === offer.session_kind ? ctx.object.id : null; };
  const pageObject = () => {
    const ctx = pageCtx();
    if (!ctx || !ctx.object || tray.removed.has("object")) return null;
    const object = ctx.object;
    if (isExternalSessionObj(object)) return { object, context: ctx, related: false, included: tray.joined.has(objectKey(object)), externalSession: true };
    return { object, context:ctx, related: belongsToWork(object), included: holds(object), externalSession: false };
  };

  // Both ＋ and the strip offer the same page, once. The menu looks up its action again by key on click.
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
    if (!page?.externalSession || !visible(lastSurface)) return;
    if (runningRoundNow()) { paintMats(); return; }
    pageToAdd(page)?.add();
    input.focus({ preventScroll: true });
  }, { signal: session.signal });

  /** The materials this Send would carry, each named and removable; page items are marked as coming from the page. */
  const materialsNow = () => {
    const ctx = pageCtx();
    const items: StripItem[] = [];
    const page = pageObject();
    const live = runningRoundNow();
    const runningWhy = live ? readText("workbench.assistant-context-strip.external-session-running-wait") : "";
    const untrustedOnce = readText("workbench.assistant-context-strip.external-session-untrusted-once");
    const summaryOnce = readText("workbench.assistant-context-strip.external-session-summary-once");
    const summaryHint = readText("workbench.assistant-context-strip.external-session-summary-hint");
    // The page's object is named once; the sentence around it is the translation's own, so it keeps its own colon.
    // Not added, it is offered — unless something handed over from it already brings it along.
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
      if (related.failed) items.push({ key: "related", infoOnly: true, issue: true,
        label: readText(related.denied ? "workbench.assistant-materials.related-denied" : "workbench.assistant-materials.related-failed"),
        retry: related.denied ? undefined : () => { forgetRelated(); paintMats(); } });
      const seen = new Set([session.curId]);
      for (const work of related.works) {
        if (seen.has(work.work_id)) continue;
        seen.add(work.work_id);
        items.push({ key: "work:" + work.work_id, label: readText("workbench.assistant-materials.belongs-work-named", { title: work.title }), optional: true, work });
      }
    } else {
      forgetRelated();
      if (kindIssue && !ctx?.object && document.querySelector(".tab-item[aria-current='page'][data-item-id]")) {
        items.push({ key: "kinds", infoOnly: true, issue: true,
          label: readText(kindIssue === "denied" ? "workbench.assistant-materials.kinds-denied" : "workbench.assistant-materials.kinds-failed"),
          retry: kindIssue === "denied" ? undefined : loadKinds });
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
      items.push({ key: "file:" + file.material_id, source: file.source?.title, excerpt: extRef ? undefined : file.text, label: (file.reference ? readText("workbench.assistant-materials.quote-named", { title: file.title }) : conversation.materialTitle(file)), auto: false, put: true,
        ...(extRef ? { inlineNote: live ? runningWhy : summaryOnce, note: live ? runningWhy : summaryHint } : {}) });
    });
    externalMentions().forEach((mention) => {
      items.push({ key: "ext-mention:" + mention.id, label: "@" + mention.title, infoOnly: true, put: true, inlineNote: live ? runningWhy : summaryOnce, note: live ? runningWhy : summaryHint });
    });
    return items;
  };
  /** Leaves an item out of this Send: a page object or external-session selection the person added goes back to optional; the rest are removed. */
  function dropMaterial(item: StripItem) {
    const page = item.key === "object" ? pageObject() : null;
    if (page && tray.joined.has(objectKey(page.object))) tray.joined.delete(objectKey(page.object));
    else if (item.key === "selection" && tray.sel && tray.sel.externalSession && tray.joined.has("selection")) tray.joined.delete("selection");
    else if (item.key.startsWith("file:")) {
      const at = tray.files.findIndex(file => "file:" + file.material_id === item.key);
      if (at >= 0) tray.files.splice(at, 1);
    } else tray.removed.add(item.key);
  }
  const stripNode = island.querySelector<HTMLElement>("[data-assistant-context-strip]");
  const sideContext = createSideContext({ readText, el, tile: kit.tile, glyph: kit.glyph, group: kit.group, sideAct: kit.sideAct, paintBlock: kit.paintBlock, keepFocus: kit.keepFocus, sidePanelHere: conversation.sidePanelHere, readBack: conversation.readBack, openObject: kit.openObject, objectState: kit.objectState, objectTitle: kit.objectTitle, objectDetail: kit.objectDetail, objectGlyph: kit.objectGlyph, surfaceName: kit.surfaceName, addFiles,
    current: () => (session.view && session.view.work.work_id === session.curId ? session.view : null), pickFile, expired: conversation.EXPIRED_IMAGE, block: () => blocks.materials,
    pending: () => materialsNow().filter((item) => !item.optional && !item.infoOnly).map((item): Pick<AssistantMaterial, "kind" | "title"> => ({ kind: item.key === "draft" ? "text" : item.key === "selection" ? "selection" : item.key.startsWith("file:") ? tray.files.find((file) => "file:" + file.material_id === item.key)?.kind || "file" : "object", title: item.label })).concat(stripPending()) });
  const surroundings = createSurroundings({
    signal: session.signal, el,
    card: kit.card,
    group: kit.group,
    stack: kit.stack,
    paintBlock: kit.paintBlock,
    keepFocus: kit.keepFocus, api,
    environmentBlock: () => blocks.environment,
    toolsBlock: () => blocks.tools,
  });
  const usagePane = createUsagePane({
    el,
    progress: kit.progress,
    box: () => usageBox,
    current: () => (session.view && session.view.work.work_id === session.curId ? session.view : null),
  });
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
  island.addEventListener("focusout", event => {
    // focusin repaints once the next button or input has actually received focus.
    if (event.relatedTarget instanceof Node && island.contains(event.relatedTarget)) return;
    queueMicrotask(() => { if (!session.signal.aborted) contextStrip?.paint(); });
  }, { signal: session.signal });
  // The same selection guards draft replacement and travels with the next Send.
  const includedSelection = () => tray.sel && !tray.removed.has("selection") && (!tray.sel.externalSession || tray.joined.has("selection")) ? tray.sel : null;
  const pageContext = () => {
    const ctx = pageCtx();
    const active = document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]");
    const surf = (tray.sel && tray.sel.externalSession && tray.joined.has("selection")) ? "sessions" : (ctx && ctx.surface) || (active && active.dataset.workSurfaceOpen) || "home";
    const title = (ctx && ctx.surface_title) || (active ? active.title : "");
    const res: AssistantContextSnapshot = { source: Object.assign({ surface:surf }, ctx && ctx.plugin_id ? { plugin_id: ctx!.plugin_id } : {}, title ? { title } : {}), captured_at: new Date().toISOString() };
    const page = pageObject();
    if (page && page.included) res.object = page.object;
    if (ctx && ctx!.unsaved && page && page.included && !page.externalSession) res.unsaved = true;
    const selected = includedSelection();
    if (selected) res.selection = { text: selected.text };
    return Object.assign(res, contextStrip ? contextStrip.carried() : {});
  };
  const sendMaterials = () => {
    const ctx = pageCtx();
    const list = tray.files.slice();
    const page = pageObject();
    if (page && session.curId && tray.joined.has(objectKey(page.object))) {
      list.push({ material_id: "object", kind: "object", title: page.object.title || page.object.id, explicit: true, object: page.object,
        source: { surface: ctx!.plugin_id || "page", ...(ctx!.plugin_id ? { plugin_id: ctx!.plugin_id } : {}) } });
    }
    if (page && page.included && ctx?.unsaved && ctx.draft_text && !tray.removed.has("draft")) {
      list.unshift({ material_id: "draft", kind: "text", title: readText("workbench.assistant-materials.unsaved-edits-named", { title: (ctx!.object && ctx!.object.title) || "" }), text: ctx!.draft_text,
        explicit: false, draft: true, source: { surface: ctx!.plugin_id, plugin_id: ctx!.plugin_id }, object: ctx!.object });
    }
    return list;
  };
  const takeMaterials = (sent: Intent, sameTarget: boolean) => {
    for (const selected of sent.files) {
      const at = sent.tray.indexOf(selected);
      if (at >= 0) sent.tray.splice(at, 1);
    }
    if (tray.sel === sent.selection) tray.sel = null;
    if (sameTarget) { sent.removed.forEach(key => tray.removed.delete(key)); sent.joined.forEach(key => tray.joined.delete(key)); }
    paintMats();
  };

  const hasPicks = (draft: Draft) => {
    // bindDraft moves the current editor's picks out of the map and into the live tray.
    const selected = draft === active ? tray : picks.get(draft);
    return Boolean(selected?.files.length || selected?.joined.size);
  };
  return { hasPicks, pickable, executorSession, surroundings, sideContext, usagePane, pageCtx, paintMats, takeMaterials, pageContext, includedSelection, sendMaterials, pageObject, pageToAdd, visible, forgetRelated, belongsToWork, changeMaterialProject, bindDraft };
}
