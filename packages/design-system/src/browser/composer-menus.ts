import type { ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { SearchHit, SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ComposerChoiceMention, ComposerMention, ComposerMentionPick } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { mentionSearchHits, searchHitCaption } from "../browser-helpers.js";
import { narrowComposerCommands, renderComposerAddMenu, renderComposerCommands, renderComposerDeliveryMenu, renderComposerMention, renderComposerPick } from "../composer-parts.js";
import { composerDeliveries } from "../composer-rules.js";
import { http, itemKey, mac, parentPicker, route, type Composer, type Source } from "./composer-state.js";

/**
 * The composer's menus (§3.3): ＋ (files, the registered sources, the page's commands that add something), `/` typed on an empty
 * line (the page's commands), `@` (the system search, `/api/search/query`, the same transport the search palette uses, or the
 * page's own `mentions`) and the delivery ▾. One is open at a time; Esc and a press elsewhere close it. A source and the search are
 * called through the Workbench's own routes as the person (S-composer-source-call); a query waits until the typing pauses, one
 * under way is aborted by the next, and only the latest answer of the menu still open is kept.
 *
 * A menu opened by typing (`/`, `@`) keeps the caret in the text: its first row is the active one, ↑ ↓ move it, Enter or Tab takes
 * it (the text area names it as its active descendant), so a command is `/`, a few letters and Enter. A menu opened by a button
 * takes the focus instead, as every board menu does.
 */

export interface ComposerMenus {
  openAdd(focus: boolean, toggle?: boolean, opener?: HTMLElement): void;
  /** Opens the trusted parent-hosted source picker for a framed local composer (`S-composer-source-call` item 5). */
  openParentSources(opener?: HTMLElement): void;
  /** Draws the open `/` menu again for the words typed after it (`c.typed`). */
  narrow(): void;
  toggleDelivery(toggle: HTMLElement): void; pick(source: Source): void; untype(): void;
  /** Follows the text after an `@` (opened when `at` is given); closes when the caret leaves the words after it. */
  mention(at?: number): void;
  /** Takes the `@words` out of the text and gives the chosen hit (a search hit or a named group's row). */
  mentioned(index: number): SearchHit | ComposerChoiceMention | null;
  /**
   * The chosen row is the page's own (`ComposerMention`): waits for its `take`, then takes the `@words` out of the text and gives the
   * pick and where its label goes. A failure is said in the menu and leaves the text as it was; a menu closed meanwhile takes nothing.
   * False when the row is not the page's own.
   */
  takeMention(index: number, taken: (pick: ComposerMentionPick, at: number) => void): boolean;
  /** In a menu opened by typing, moves the active row (`1` down, `-1` up); false when no such menu is open. */
  step(delta: 1 | -1): boolean;
  /** In a menu opened by typing, takes the active row; false when there is none (Enter then writes a line break as always). */
  take(): boolean;
}

const rectOf = (shell: HTMLElement, el?: HTMLElement | null) => {
  const r = (el ?? shell).getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/** Bridges a framed (`srcdoc`) composer to the trusted parent-hosted source/mention picker (`S-composer-source-call`). */
function createParentPickerBridge(c: Composer) {
  const { shell, field, labels, options, signal } = c;
  let pickerAbort: AbortController | null = null;
  const cancel = () => { pickerAbort?.abort(); pickerAbort = null; };
  const open = (mode: "sources" | "mention", opener?: HTMLElement, at?: number) => {
    const pickInParent = parentPicker();
    if (!pickInParent || signal.aborted) return;
    cancel();
    const controller = new AbortController();
    pickerAbort = controller;
    const combined = AbortSignal.any([signal, controller.signal]);
    const near = options.near?.();
    void pickInParent({
      mode, layer: options.kind,
      ...(near ? { near: { kind: near.kind, id: near.id } } : {}),
      anchor: rectOf(shell, opener),
      labels: { searching: labels.searching, nothing: labels.nothing, unavailable: labels.unavailable, title: mode === "mention" ? "@" : labels.add },
    }, combined).then((picked) => {
      if (pickerAbort === controller) pickerAbort = null;
      if (signal.aborted || controller.signal.aborted) return;
      if (!picked) { field.focus(); return; }
      if (at !== undefined && "@＠".includes(field.value[at] ?? "")) {
        field.value = field.value.slice(0, at) + field.value.slice(at + 1);
        field.setSelectionRange(at, at);
      }
      c.items = [...c.items, { key: itemKey(), title: picked.title, state: "attached", from: picked.from, material: picked.material }];
      c.requestId = "";
      field.focus();
      c.paint();
    }, () => {
      if (pickerAbort === controller) pickerAbort = null;
    });
  };
  return { cancel, open };
}

/** Manages popup positioning, active-descendant roving, and close/refocus semantics for the composer's menus. */
function createMenuPopup(c: Composer, cancelPicker: () => void, clearTimer: () => void) {
  const { shell, field } = c;
  const typedMenu = () => Boolean(c.open && (c.typed || c.mention));
  const rows = () => [...c.open?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? []];
  const addMenu = () => shell.querySelector<HTMLElement>(".mw-composer__start [data-compose-menu]");
  /** Marks one row of a typed menu as the one Enter takes, keeping it in view. */
  function activate(row: HTMLElement | undefined) {
    for (const one of c.open?.querySelectorAll("[data-active]") ?? []) one.removeAttribute("data-active");
    if (!row) { field.removeAttribute("aria-activedescendant"); return; }
    row.id ||= `${c.id}-row-${rows().indexOf(row)}`;
    row.setAttribute("data-active", "");
    field.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }
  /**
   * A closed menu is emptied at once, so what is seen going back into its key is a copy: nothing in it can be reached,
   * pressed or found by the composer, and it is gone when its going is over (at once where motion is stilled).
   */
  function leave(menu: HTMLElement) {
    for (const old of menu.parentElement?.querySelectorAll(":scope > [data-leaving]") ?? []) old.remove();
    if (!menu.firstElementChild || !menu.checkVisibility?.()) return;
    const copy = menu.cloneNode(true) as HTMLElement;
    copy.removeAttribute("data-compose-menu"); copy.setAttribute("data-leaving", ""); copy.setAttribute("aria-hidden", "true"); copy.inert = true;
    for (const node of copy.querySelectorAll<HTMLElement>("*")) {
      node.removeAttribute("id");
      for (const name of node.getAttributeNames()) if (name.startsWith("data-composer-")) node.removeAttribute(name);
    }
    menu.after(copy);
    const going = copy.getAnimations?.({ subtree: true }) ?? [];
    if (!going.length) { copy.remove(); return; }
    void Promise.allSettled(going.map(animation => animation.finished)).then(() => copy.remove());
  }
  function show(menu: HTMLElement, html: string, focus = true, commands?: Composer["shownCommands"]) {
    if (c.open !== menu) c.close();
    for (const old of menu.parentElement?.querySelectorAll(":scope > [data-leaving]") ?? []) old.remove();
    // The row indices belong to this drawing. The owner can reorder its list in place while the menu is open.
    c.shownCommands = commands?.slice();
    // Drawn again while the person is in it (the sources arrive): the focus stays in the menu instead of falling to the page, where Esc no longer reaches the composer.
    const kept = menu.contains(document.activeElement);
    const active = kept && document.activeElement instanceof HTMLElement ? document.activeElement.dataset : null;
    menu.innerHTML = html;
    menu.hidden = false; c.open = menu;
    // The capsule includes earlier picks. Keep them visible while looking for the next @ mention.
    const top = shell.getBoundingClientRect().top;
    const edge = c.mention ? Math.min(top, shell.closest(".mw-capsule")?.getBoundingClientRect().top ?? top) : top;
    menu.style.setProperty("--mw-composer-menu-lift", `${top - edge}px`);
    menu.style.setProperty("--mw-composer-menu-room", `${Math.max(96, Math.floor(edge - 14))}px`);
    menu.parentElement?.querySelector("[aria-expanded]")?.setAttribute("aria-expanded", "true");
    if (typedMenu()) activate(rows()[0]);
    else if (focus || kept) {
      const same = active?.composerCommand !== undefined ? menu.querySelector<HTMLElement>(`[data-composer-command="${active.composerCommand}"]`)
        : active?.composerControl && [...menu.querySelectorAll<HTMLElement>("[data-composer-control]:not(:disabled)")]
        .find(row => row.dataset.composerControl === active.composerControl && row.dataset.composerOption === active.composerOption);
      (same || menu.querySelector<HTMLElement>("[data-composer-query], [role^=menuitem]:not(:disabled)"))?.focus({ preventScroll: true });
    }
  }
  c.close = (refocus = false) => {
    cancelPicker();
    if (!c.open) return;
    const menu = c.open, back = c.typed || c.mention; c.open = null; c.picking = null; c.mention = null; c.queries.end(); clearTimer();
    field.removeAttribute("aria-activedescendant");
    const opener = menu.parentElement?.querySelector<HTMLElement>("[aria-expanded]");
    opener?.setAttribute("aria-expanded", "false");
    const inside = menu.contains(document.activeElement);
    leave(menu);
    c.shownCommands = undefined; menu.hidden = true; menu.replaceChildren();
    if (refocus || inside) (back ? field : opener)?.focus({ preventScroll: true });
  };
  return { typedMenu, rows, addMenu, activate, show };
}

/** What `@` found, as its rows say it: the search's hits with their plugin, the page's own with where they are. */
const mentionRows = (found: readonly (SearchHit | ComposerMention | ComposerChoiceMention)[] | string | undefined) => Array.isArray(found)
  ? found.map((one) => "pick" in one ? one : "take" in one ? { title: one.title, ...(one.hint ? { hint: one.hint } : {}) } : { title: one.title, hint: searchHitCaption(one, globalThis.t!.text!) }) : found as string | undefined;

function createMentionActions(
  c: Composer,
  popup: ReturnType<typeof createMenuPopup>,
  later: (still: () => boolean, wait: number, run: () => void) => void,
  openParentPicker: (mode: "sources" | "mention", opener?: HTMLElement, at?: number) => void,
): Pick<ComposerMenus, "mention" | "mentioned" | "takeMention"> {
  const { field, labels, options } = c;
  /** Draws the open `@` menu again for what it holds now. */
  const drawMention = (now: NonNullable<typeof c.mention>, glyph: Parameters<typeof renderComposerMention>[2]) => {
    const menu = popup.addMenu();
    if (menu && c.mention === now) { popup.show(menu, renderComposerMention(labels, mentionRows(now.found), glyph), false); c.mention = now; }
  };
  return {
    mention(at) {
      const own = options.mentions;
      if (!own && parentPicker()) {
        if (at !== undefined) openParentPicker("mention", field, at);
        return;
      }
      const menu = popup.addMenu();
      if (!menu) return;
      if (at !== undefined) c.mention = { at, query: "" };
      const now = c.mention, caret = field.selectionStart;
      if (!now) return;
      const words = field.value.slice(now.at + 1, caret);
      if (!"@＠".includes(field.value[now.at] ?? " ") || caret <= now.at || /\s/.test(words)) { c.close(); c.mention = null; return; }
      if (at === undefined && words === now.query && (c.open === menu || !words)) return;
      now.query = words; now.found = undefined;
      const glyph = own ? "file" : "package";
      // A bare `@` has nothing to look for yet (the search takes one word at least): the menu waits for it. A page's own `@` lists
      // what it has from the first keystroke (Coding: the workspace's files).
      if (!words && !own && !options.mentionChoices) { c.close(); c.mention = now; return; }
      const draw = () => drawMention(now, glyph);
      draw();
      later(() => c.mention === now, 250, () => void c.queries.latest(
        async (aborted): Promise<readonly (SearchHit | ComposerMention | ComposerChoiceMention)[]> => {
          if (own) return own(words, aborted);
          const [choices, hits] = await Promise.all([options.mentionChoices?.(words, aborted) ?? [],
            words ? mentionSearchHits(words, aborted, body => http()!<SearchQueryResponse>(route("/api/search/query"), { body, signal: aborted })) : []]);
          return [...choices, ...hits];
        },
        (found) => { now.found = found; draw(); },
        (error) => { const fallback = c.fill(labels.unavailable, { name: "@" }); now.found = own ? (http()?.text?.(error, fallback) || fallback) : fallback; draw(); },
      ));
    },
    mentioned(index) {
      const now = c.mention, hit = now && Array.isArray(now.found) ? now.found[index] : undefined;
      if (!now || !hit || "take" in hit || ("pick" in hit && hit.disabled)) return null;
      const end = now.at + 1 + now.query.length;
      field.value = field.value.slice(0, now.at) + field.value.slice(end);
      field.setSelectionRange(now.at, now.at);
      c.close();
      return hit;
    },
    takeMention(index, taken) {
      const now = c.mention, hit = now && Array.isArray(now.found) ? now.found[index] : undefined;
      if (!now || !hit || !("take" in hit)) return false;
      if (now.taking) return true;
      now.taking = true;
      const own = hit as ComposerMention, words = now.query;
      // One take at a time, ended with the menu or by the next keystroke: a pick that comes back after either puts nothing in. The words it
      // was chosen for are kept as they were then (a keystroke changes `now.query` in place), so only those words, still there, give way.
      void c.queries.latest<ComposerMentionPick>(
        aborted => own.take(aborted).finally(() => { delete now.taking; }),
        (pick) => {
          const end = now.at + 1 + words.length;
          if (c.mention !== now || now.query !== words || !"@＠".includes(field.value[now.at] ?? " ") || field.value.slice(now.at + 1, end) !== words) return;
          field.value = field.value.slice(0, now.at) + field.value.slice(end);
          field.setSelectionRange(now.at, now.at);
          c.close();
          taken(pick, now.at);
        },
        (error) => {
          if (c.mention !== now) return;
          const fallback = c.fill(labels.unavailable, { name: "@" });
          now.found = http()?.text?.(error, fallback) || fallback;
          drawMention(now, "file");
        },
      );
      return true;
    },
  };
}

export function composerMenus(c: Composer): ComposerMenus {
  const { field, labels, options, signal } = c;
  let timer = 0, sourceRequest = 0;
  const { cancel: cancelPicker, open: openParentPicker } = createParentPickerBridge(c);
  const popup = createMenuPopup(c, cancelPicker, () => clearTimeout(timer));
  const { typedMenu, rows, addMenu, activate, show } = popup;
  /** A list that arrives while a row of the open menu is pressed is drawn after the press, which still acts on the row it began on. */
  const settled = afterPress((target) => Boolean(c.open?.contains(target)), signal);
  /** One query at a time: after `wait`, unless the menu it was for has gone; the next one aborts it. */
  const later = (still: () => boolean, wait: number, run: () => void) => { c.queries.end(); clearTimeout(timer); timer = window.setTimeout(() => { if (still()) run(); }, wait); };

  function drawAdd(focus = true) {
    const menu = addMenu();
    if (!menu) return;
    if (c.picking) return show(menu, renderComposerPick(labels, c.picking.source, c.picking.query, c.picking.found), focus);
    const commands = (!c.typed && c.open === menu ? c.shownCommands : undefined) ?? options.commands ?? [];
    if (c.typed) return show(menu, renderComposerCommands(labels, narrowComposerCommands(commands, c.typed), options.commandMenu, !c.typed.replace(/^[/、]/u, "").trim()), false, commands);
    const sourcesPart = !c.offersSources ? ("unavailable" as const)
      : parentPicker() ? ("parent" as const)
      : c.sources === undefined ? undefined : c.sources;
    show(menu, renderComposerAddMenu(labels, { files: Boolean(options.attachments), ...(sourcesPart === undefined ? {} : { sources: sourcesPart }),
      ...(c.toolsInAdd ? { controls: options.controls ?? [] } : {}), commands }), focus, commands);
  }
  c.redrawAdd = () => settled(() => { if (!signal.aborted && c.open === addMenu() && !c.picking && !c.typed && !c.mention) drawAdd(false); });
  function redrawPick(source: Source) {
    if (!c.picking) return;
    const list = c.open?.querySelector(".mw-menu__group"), fresh = document.createElement("template");
    fresh.innerHTML = renderComposerPick(labels, source, c.picking.query, c.picking.found);
    const group = fresh.content.querySelector(".mw-menu__group");
    if (list && group) list.replaceWith(group);
  }
  const mentions = createMentionActions(c, popup, later, openParentPicker);
  return {
    openAdd(focus, toggle = false, opener) {
      if (toggle && c.open === addMenu()) return c.close(true);
      if (c.offersSources && !c.typed && parentPicker() && !options.attachments
        && !(c.toolsInAdd && options.controls?.length) && !options.commands?.some(cmd => cmd.add !== false)) {
        c.close();
        openParentPicker("sources", opener);
        return;
      }
      drawAdd(focus);
      if (!c.offersSources || c.typed || parentPicker()) return;
      // Read on every opening (BL-composer-source-refresh): a source switched off, removed or no longer granted leaves the menu the
      // next time it opens. What was read last is shown meanwhile, and the menu is drawn again only when the list changed.
      const request = ++sourceRequest, before = JSON.stringify(c.sources ?? null);
      http()?.<{ sources: Source[] }>(route("/api/composer/sources"), { body: { layer: options.kind }, signal })
        .then((found) => found.sources, () => "unavailable" as const)
        .then((sources) => settled(() => {
          if (request !== sourceRequest) return;
          c.sources = sources; // with the drawing: a row is picked by its place in this list
          if (!signal.aborted && !c.picking && !c.typed && c.open === addMenu() && JSON.stringify(c.sources) !== before) drawAdd(false);
        }));
    },
    openParentSources(opener) {
      c.close();
      openParentPicker("sources", opener);
    },
    narrow() { if (c.open === addMenu() && c.typed && !c.picking) drawAdd(false); },
    toggleDelivery(toggle) {
      const menu = toggle.parentElement!.querySelector<HTMLElement>("[data-compose-menu]")!;
      if (c.open === menu || !c.ai) return c.close(true);
      const choices = composerDeliveries(c.running, c.ai.delivery?.(), c.ai.labels.unsupported);
      // Idle, the ordinary choice is the plain Send (a new turn); the target may still take 下一轮再做 (2026-11-09 audit fix).
      const deliveryLabels = c.running ? c.ai.labels : { ...c.ai.labels, modes: { ...c.ai.labels.modes,
        "next-boundary": { name: c.labels.send, title: c.labels.sendTitle, description: "" } } };
      show(menu, renderComposerDeliveryMenu(c.id, deliveryLabels, c.running ? choices : { ...choices, "next-boundary": { available: true } }, mac));
    },
    pick(source) {
      c.picking = { source, query: "" };
      drawAdd();
      const ask = (words: string, wait: number) => later(() => c.picking?.source === source, wait, () => void c.queries.latest(
        (aborted) => { const near = options.near?.(); return http()!<{ items: ComposerPickItem[] }>(route("/api/composer/pick"), { body: {
          layer: options.kind, capability_id: source.capability_id, provider_id: source.provider_id, query: words, limit: 20,
          ...(near ? { near: { ...near, plugin_id: near.plugin_id || c.root.closest<HTMLElement>("[data-plugin-owner]")?.dataset.pluginOwner || document.body.dataset.pluginId } } : {}) }, signal: aborted }); },
        (found) => { if (c.picking?.source === source) { c.picking.found = found.items; redrawPick(source); } },
        () => { if (c.picking?.source === source) { c.picking.found = c.fill(labels.unavailable, { name: `${source.provider} · ${source.title}` }); redrawPick(source); } },
      ));
      ask("", 0);
      c.open?.querySelector<HTMLInputElement>("[data-composer-query]")?.addEventListener("input", (event) => {
        if (!c.picking) return;
        c.picking.query = (event.target as HTMLInputElement).value; c.picking.found = undefined; redrawPick(source); ask(c.picking.query, 250);
      }, { signal });
    },
    ...mentions,
    /** A `/` typed on an empty line (and the words after it) is taken out once its menu chose something. */
    untype() {
      if (!c.typed) return;
      const at = field.selectionStart, before = field.value.slice(0, at);
      if (before.endsWith(c.typed)) { field.value = before.slice(0, -c.typed.length) + field.value.slice(at); field.setSelectionRange(at - c.typed.length, at - c.typed.length); }
      c.typed = "";
    },
    step(delta) {
      if (!typedMenu()) return false;
      const list = rows(), at = list.findIndex((row) => row.hasAttribute("data-active"));
      if (list.length) activate(list[at < 0 ? (delta > 0 ? 0 : list.length - 1) : (at + delta + list.length) % list.length]);
      return true;
    },
    take() {
      const row = typedMenu() ? c.open!.querySelector<HTMLElement>("[data-active]") : null;
      if (!row) return false;
      row.click();
      return true;
    },
  };
}
