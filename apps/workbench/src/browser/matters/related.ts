import type { ActionSubject, PlacementRelationResult } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MainlineResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { escapeHtml as e, icon, renderButton, renderSkeleton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MainlineContentEntryView } from "../mainline-ui.js";
import { toggleMatterFolder } from "../matter-folders.js";
import { itemName, matterThings, placeName, subjectId } from "./model.js";
import type { MattersHost } from "./ports.js";

/** Only this write's receipt can say whether the link was new. */
export async function changeMatterContents(host: MattersHost, subject: ActionSubject, to: { item_id: string; remove?: boolean } | { name: string; request_id: string }): Promise<boolean> {
  const made = "name" in to, remove = !made && to.remove;
  const fail = (error: unknown) => host.toast(error, true);
  let result: PlacementRelationResult & Pick<MainlineResult, "undo">;
  try {
    result = await host.call<typeof result>(
      made ? "/api/mainline/holds/create" : remove ? "/api/mainline/holds/release" : "/api/mainline/holds/bind",
      made ? { subject, ...to } : { subject, target: { kind: "work_item", id: to.item_id } });
  } catch (error) { fail(error); return false; }
  const target = made ? result.targets[0]! : { kind: "work_item", id: to.item_id };
  const refresh = () => host.view.refresh().catch(fail);
  if (made) void refresh();
  else await refresh();
  const name = made ? to.name : itemName(host.view.read(), target.id);
  if (result.undo?.length) {
    host.undoable(remove ? t.text("workbench.mainline.taken-out-toast") : t.text("workbench.discussion.put-in-named", { name }), () => {
      void host.call(made ? "/api/mainline/items/remove" : remove ? "/api/mainline/holds/bind" : "/api/mainline/holds/release",
        made ? { item_id: target.id } : { subject, target }).then(refresh, fail);
    });
  } else if (!remove) host.toast(t.text("workbench.discussion.in-matter", { name }));
  return true;
}

type Suggestion = MainlineContentEntryView & { readonly reason: "material" | "updated" };
interface Contents { entries: MainlineContentEntryView[]; suggestions?: Suggestion[] }
const TRIGGER = "[data-mt-refs]";
const from = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>(TRIGGER) : null;
const tool = (key: string, label: string, glyph: "pin" | "plus" | "x" | "minus" | "refresh", value = "") =>
  renderButton({ label, variant: "ghost", size: "sm", icon: glyph, iconOnly: glyph !== "plus" && glyph !== "refresh", attrs: { [key]: value, ...(glyph === "plus" ? { "aria-label": label, title: label } : {}) } });

function contentRow(entry: MainlineContentEntryView, at: number, host: MattersHost): string {
  const available = entry.state === "ok";
  const title = available ? entry.title : t.text(entry.state === "denied" ? "workbench.mainline.item-denied" : "workbench.mainline.item-missing");
  const folder = available && entry.subject.kind === "workspace_folder";
  const plugin = available && (placeName(host.pluginTitle, entry.open?.surface) || entry.plugin_title);
  const glyph = folder ? "folder" : entry.open?.surface === "assistant" || entry.open?.surface === "discussion" ? "message" : "note";
  return `<div class="mt-resource"${folder ? ` data-ref-folder="${e(entry.subject.id)}"` : ""}><button type="button" data-ref-open="${at}" ${available ? "" : "disabled"} title="${e(title)}"${folder ? ' aria-expanded="false"' : ""}>`
    + `<i data-glyph="${glyph}">${icon(glyph)}</i><span>${e(title)}</span>`
    + (folder ? icon("chevron-right") : plugin ? `<small>${e(plugin)}</small>` : "") + "</button>"
    + (entry.removable ? tool("data-ref-out", t.text("workbench.matters.take-out"), "minus", String(at)) : "") + "</div>";
}

