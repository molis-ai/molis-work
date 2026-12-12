import { ASSISTANT_CONTEXT_STRIP_FACTORY_SCRIPT } from "./assistant-context-strip.js";
import { ASSISTANT_WORK_OBJECTS_FACTORY_SCRIPT } from "./assistant-work-objects.js";
import { ASSISTANT_SIDE_CONTEXT_FACTORY_SCRIPT, ASSISTANT_SIDE_SURROUNDINGS_FACTORY_SCRIPT, ASSISTANT_SIDE_USAGE_FACTORY_SCRIPT } from "./assistant-side-context.js";

/** What a sentence carries when it is sent: the page in view and its selection, the work's objects and the materials the person picked, the side context, the context strip, and the page context sent with it. A part of ASSISTANT_ISLAND_FACTORY_SCRIPT, joined in place. */
export const ASSISTANT_MATERIALS_PART = String.raw`  /* ─── Sending ──────────────────────────────────────────────────────────── */
  /* ─── What the person is looking at, and what goes with this Send ──────── */
  let contextStrip = null;
  let lastSurface = null;
  let sel = null;
  let files = [], materialRevision = 0;
  const filesByProject = new Map();
  const changeMaterialProject = (next) => {
    materialRevision++;
    if (files.length) filesByProject.set(project?.id ?? null, files);
    const key = next?.id ?? null;
    files = filesByProject.get(key) ?? [];
    filesByProject.delete(key);
    sel = null; lastSurface = null; removed.clear(); joined.clear();
  };
  // The files and picks on the composer's own strip, as 待发送 names them; the composer part fills it in once the composer is there.
  let stripPending = () => [];
  let externalMentions = () => [];
  const removed = new Set();
  const visible = (node) => Boolean(node && node.isConnected && node.getClientRects().length && !node.closest("[hidden]"));
  const isExternalSessionObj = (obj) => Boolean(obj && obj.kind === "external_session");
  const runningRoundNow = () => { const w = typeof getWork === "function" ? getWork() : null; return Boolean(w && typeof isLive === "function" && isLive(w.state)); };
  const noteSurface = (target) => {
    if (target?.nodeType !== 1 || island.contains(target)) return;
    const surf = target.closest("[data-assistant-context]");
    if (surf) lastSurface = surf;
  };
  document.addEventListener("focusin", (event) => noteSurface(event.target), true);
  document.addEventListener("pointerdown", (event) => noteSurface(event.target), true);
  document.addEventListener("selectionchange", () => {
    const cur = getSelection();
    const node = cur && cur.anchorNode;
    const nodeEl = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!nodeEl || island.contains(nodeEl)) return;
    const text = cur.isCollapsed ? "" : cur.toString().trim();
    if (!text) { sel = null; joined.delete("selection"); paintMats(); return; }
    const extSurf = Boolean(nodeEl.closest("[data-work-surface='sessions']"));
    sel = { text, surface: nodeEl.closest("[data-assistant-context]"), externalSession: extSurf };
    if (extSurf) joined.delete("selection");
    removed.delete("selection");
    paintMats();
  });
  // Which object a surface's tab item is, and each kind's icon, as plugins declare their searchable objects (kind, the surface it
  // opens in, glyph; M8): the shell keeps no list of its own.
  const declaredKinds = {};
  api("/surface-kinds").then((res) => { Object.assign(declaredKinds, res.kinds || {}); Object.assign(kindGlyphs, res.glyphs || {}); }).catch(() => undefined);
  // The last background a plugin page sent (purpose "background"), used while that plugin is the one on show.
  let background = null;
  const pageCtx = () => {
    const surf = visible(lastSurface) ? lastSurface : [...document.querySelectorAll("[data-assistant-context]")].find((node) => visible(node) && !island.contains(node));
    if (surf) {
      try { return JSON.parse(surf.getAttribute("data-assistant-context") || "null"); } catch { return null; }
    }
    const shown = document.querySelector(".plugin-rail-items [aria-current][data-plugin-id]");
    if (background && background.object && shown && shown.dataset.pluginId === background.source.plugin_id) {
      return { plugin_id: shown.dataset.pluginId, surface: shown.dataset.workSurfaceOpen, surface_title: background.source.title, object: background.object };
    }
    // No declaration: the open tab still says which object the person is on.
    const tab = document.querySelector(".tab-item[aria-current='page'][data-item-id]");
    if (!tab) return null;
    const kind = declaredKinds[tab.dataset.plugin];
    const title = tab.getAttribute("title") || "";
    return { plugin_id: tab.dataset.tabOwner, surface: tab.dataset.plugin, surface_title: title, ...(kind ? { object: { kind, id: tab.dataset.itemId, title } } : {}) };
  };
  /* What the person looks at is not what they work on. A page object goes with a Send only when it already belongs to
     the current work (opened from it, produced by it) or the person adds it with +; then the model sees it and the work
     is linked under it, otherwise neither (spec §21.5). What a page hands over brings its object along. */
  const joined = new Set();
  const { objectKey, belongsToWork, holds, relatedWorks, pickable, forgetRelated } = (${ASSISTANT_WORK_OBJECTS_FACTORY_SCRIPT})({ api, joined, open: () => Boolean(panel && !panel.hidden),
    current: () => (view && view.work.work_id === curId ? view : null), repaint: () => paintMats(), readText });
  /** The page's session of the plugin a new work aims at, which it continues instead of starting another. */
  const executorSession = (id) => { const offer = id === "assistant" ? null : executorOffer(id), ctx = pageCtx(); return selectedPartition() === project?.id && offer && ctx && ctx.object && ctx.object.kind === offer.session_kind ? ctx.object.id : null; };
  const pageObject = () => {
    const ctx = pageCtx();
    if (!ctx || !ctx.object || removed.has("object")) return null;
    const object = ctx.object;
    if (isExternalSessionObj(object)) return { object, context: ctx, related: false, included: joined.has(objectKey(object)), externalSession: true };
    return { object, context:ctx, related: belongsToWork(object), included: holds(object), externalSession: false };
  };
  const clip = (text, size) => text.length > size ? text.slice(0, size - 1) + "…" : text;
  /** The materials this Send would carry, each named and removable; page items are marked as coming from the page. */
  const materialsNow = () => {
    const ctx = pageCtx();
    const items = [];
    const page = pageObject();
    const live = runningRoundNow();
    const runningWhy = live ? readText("workbench.assistant-context-strip.external-session-running-wait") : "";
    const untrustedOnce = readText("workbench.assistant-context-strip.external-session-untrusted-once");
    const summaryOnce = readText("workbench.assistant-context-strip.external-session-summary-once");
    const summaryHint = readText("workbench.assistant-context-strip.external-session-summary-hint");
    // The page's object is named once; the sentence around it is the translation's own, so it keeps its own colon.
    // Not added, it is offered — unless something handed over from it already brings it along.
    const name = page && (page.object.title || page.object.id), label = page && readText("workbench.assistant-materials.viewing-title", { title: name });
    if (page && page.included) items.push({ key: "object", label, object: page.object, auto: !joined.has(objectKey(page.object)), put: page.externalSession,
      inlineNote: page.externalSession ? (live ? runningWhy : untrustedOnce) : "", note: page.externalSession ? (live ? runningWhy : untrustedOnce) : page.related ? readText("workbench.assistant-materials.objects-work") : "" });
    else if (page && !files.some((file) => file.object && objectKey(file.object) === objectKey(page.object))) items.push({ key: "object", label, optional: true,
      ...(page.externalSession && live ? { addDisabled: true, disabledReason: runningWhy } : {}) });
    if (page && page.included && !page.externalSession && ctx.unsaved && ctx.draft_text && !removed.has("draft")) items.push({ key: "draft", label: readText("workbench.assistant-materials.unsaved-edits"), auto: true });
    if (page && !page.externalSession) relatedWorks(page.object).filter((row) => row.work_id !== curId).slice(0, 2)
      .forEach((row) => items.push({ key: "work:" + row.work_id, label: readText("workbench.assistant-materials.belongs-work-named", { title: row.title }), optional: true, work: row }));
    if (sel && !removed.has("selection")) {
      const selLabel = readText("workbench.assistant-materials.selection-named", { text: clip(sel.text.replace(/\s+/g, " "), 28) });
      if (sel.externalSession) {
        if (joined.has("selection")) items.push({ key: "selection", label: selLabel, auto: false, put: true, inlineNote: live ? runningWhy : untrustedOnce, note: live ? runningWhy : untrustedOnce });
        else items.push({ key: "selection", label: selLabel, optional: true, ...(live ? { addDisabled: true, disabledReason: runningWhy } : {}) });
      } else items.push({ key: "selection", label: selLabel, auto: true });
    }
    files.forEach((file) => {
      const extRef = isExternalSessionObj(file.object);
      items.push({ key: "file:" + file.material_id, label: (file.reference ? readText("workbench.assistant-materials.quote-named", { title: file.title }) : file.title), auto: false, put: true,
        ...(extRef ? { inlineNote: live ? runningWhy : summaryOnce, note: live ? runningWhy : summaryHint } : {}) });
    });
    externalMentions().forEach((mention) => {
      items.push({ key: "ext-mention:" + mention.id, label: "@" + mention.title, infoOnly: true, put: true, inlineNote: live ? runningWhy : summaryOnce, note: live ? runningWhy : summaryHint });
    });
    return items;
  };
  /** Leaves an item out of this Send: a page object or external-session selection the person added goes back to optional; the rest are removed. */
  function dropMaterial(item) {
    const page = item.key === "object" ? pageObject() : null;
    if (page && joined.has(objectKey(page.object))) joined.delete(objectKey(page.object));
    else if (item.key === "selection" && sel && sel.externalSession && joined.has("selection")) joined.delete("selection");
    else if (item.key.startsWith("file:")) files = files.filter((file) => "file:" + file.material_id !== item.key); else removed.add(item.key);
  }
  const stripNode = island.querySelector("[data-assistant-context-strip]");
  const sideContext = (${ASSISTANT_SIDE_CONTEXT_FACTORY_SCRIPT})({ readText, el, kinds: MATERIAL_KIND, tile, glyph, group, sideAct, paintBlock, keepFocus, sidePanelHere, readBack, openObject, objectState, objectTitle, objectDetail, objectGlyph, surfaceName, addFiles,
    current: () => (view && view.work.work_id === curId ? view : null), pickFile, expired: EXPIRED_IMAGE, block: () => blocks.materials,
    pending: () => materialsNow().filter((item) => !item.optional && !item.infoOnly).map((item) => ({ kind: item.key === "draft" ? "text" : item.key === "selection" ? "selection" : item.key.startsWith("file:") ? (files.find((file) => "file:" + file.material_id === item.key) || {}).kind || "file" : "object", title: item.label })).concat(stripPending()) });
  const surroundings = (${ASSISTANT_SIDE_SURROUNDINGS_FACTORY_SCRIPT})({ readText, el, card, group, stack, paintBlock, keepFocus, api, environmentBlock: () => blocks.environment, toolsBlock: () => blocks.tools });
  const usagePane = (${ASSISTANT_SIDE_USAGE_FACTORY_SCRIPT})({ el, progress, box: () => usageBox, current: () => (view && view.work.work_id === curId ? view : null) });
  contextStrip = stripNode && (${ASSISTANT_CONTEXT_STRIP_FACTORY_SCRIPT})({ strip: stripNode, readText, el, items: materialsNow, open: () => Boolean(panel && !panel.hidden), focused: () => document.activeElement === input,
    add: (item) => { if (item && item.addDisabled) return; if (item && item.key === "selection") joined.add("selection"); else { const page = pageObject(); if (page) joined.add(objectKey(page.object)); } paintMats(); },
    drop: (item) => { dropMaterial(item); paintMats(); },
    go: (work) => { void switchTo(work.work_id); input.focus(); } });
  function paintMats() { sideContext.paint(); paintEmpty(); contextStrip?.paint(); }
  island.addEventListener("focusin", () => contextStrip?.paint());
  island.addEventListener("focusout", () => setTimeout(() => contextStrip?.paint(), 0));
  const pageContext = () => {
    const ctx = pageCtx();
    const cur = document.querySelector("[data-plugin-picker-current]");
    const active = document.querySelector(".plugin-rail-items [aria-current][data-plugin-id]");
    const surf = (sel && sel.externalSession && joined.has("selection")) ? "sessions" : (ctx && ctx.surface) || (active && active.dataset.workSurfaceOpen) || "home";
    const named = cur ? cur.querySelector(".plugin-picker-chip.is-focused") || cur.querySelector(".plugin-picker-chip") || cur : null;
    const title = (ctx && ctx.surface_title) || (named ? named.textContent.trim() : "");
    const res = { source: Object.assign({ surface:surf }, ctx && ctx.plugin_id ? { plugin_id: ctx.plugin_id } : {}, title ? { title } : {}), captured_at: new Date().toISOString() };
    const page = pageObject();
    if (page && page.included) res.object = page.object;
    if (ctx && ctx.unsaved && page && page.included && !page.externalSession) res.unsaved = true;
    if (sel && !removed.has("selection") && (!sel.externalSession || joined.has("selection"))) res.selection = { text: sel.text };
    return Object.assign(res, contextStrip ? contextStrip.carried() : {});
  };
  const sendMaterials = () => {
    const ctx = pageCtx();
    const list = files.slice();
    const page = pageObject();
    if (page && curId && joined.has(objectKey(page.object))) {
      list.push({ material_id: "object", kind: "object", title: page.object.title || page.object.id, explicit: true, object: page.object,
        source: { surface: ctx.plugin_id || "page", ...(ctx.plugin_id ? { plugin_id: ctx.plugin_id } : {}) } });
    }
    if (page && page.included && ctx.unsaved && ctx.draft_text && !removed.has("draft")) {
      list.unshift({ material_id: "draft", kind: "text", title: readText("workbench.assistant-materials.unsaved-edits-named", { title: (ctx.object && ctx.object.title) || "" }), text: ctx.draft_text,
        explicit: false, draft: true, source: { surface: ctx.plugin_id, plugin_id: ctx.plugin_id }, object: ctx.object });
    }
    return list;
  };
  const takeMaterials = (sent, sameTarget) => {
    if (sent.materialProject === (project?.id ?? null)) files = files.filter(file => !sent.files.includes(file));
    else if (filesByProject.has(sent.materialProject)) {
      const kept = filesByProject.get(sent.materialProject).filter(file => !sent.files.includes(file));
      if (kept.length) filesByProject.set(sent.materialProject, kept);
      else filesByProject.delete(sent.materialProject);
    }
    if (sel === sent.selection) sel = null;
    if (sameTarget) { sent.removed.forEach(key => removed.delete(key)); sent.joined.forEach(key => joined.delete(key)); }
    paintMats();
  };`;
