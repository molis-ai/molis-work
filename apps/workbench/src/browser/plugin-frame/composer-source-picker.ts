import { mentionSearchHits, searchHitCaption } from "@molis-ai/molis-work-design-system/browser";
import type { ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { SearchHit, SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { ComposerDown, ComposerSourcePickItem, ComposerSourcePickerUp } from "./composer-bridge.js";
import { fallbackGestureCheck, type FrameGestureCheck } from "./interaction-credential.js";
import type { FramePack, FrameScope } from "./types.js";

interface ListedSource {
  readonly capability_id: string;
  readonly provider_id: string;
  readonly provider: string;
  readonly title: string;
}

const MAX_TEXT = 200;
const text = (value: unknown, fallback: string): string =>
  typeof value === "string" && value.trim() ? value.slice(0, MAX_TEXT) : fallback;
const sourceLabel = (source: ListedSource): string =>
  source.provider === source.title ? source.title : `${source.provider} · ${source.title}`;

function clampAnchor(
  frame: HTMLIFrameElement,
  anchor: { readonly left?: unknown; readonly top?: unknown; readonly width?: unknown; readonly height?: unknown } | undefined,
): { left: number; top: number } {
  const box = typeof frame.getBoundingClientRect === "function"
    ? frame.getBoundingClientRect()
    : { left: 0, top: 0, width: 400, height: 300 };
  const relLeft = typeof anchor?.left === "number" && Number.isFinite(anchor.left) ? Math.max(0, Math.min(anchor.left, box.width)) : 12;
  const relTop = typeof anchor?.top === "number" && Number.isFinite(anchor.top) ? Math.max(0, Math.min(anchor.top, box.height)) : 12;
  const vw = typeof window !== "undefined" && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 800;
  return {
    left: Math.max(8, Math.min(Math.round(box.left + relLeft), Math.max(8, vw - 300))),
    top: Math.max(8, Math.min(Math.round(box.top + relTop), Math.max(8, vh - 260))),
  };
}

function sanitizeNear(raw: unknown, pluginId: string): { kind: string; id: string; plugin_id: string } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { kind, id } = raw as { kind?: unknown; id?: unknown };
  if (typeof kind !== "string" || !kind || kind.length > MAX_TEXT || typeof id !== "string" || !id || id.length > MAX_TEXT) return undefined;
  // Always stamp the frame's own plugin_id so a framed page can never claim another owner's near object (S-composer-source-call).
  return { kind, id, plugin_id: pluginId };
}

/**
 * Parent-hosted `+` source and `@` mention picker overlay for local framed (`srcdoc`) composers (`SLIM-17` / `A-12`,
 * `S-composer-source-call` item 5, `C-11`):
 * - Opening requires a visible frame, a real human gesture credential, and a live page grant (`plugin-page-check`).
 * - `/api/composer/sources`, `/api/composer/pick`, and `/api/search/query` execute strictly inside the trusted parent document.
 *   Raw source lists, pick lists, and search hits stay in the parent overlay DOM and NEVER cross `MessagePort` to the frame.
 * - Typing in the parent search input runs directly inside the parent document with zero child gesture exhaustion.
 * - Only when the human explicitly picks an item in the parent overlay does the parent verify `plugin-page-check` (`C-09`) and
 *   return that single selected `MaterialRef` (without search snippets).
 */
export function pageComposerSourcePicker(
  port: MessagePort,
  scope: FrameScope,
  frame: HTMLIFrameElement,
  pack: FramePack,
  pageId: string,
  route: (path: string) => string,
  visible: () => boolean,
  consumeGesture: FrameGestureCheck = fallbackGestureCheck,
  options?: { readonly debounceMs?: number },
): (message: ComposerSourcePickerUp) => void {
  const debounceMs = options?.debounceMs ?? 250;
  let active: {
    readonly call: number;
    readonly controller: AbortController;
    close(picked: ComposerSourcePickItem | null): void;
  } | null = null;

  const reply = (call: number, picked: ComposerSourcePickItem | null) => {
    if (scope.alive) port.postMessage({ type: "composer-picker-done", call, picked } satisfies ComposerDown);
  };
  const closeActive = (picked: ComposerSourcePickItem | null = null) => {
    const current = active;
    if (!current) return;
    active = null;
    current.close(picked);
  };
  scope.own(() => closeActive(null));
  scope.whenVisible(() => () => closeActive(null));

  return (message: ComposerSourcePickerUp) => {
    const call = message.call;
    if (!Number.isSafeInteger(call) || call <= 0) return;
    if (message.type === "composer-picker-close") {
      if (active?.call === call) closeActive(null);
      return;
    }
    if (message.type !== "composer-picker-open") return;
    closeActive(null);
    const mode = message.mode === "mention" ? "mention" : message.mode === "sources" ? "sources" : null;
    const layer = message.layer === "plain" ? "plain" : "ai";
    if (!mode || !pageId || !scope.visible || !visible() || frame.hidden || !consumeGesture(message.credential)) {
      reply(call, null);
      return;
    }

    const ui = (key: string): string => globalThis.t.text(key);
    const labels = {
      searching: text(message.labels?.searching, ui("workbench.picker.searching")),
      nothing: text(message.labels?.nothing, ui("workbench.picker.nothing-found")),
      unavailable: text(message.labels?.unavailable, ui("common.error.unavailable")),
      title: text(message.labels?.title, mode === "mention" ? "@" : ui("workbench.picker.add")),
      back: ui("common.control.back"),
    };
    const initialQuery = typeof message.query === "string" ? message.query : "";
    const near = sanitizeNear(message.near, pack.plugin_id);
    const position = clampAnchor(frame, message.anchor);
    const priorFocus = document.activeElement;

    const controller = new AbortController();
    const sessionSignal = AbortSignal.any([scope.signal, controller.signal]);
    let queryAbort: AbortController | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let overlay: HTMLDivElement | null = null;
    let closed = false;
    let imeComposing = false;
    let dismissedOutside = false;

    const isComposing = (event: Event): boolean => {
      const ke = event as KeyboardEvent;
      return Boolean(imeComposing || ke.isComposing || ke.keyCode === 229 || ke.key === "Process");
    };

    const clearQuery = () => {
      if (debounceTimer !== null) { clearTimeout(debounceTimer); debounceTimer = null; }
      queryAbort?.abort();
      queryAbort = null;
    };

    const onKeyDown = (event: Event) => {
      if (isComposing(event)) return;
      const key = (event as KeyboardEvent).key;
      if (key === "Escape") { event.preventDefault?.(); closeActive(null); }
    };
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (overlay && target && typeof overlay.contains === "function" && !overlay.contains(target)) {
        dismissedOutside = true;
        closeActive(null);
      }
    };

    const cleanupDom = () => {
      clearQuery();
      imeComposing = false;
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      overlay?.remove();
      overlay = null;
    };

    const restoreFocus = () => {
      if (dismissedOutside || !scope.alive || !scope.visible || !visible() || frame.hidden) return;
      const target = priorFocus && priorFocus !== document.body && (!overlay || (priorFocus !== overlay && !overlay.contains?.(priorFocus)))
        ? priorFocus
        : frame;
      const focusable = target as { focus?: (options?: FocusOptions) => void; isConnected?: boolean } | null;
      if (focusable && focusable.isConnected !== false && typeof focusable.focus === "function") {
        focusable.focus({ preventScroll: true });
        if (target === frame) frame.contentWindow?.focus?.();
      } else if (typeof frame.focus === "function") {
        frame.focus({ preventScroll: true });
        frame.contentWindow?.focus?.();
      }
    };

    const finish = (picked: ComposerSourcePickItem | null) => {
      if (closed) return;
      closed = true;
      const hadOverlay = overlay !== null;
      controller.abort();
      cleanupDom();
      if (hadOverlay) restoreFocus();
      reply(call, picked);
    };

    const session = { call, controller, close: finish };
    active = session;

    const confirmPick = (picked: ComposerSourcePickItem) => {
      if (closed || active !== session) return;
      clearQuery();
      void (async () => {
        try {
          if (!scope.alive || !scope.visible || !visible() || frame.hidden) { closeActive(null); return; }
          await molisWorkRequest(route("/api/host/plugin-page-check"), {
            body: {}, scope, signal: sessionSignal, headers: { "x-molis-plugin-page": pageId },
          });
          scope.assertCurrent(sessionSignal);
          if (active === session && !closed && scope.visible && visible() && !frame.hidden) closeActive(picked);
          else if (active === session) closeActive(null);
        } catch {
          if (active === session) closeActive(null);
        }
      })();
    };

    const makeLine = (value: string) => {
      const p = document.createElement("p");
      p.className = "mw-composer__line";
      p.setAttribute("role", "status");
      p.textContent = value;
      return p;
    };

    const makeMenuItem = (label: string, description: string | undefined, onChoose: () => void, attrs: Record<string, string>) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-menu__item";
      button.setAttribute("role", "menuitem");
      for (const [k, v] of Object.entries(attrs)) button.setAttribute(k, v);
      const titleSpan = document.createElement("span");
      titleSpan.className = "mw-menu__item-label";
      titleSpan.textContent = label;
      button.append(titleSpan);
      if (description) {
        const descSpan = document.createElement("span");
        descSpan.className = "mw-menu__item-description";
        descSpan.textContent = description;
        button.append(descSpan);
      }
      button.addEventListener("click", onChoose);
      return button;
    };

    const mountOverlay = () => {
      const root = document.createElement("div");
      root.className = "mw-menu mw-composer-frame-picker";
      root.setAttribute("role", "dialog");
      root.setAttribute("data-composer-frame-picker", mode);
      root.setAttribute("aria-label", labels.title);
      root.style.position = "fixed";
      root.style.zIndex = "1200";
      root.style.left = `${position.left}px`;
      root.style.top = `${position.top}px`;
      root.style.minWidth = "240px";
      root.style.maxWidth = "340px";
      root.style.maxHeight = "min(360px, 60vh)";
      root.style.overflow = "auto";
      document.body.append(root);
      overlay = root;
      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("pointerdown", onPointerDown, true);
      return root;
    };

    const runQuery = <T>(work: (signal: AbortSignal) => Promise<T>, onResult: (value: T) => void, onError: () => void, wait: number) => {
      clearQuery();
      const start = () => {
        if (closed || active !== session) return;
        const current = new AbortController();
        queryAbort = current;
        const combined = AbortSignal.any([sessionSignal, current.signal]);
        void work(combined).then(
          (value) => { if (!closed && active === session && queryAbort === current && !combined.aborted) onResult(value); },
          () => { if (!closed && active === session && queryAbort === current && !combined.aborted) onError(); },
        );
      };
      if (wait <= 0) start();
      else debounceTimer = setTimeout(start, wait);
    };

    const renderSearchable = (
      root: HTMLDivElement,
      placeholder: string,
      preset: string,
      onBack: (() => void) | null,
      search: (query: string, signal: AbortSignal) => Promise<readonly { title: string; hint?: string; choose(): void }[]>,
      runWhenEmpty: boolean,
    ) => {
      root.replaceChildren();
      const header = document.createElement("div");
      header.className = "mw-composer__query";
      if (onBack) {
        const back = document.createElement("button");
        back.type = "button";
        back.className = "mw-btn mw-btn--ghost mw-btn--sm";
        back.setAttribute("data-composer-picker-back", "");
        back.setAttribute("aria-label", labels.back);
        back.setAttribute("title", labels.back);
        back.textContent = "←";
        back.addEventListener("click", onBack);
        header.append(back);
      }
      const input = document.createElement("input");
      input.type = "search";
      input.className = "mw-input";
      input.setAttribute("data-composer-picker-query", "");
      input.setAttribute("aria-label", placeholder);
      input.placeholder = placeholder;
      input.value = preset;
      header.append(input);
      const group = document.createElement("div");
      group.className = "mw-menu__group";
      group.setAttribute("role", "menu");
      root.append(header, group);

      let activeIndex = 0;
      const items = () => [...group.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];
      const highlight = (index: number) => {
        const buttons = items();
        activeIndex = buttons.length ? ((index % buttons.length) + buttons.length) % buttons.length : 0;
        buttons.forEach((btn, idx) => {
          if (idx === activeIndex) btn.setAttribute("data-active", "");
          else btn.removeAttribute("data-active");
        });
      };

      const trigger = (query: string, wait: number) => {
        if (!runWhenEmpty && !query.trim()) {
          clearQuery();
          group.replaceChildren(makeLine(labels.nothing));
          return;
        }
        group.replaceChildren(makeLine(labels.searching));
        runQuery(
          (signal) => search(query, signal),
          (rows) => {
            group.replaceChildren();
            if (!rows.length) { group.append(makeLine(labels.nothing)); return; }
            rows.forEach((row, idx) => {
              group.append(makeMenuItem(row.title, row.hint, row.choose, { "data-composer-picker-item": String(idx) }));
            });
            highlight(0);
          },
          () => { group.replaceChildren(makeLine(labels.unavailable)); },
          wait,
        );
      };

      imeComposing = false;
      input.addEventListener("compositionstart", () => { imeComposing = true; });
      input.addEventListener("compositionend", () => { imeComposing = false; });
      input.addEventListener("input", () => trigger(input.value, debounceMs));
      input.addEventListener("keydown", (event: Event) => {
        if (isComposing(event)) return;
        const key = (event as KeyboardEvent).key;
        if (key === "ArrowDown") { event.preventDefault?.(); highlight(activeIndex + 1); }
        else if (key === "ArrowUp") { event.preventDefault?.(); highlight(activeIndex - 1); }
        else if (key === "Enter") {
          const current = items()[activeIndex];
          if (current) { event.preventDefault?.(); current.click(); }
        }
      });
      input.focus?.();
      trigger(preset, 0);
    };

    const renderSourcePick = (root: HTMLDivElement, source: ListedSource, backToSources: () => void) => {
      const label = sourceLabel(source);
      renderSearchable(
        root,
        label,
        initialQuery,
        backToSources,
        async (query, signal) => {
          const found = await molisWorkRequest<{ items?: ComposerPickItem[] }>(route("/api/composer/pick"), {
            body: { layer, capability_id: source.capability_id, provider_id: source.provider_id, query, limit: 20, ...(near ? { near } : {}) },
            scope,
            signal,
          });
          return (Array.isArray(found?.items) ? found.items : []).map((item) => ({
            title: item.title,
            ...(item.hint ? { hint: item.hint } : {}),
            choose: () => confirmPick({
              title: item.title,
              from: label,
              material: {
                kind: "material",
                ref: item.ref,
                title: item.title,
                source: { capability_id: source.capability_id, provider_id: source.provider_id },
              },
            }),
          }));
        },
        true,
      );
    };

    const renderSourcesList = (root: HTMLDivElement) => {
      root.replaceChildren(makeLine(labels.searching));
      runQuery(
        (signal) => molisWorkRequest<{ sources?: ListedSource[] }>(route("/api/composer/sources"), { body: { layer }, scope, signal }),
        (found) => {
          const sources = Array.isArray(found?.sources) ? found.sources : [];
          root.replaceChildren();
          if (!sources.length) { root.append(makeLine(labels.nothing)); return; }
          const group = document.createElement("div");
          group.className = "mw-menu__group";
          group.setAttribute("role", "menu");
          sources.forEach((source, idx) => {
            group.append(makeMenuItem(sourceLabel(source), undefined, () => renderSourcePick(root, source, () => renderSourcesList(root)), {
              "data-composer-picker-source": String(idx),
            }));
          });
          root.append(group);
          group.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus?.();
        },
        () => { root.replaceChildren(makeLine(labels.unavailable)); },
        0,
      );
    };

    const renderMention = (root: HTMLDivElement) => {
      renderSearchable(
        root,
        labels.title,
        initialQuery,
        null,
        async (query, signal) => {
          const hits = await mentionSearchHits(query, signal, body =>
            molisWorkRequest<SearchQueryResponse>(route("/api/search/query"), { body, scope, signal }));
          return hits.map((hit: SearchHit) => ({
            title: hit.title,
            hint: searchHitCaption(hit, globalThis.t.text),
            // Return only the human-selected MaterialRef without private search snippet text (C-11 / S-composer-source-call item 5).
            choose: () => confirmPick({
              title: hit.title,
              from: hit.plugin_title,
              material: {
                kind: "material",
                ref: { subject: hit.subject, pin: { mode: "current", read_revision: hit.revision } },
                title: hit.title,
                source: hit.source,
              },
            }),
          }));
        },
        false,
      );
    };

    void (async () => {
      try {
        await molisWorkRequest(route("/api/host/plugin-page-check"), {
          body: {}, scope, signal: sessionSignal, headers: { "x-molis-plugin-page": pageId },
        });
        scope.assertCurrent(sessionSignal);
        if (closed || active !== session) return;
        if (!scope.visible || !visible() || frame.hidden) { closeActive(null); return; }
        const root = mountOverlay();
        if (mode === "sources") renderSourcesList(root);
        else renderMention(root);
      } catch {
        if (active === session) closeActive(null);
      }
    })();
  };
}