function resources(entries: readonly MainlineContentEntryView[], suggestions: readonly Suggestion[], host: MattersHost): string {
  const rows = (made: boolean) => entries.map((entry, at) => !!entry.made === made ? contentRow(entry, at, host) : "").join("");
  const files = rows(false), outputs = rows(true);
  const consent = suggestions.map((entry, at) => `<div class="mt-proposal">${contentRow(entry, at + entries.length, host)}`
    + `<p>${e(t.text(entry.reason === "updated" ? "workbench.matters.used-edit" : "workbench.matters.used-input"))}</p>`
    + renderButton({ label: t.text("workbench.matters.link"), size: "sm", variant: "secondary", attrs: { "data-ref-link": String(at) } })
    + renderButton({ label: t.text("workbench.matters.skip-link"), size: "sm", variant: "ghost", attrs: { "data-ref-skip": String(at) } }) + "</div>").join("");
  return (files ? `<h3>${e(t.text("workbench.matters.resources"))}</h3>${files}` : "")
    + (outputs ? `<h3>${e(t.text("workbench.matters.outputs"))}<small>${icon("sparkles")}${e(t.text("workbench.matters.auto-linked"))}</small></h3>${outputs}` : "")
    + (consent ? `<h3>${icon("sparkles")}${e(t.text("workbench.matters.proposed"))}</h3>${consent}` : "")
    || `<p>${e(t.text("workbench.matters.nothing-inside"))}</p>`;
}

/** One preview per visible matters pane. Looking at a different matter never switches the work in hand. */
export function createMatterContents(host: MattersHost) {
  const panel = document.createElement("dialog");
  panel.id = "mt-contents";
  panel.setAttribute("aria-labelledby", "mt-contents-title mt-owner");
  panel.innerHTML = `<header><h2 id="mt-contents-title">${e(t.text("workbench.mainline.contents-title"))}</h2>`
    + tool("data-ref-add", t.text("workbench.mainline.put-in"), "plus")
    + tool("data-ref-pin", t.text("workbench.matters.pin-contents"), "pin")
    + tool("data-ref-close", t.text("common.control.close"), "x") + "</header>"
    + `<p id="mt-owner"></p><div class="mt-resources" aria-live="polite"></div>`;
  const body = panel.querySelector<HTMLElement>(".mt-resources")!;
  const add = panel.querySelector<HTMLButtonElement>("[data-ref-add]")!;
  let root: HTMLElement | null = null, binding: AbortController | undefined, trigger: HTMLElement | null = null;
  let id = "", pinned = false, generation = 0, enter = 0, leave = 0;
  let entries: readonly MainlineContentEntryView[] = [], last = "";
  let proposals: readonly Suggestion[] = [];
  const skipped = new Set<string>();
  const key = (subject: Suggestion) => JSON.stringify([id, subjectId(subject.subject)]);
  const cancel = () => { clearTimeout(enter); clearTimeout(leave); enter = leave = 0; };
  const narrow = () => !root?.hasAttribute("data-mt-room");
  const mark = () => {
    panel.toggleAttribute("data-pinned", pinned);
    for (const button of root?.querySelectorAll<HTMLElement>(TRIGGER) ?? []) {
      const active = button === trigger;
      button.setAttribute("aria-expanded", String(active));
      button.toggleAttribute("data-pinned", active && pinned);
      if (!active) button.querySelector(".mt-clip")?.removeAttribute("data-total");
    }
  };
  const close = (restore = false) => {
    cancel();
    if (!id) return;
    const back = trigger;
    generation++; id = ""; trigger = null; pinned = false; entries = []; proposals = [];
    panel.close(); body.replaceChildren(); panel.querySelector("#mt-owner")!.textContent = ""; mark();
    if (restore && back?.isConnected) back.focus({ preventScroll: true });
  };
  const draw = () => {
    if (!id || !root) return;
    if (!trigger?.isConnected) {
      trigger = root.querySelector(`[data-stop="now"] [data-mt-refs="${CSS.escape(id)}"]`) ?? root.querySelector(`[data-mt-refs="${CSS.escape(id)}"]`);
    }
    if (!trigger || host.view.read().resolved[id]?.state !== "ok") { close(); return; }
    panel.querySelector("#mt-owner")!.textContent = itemName(host.view.read(), id);
    if (panel.open && panel.matches(":modal") !== narrow()) panel.close();
    if (!panel.open) {
      if (narrow()) { if (!pinned) { close(); return; } panel.showModal(); }
      else panel.open = true;
    }
    mark();
    if (last) trigger.querySelector(".mt-clip")?.setAttribute("data-total", String(entries.length));
  };
  const paint = () => {
    const html = resources(entries, proposals, host);
    if (html !== last) { last = html; body.innerHTML = html; }
    trigger?.querySelector(".mt-clip")?.setAttribute("data-total", String(entries.length));
    add.disabled = false;
  };
  const receive = async (response: Promise<Contents>) => {
    const read = ++generation;
    try {
      const { entries: rows, suggestions } = await response;
      if (read !== generation) return;
      entries = matterThings(host.view.read(), new Map([[id, rows]]), id) ?? [];
      proposals = (suggestions ?? []).filter(one => !skipped.has(key(one)));
      paint();
    } catch {
      if (read !== generation) return;
      entries = []; proposals = []; last = ""; add.disabled = true;
      body.innerHTML = `<p>${e(t.text("workbench.matters.contents-failed"))}</p>` + tool("data-ref-retry", t.text("common.control.retry"), "refresh");
    }
  };
  // A visible row and its preview refresh from the same response.
  const read = (itemId: string) => {
    const response = host.call<Contents>("/api/mainline/items/contents/view", { item_id: itemId });
    if (itemId === id) void receive(response);
    return response;
  };
  const load = () => { if (id) void read(id); };
  const show = (button: HTMLElement, action: "hover" | "click" | "start") => {
    cancel();
    const next = button.dataset.mtRefs, fix = action !== "hover";
    if (!root?.contains(button) || !next || (!fix && (pinned || narrow()))) return;
    if (action === "click" && pinned && button === trigger) { close(); return; }
    const changed = id !== next;
    trigger = button; id = next; pinned = fix;
    if (changed) { entries = []; proposals = []; last = ""; body.innerHTML = renderSkeleton(); body.scrollTop = 0; add.disabled = true; }
    draw();
    // Starting a matter pins it before the line reads it. read() feeds both views.
    if (changed && action !== "start") load();
  };
  const pinStarted = (itemId: string) => {
    if (narrow()) return;
    const now = root?.querySelector<HTMLElement>(`[data-stop=now] [data-mt-refs="${CSS.escape(itemId)}"]`);
    if (now) show(now, "start");
  };
  const dismiss = () => {
    cancel();
    if (id && !pinned) leave = window.setTimeout(() => { if (!panel.matches(":hover,:focus-within")) close(); }, 360);
  };
  const changeLink = async (entry: MainlineContentEntryView, button: HTMLButtonElement, remove: boolean) => {
    button.disabled = true;
    try { await changeMatterContents(host, entry.subject, { item_id: id, remove }); }
    finally { button.disabled = false; }
  };
  panel.addEventListener("pointerenter", cancel);
  panel.addEventListener("pointerleave", dismiss);
  panel.addEventListener("cancel", event => { event.preventDefault(); close(true); });
  panel.addEventListener("click", event => {
    if (event.target === panel && panel.matches(":modal") && event.clientY < panel.getBoundingClientRect().top) { close(true); return; }
    const button = event.target instanceof Element && event.target.closest("button");
    if (!button || !id || button.closest(".ml-branch")) return;
    const data = button.dataset;
    if ("refClose" in data) { close(true); return; }
    cancel(); pinned = true; mark();
    if ("refPin" in data) { panel.querySelector<HTMLElement>("[data-ref-close]")?.focus(); return; }
    if ("refRetry" in data) { body.innerHTML = renderSkeleton(); void load(); return; }
    if ("refAdd" in data) { host.putIn(id, entries); return; }
    const proposal = proposals[Number(data.refLink ?? data.refSkip)];
    if (proposal) {
      if ("refLink" in data) void changeLink(proposal, button, false);
      else {
        const ignored = key(proposal);
        skipped.add(ignored); proposals = proposals.filter(one => one !== proposal); paint();
        host.undoable(t.text("workbench.matters.skipped"), () => { skipped.delete(ignored); void load(); });
      }
      return;
    }
    const entry = [...entries, ...proposals][Number(data.refOpen ?? data.refOut)];
    if (!entry) return;
    if ("refOut" in data && entry.removable) void changeLink(entry, button, true);
    else if (entry.state === "ok") {
      if (entry.subject.kind === "workspace_folder") {
        toggleMatterFolder(button, button.closest<HTMLElement>(".mt-resource")!, entry.subject.id,
          { icon, t, read: host.call, open: (subject, title) => {
            close();
            host.openPlace({ kind: "item", surface: "materials", id: subject.id, title });
          } });
      } else {
        close();
        if (entry.open) host.openPlace({ kind: "item", ...entry.open });
        else void host.openObject(entry.subject);
      }
    }
  });
  // A wide manual rail can leave too little room for the line even in a desktop pane.
  const fit = () => {
    if (!root) return;
    const width = root.clientWidth;
    const rail = parseFloat(getComputedStyle(root).getPropertyValue("--side-panel-width")) || 320;
    // The stage still occupies the rail while the closing tool animates out.
    const stage = document.querySelector<HTMLElement>("[data-plugin-stage]");
    const occupied = document.body.dataset.sideOpen === "true" || (stage && parseFloat(getComputedStyle(stage).marginRight) >= 1);
    root.toggleAttribute("data-mt-room", !occupied && width > 760 && width - rail >= 416);
    draw();
  };
  const resize = new ResizeObserver(fit);
  function mount(page: HTMLElement | null) {
    if (root === page) return;
    close(); binding?.abort(); resize.disconnect(); panel.remove(); root?.removeAttribute("data-mt-room"); root = page;
    if (!page) return;
    page.append(panel); resize.observe(page); fit();
    binding = new AbortController();
    const { signal } = binding;
    page.addEventListener("pointerover", event => {
      const button = from(event.target);
      if (!button || pinned || event.pointerType !== "mouse" || event.buttons || narrow() || button === from(event.relatedTarget)) return;
      cancel();
      if (trigger !== button) enter = window.setTimeout(() => { if (button.matches(":hover")) show(button, "hover"); }, 240);
    }, { signal });
    page.addEventListener("pointerout", event => {
      const button = from(event.target);
      if (button && button !== from(event.relatedTarget)) dismiss();
    }, { signal });
    // Allow a slow crossing from a short row to the preview, even when the two are far apart.
    page.addEventListener("pointermove", event => {
      if (!leave || !id || pinned || !trigger || event.movementX <= 0 || from(event.target) || panel.contains(event.target as Node)) return;
      if (event.clientX >= trigger.getBoundingClientRect().right && event.clientX < panel.getBoundingClientRect().left) dismiss();
    }, { signal });
    window.addEventListener("blur", () => { if (!pinned) close(); }, { signal });
    page.addEventListener("scroll", event => { if (!pinned && event.target !== body) close(); }, { signal, capture: true });
    page.addEventListener("click", event => {
      const button = from(event.target);
      if (button) {
        show(button, "click");
        if (id && !event.detail) panel.querySelector<HTMLElement>("[data-ref-close]")?.focus();
      } else if (event.target instanceof Element && event.target.closest("[data-mt-face]")) close();
    }, { signal });
    document.addEventListener("keydown", event => {
      if (!id || event.key !== "Escape" || event.defaultPrevented || event.isComposing || document.querySelector(":modal,[popover]:popover-open")) return;
      event.preventDefault(); close(pinned);
    }, { signal });
  }
  return { mount, draw, load, read, pinStarted, close: () => close(), get itemId() { return id; } };
}
