/// <reference lib="dom" />

import { SAFE_HTML_CONTENT_TAGS as CONTENT_TAGS, SAFE_HTML_NON_TEXT_TAGS as NON_TEXT_TAGS } from "@molis-ai/molis-work-contracts/platform/html-sanitize";
import type { ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PAGE_PRESS_HEADER, UiFailureSteps, UiPluginClientHost, UiRequestScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbortError } from "../errors.js";

export { isAbortError };
export const isAbort = isAbortError;

/**
 * A page's failure toast (`molisWorkRequest.toast`), in the same frame as its request and its own steps, so the diagnostic ID and the
 * next step the failure names stay on it. Made the first time a failure is shown, gone with `scope`; a cancelled call shows nothing.
 */
export function createFailureToast(root: HTMLElement, scope: { readonly signal: AbortSignal }) {
  let target: HTMLElement | undefined;
  return (error: unknown, fallback?: string, steps?: UiFailureSteps): void => {
    if (scope.signal.aborted || isAbortError(error)) return;
    if (!target) {
      const toast = document.createElement("div");
      toast.className = "mw-toast mw-toast--host";
      toast.dataset.failureToast = "";
      toast.setAttribute("role", "status");
      root.append(toast);
      scope.signal.addEventListener("abort", () => toast.remove(), { once: true });
      target = toast;
    }
    molisWorkRequest.toast(target, error, fallback, { steps });
  };
}

export const statusOf = (error: unknown): number | undefined => (error as { status?: number } | null)?.status;
/** The person may no longer see what was read (signed out, refused or gone): a page stops showing it. After any other failed read it stays. */
export const accessLost = (error: unknown): boolean => [401, 403, 404].includes(statusOf(error) ?? 0);
export const codeOf = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;
/**
 * The next step a failure names (`UiRequestFailure.recovery`): branch on this, never on codes. A name the page has no branch for matches
 * none (as in the failure view), so this leaf needs no list of names and no import.
 */
export const stepOf = (error: unknown): ActionRecovery | null => {
  const step = (error as { recovery?: unknown } | null)?.recovery;
  return typeof step === "string" ? step as ActionRecovery : null;
};

/** Bind the page's missing-element diagnostic once, then query required parts of its markup. */
export function requiredQuery(missing: (selector: string) => string) {
  return <T extends Element = HTMLElement>(root: ParentNode, selector: string): T => {
    const node = root.querySelector<T>(selector);
    if (!node) throw new Error(missing(selector));
    return node;
  };
}

/** A one-line cell whose full text is also its tooltip. */
export function textCell(className: string, text: string): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = className;
  node.title = text;
  node.textContent = text;
  return node;
}

/**
 * Shows one folded run of a comparison (`renderDiff` with `fold_context`) and takes its opener away. A keyboard that was on the opener
 * goes on from the first line shown.
 */
export function revealDiffFold(rows: Element | null | undefined, fold: string): void {
  if (!rows) return;
  const opener = rows.querySelector(`[data-diff-unfold="${CSS.escape(fold)}"]`), shown = rows.querySelectorAll<HTMLElement>(`[data-diff-folded="${CSS.escape(fold)}"]`);
  const held = opener !== null && opener === opener.ownerDocument.activeElement;
  shown.forEach(row => { row.hidden = false; });
  opener?.closest("li")?.remove();
  if (!held || !shown[0]) return;
  shown[0].tabIndex = -1;
  shown[0].focus({ preventScroll: true });
}

/** Opens the folds of every comparison drawn in `root`, now or later. `onReveal` hears which one, for a page that redraws and opens it again. */
export function bindDiffFolds(root: Element, options: { readonly signal?: AbortSignal; onReveal?(fold: string): void } = {}): void {
  root.addEventListener("click", event => {
    const opener = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-diff-unfold]") : null, fold = opener?.dataset.diffUnfold;
    if (!opener || fold === undefined) return;
    revealDiffFold(opener.closest("ol"), fold);
    options.onReveal?.(fold);
  }, options.signal ? { signal: options.signal } : {});
}

/**
 * Puts `markup` into `target` only when it differs from what is there, and says whether it did. A repaint with nothing new keeps the
 * very nodes on screen, so a press under way when it lands still ends on the control it began on. The markup is compared as the page
 * writes it back (`data-x` reads back as `data-x=""`, `&quot;` in text as `"`), or a repaint would never look unchanged.
 */
export function setHtmlIfChanged(target: Element, markup: string): boolean {
  const next = target.ownerDocument.createElement("template"); next.innerHTML = markup;
  if (target.innerHTML === next.innerHTML) return false;
  target.replaceChildren(next.content);
  return true;
}

type PluginRequestHost = Pick<UiPluginClientHost, "pluginRoute"> & Partial<Pick<UiPluginClientHost, "route" | "readRefusal">>;

export type PluginRequestMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface PluginRequestOptions {
  fallback: string | ((method: PluginRequestMethod, path: string) => string);
  readonly codes?: Readonly<Record<string, () => string>>;
  readonly readRefusal?: boolean;
  readonly scope?: UiRequestScope;
  readonly project?: {
    id(): string;
    missing(): string;
    /** For routes that still declare a project field in both the query and the write body. */
    readonly includeInRequest?: boolean;
  };
}

/** The contract's header, spelled here because this entry imports nothing at run time. */
const PRESSED: typeof PAGE_PRESS_HEADER = "x-molis-work-press";
/** For a request made otherwise than by `pluginRequest` (a stream): says that the person has just pressed for it, as its `pressed` does. */
export const PRESSED_HEADERS: Readonly<Record<string, string>> = { [PRESSED]: "1" };

/**
 * Adapt a page's JSON request (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`) to the Host request, preserving its failure object and cancellation.
 * `key` is the write's one-time key: give the same key when the same intent is sent again so a write whose reply was lost is refused as done.
 * `pressed`: this write is what the person has just pressed for. The workbench checks that they did, so that what a press may approve by itself
 * (`local_press` of `services.reviews`) runs at once, and that words of theirs in it are known as theirs (`PromptCall.person_words`); said without a press, it changes nothing.
 */
export function pluginRequest(host: PluginRequestHost, { fallback, codes: wordsByCode, readRefusal, scope, project }: PluginRequestOptions) {
  return async <T>(method: PluginRequestMethod, path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string, pressed?: boolean): Promise<T> => {
    const projectId = project?.id();
    if (project && !projectId) throw new Error(project.missing());
    let url = host.route && path.startsWith("/api/") ? host.route(path) : host.pluginRoute(path);
    const wireProject = project?.includeInRequest ? projectId : undefined;
    if (wireProject) url += (url.includes("?") ? "&" : "?") + "project_id=" + encodeURIComponent(wireProject);
    const fields = method !== "GET" && body !== undefined ? (wireProject ? { ...body, project_id: wireProject } : body) : undefined;
    const fallbackText = typeof fallback === "function" ? fallback(method, path) : fallback;
    try {
      return await molisWorkRequest<T>(url, { method, body: fields, scope, signal, fallback: fallbackText, ...(key ? { key } : {}), ...(pressed ? { headers: { [PRESSED]: "1" } } : {}) });
    } catch (error) {
      if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string" && !isAbortError(error)) {
        const code = codeOf(error), status = statusOf(error);
        const message = readRefusal && method === "GET" && status !== undefined ? host.readRefusal?.(status, code) : undefined;
        const translated = message || (code && wordsByCode && Object.hasOwn(wordsByCode, code) ? wordsByCode[code]?.() : undefined);
        if (translated) (error as { message: string }).message = translated;
      }
      throw error;
    }
  };
}

export interface BrowserPage<T> {
  readonly items: readonly T[];
  readonly next_cursor: string | null | undefined;
}

export interface CollectPagesOptions<T, P extends BrowserPage<T> = BrowserPage<T>> {
  readonly signal?: AbortSignal;
  /** Called after each page is fetched. Return `false` to stop pagination early. */
  readonly onPage?: (page: P, hasMore: boolean) => boolean | void | Promise<boolean | void>;
  /** Called if the server repeats a non-empty cursor. Defaults to throwing an Error; return `false` to stop cleanly instead. */
  readonly onRepeatCursor?: (cursor: string) => boolean | void;
}

/** Pure-JS browser cursor pagination helper (zero Node dependencies). Collects every page sequentially until `next_cursor` is nullish or `onPage` stops early. */
export async function collectPages<T, P extends BrowserPage<T> = BrowserPage<T>>(
  readPage: (cursor: string | null) => Promise<P>,
  options: CollectPagesOptions<T, P> = {},
): Promise<T[]> {
  const { signal, onPage, onRepeatCursor } = options;
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    signal?.throwIfAborted();
    const page = await readPage(cursor);
    signal?.throwIfAborted();
    for (const item of page.items) items.push(item);
    const rawNext = page.next_cursor;
    const next = rawNext === "" || rawNext === undefined ? null : rawNext;
    if (onPage && await onPage(page, next !== null) === false) break;
    if (next !== null) {
      if (typeof next !== "string" || seen.has(next)) {
        if (onRepeatCursor && typeof next === "string" && onRepeatCursor(next) === false) break;
        throw new Error("Repeated page cursor");
      }
      seen.add(next);
    }
    cursor = next;
  } while (cursor !== null);
  return items;
}

/** Native JSON read comparison: preserve toJSON and JSON.stringify's value rules.
 * Integer-shaped keys keep JavaScript's enumeration order; this is not signing text. */
export const jsonComparisonText = (value: unknown): string | undefined => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(name => [name, (item as Record<string, unknown>)[name]])) : item);

/** Shared content vocabulary for server rendering and browser consumption; the lists are the contracts'. */
export { CONTENT_TAGS, NON_TEXT_TAGS };

/** D0103: render returned content inertly; only presentation markup and explicit safe links survive. */
export function setContentHtml(target: Element, markup: string): void {
  const template = target.ownerDocument.createElement("template"); template.innerHTML = markup;
  const allowed = new Set<string>([...CONTENT_TAGS, ..."div span section header footer dl dt dd button mark svg use path line polyline rect circle".split(" ")]);
  const nonText = new Set<string>(NON_TEXT_TAGS.filter(tag => tag !== "svg"));
  const attrs = new Set("class title dir start aria-label aria-hidden role colspan rowspan align width height viewBox d fill stroke stroke-width stroke-linecap stroke-linejoin x y x1 y1 x2 y2 cx cy r points data-phase data-group data-kind data-mode data-sign data-path".split(" "));
  const elements = Array.from(template.content.querySelectorAll("*"));
  for (const element of elements) {
    const tag = element.localName;
    if (nonText.has(tag) || !["http://www.w3.org/1999/xhtml", "http://www.w3.org/2000/svg"].includes(element.namespaceURI ?? "")) { element.remove(); continue; }
    if (!allowed.has(tag)) { element.replaceWith(...Array.from(element.childNodes)); continue; }
    for (const attribute of Array.from(element.attributes)) {
      const { name, value } = attribute;
      if (name === "href" && tag === "use" && /^#icon-[a-z0-9-]+$/.test(value)) continue;
      if (name === "href" && tag === "a") {
        try { const url = new URL(value); if (url.protocol === "https:" || url.protocol === "http:") { element.setAttribute("href", url.href); continue; } }
        catch { /* A malformed or relative URL is not a content link. */ }
      }
      if (name === "open" && tag === "details") continue;
      if (name === "disabled" && tag === "button") continue;
      if (name === "style" && tag === "ol" && /^--diff-digits:\d{1,2}$/.test(value)) continue;
      if (["data-change-index", "data-diff-folded", "data-diff-unfold", "data-line"].includes(name) && /^\d{1,6}$/.test(value)) continue;
      // A citation's marker and the words it supports (ui/citations.ts): numbers and an empty flag only.
      if (["data-source-index", "data-source-line"].includes(name) && tag === "button" && /^\d{1,6}$/.test(value)) continue;
      if (name === "data-mw-claim" && tag === "span" && value === "") continue;
      if (name === "data-line-side" && ["before", "after"].includes(value)) continue;
      if (name === "data-action" && tag === "button" && value === "code.show-file") continue;
      if (name === "hidden" && tag === "li" && /^\d{1,6}$/.test(element.getAttribute("data-diff-folded") ?? "")) continue;
      if (["fill", "stroke"].includes(name) && !/^(?:none|currentColor|#[a-f0-9]{3,8})$/i.test(value)) { element.removeAttributeNode(attribute); continue; }
      if (!attrs.has(name) || attribute.namespaceURI !== null) element.removeAttributeNode(attribute);
    }
    if (tag === "button") element.setAttribute("type", "button");
    if (tag === "a") { element.setAttribute("target", "_blank"); element.setAttribute("rel", "noopener noreferrer"); }
  }
  target.replaceChildren(template.content);
}

/** The same boundary for a content fragment passed to a streaming or composite renderer. */
export function contentHtml(markup: string, ownerDocument: Document = document): string {
  const target = ownerDocument.createElement("div"); setContentHtml(target, markup); return target.innerHTML;
}

/** Status cell displaying a fixed version ordinal when positive, or an aria-hidden spacer otherwise. */
export function fixedVersionCell(ordinal: number | null | undefined, label: string, options?: { readonly tone?: "done" | "quiet" }): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = "mw-status mw-status--plain mw-entry-status";
  if (ordinal && ordinal > 0) {
    node.dataset.mwState = "saved";
    node.classList.add(`mw-status--${options?.tone ?? "done"}`);
    node.textContent = label;
  } else node.setAttribute("aria-hidden", "true");
  return node;
}

/** Append a ghost load-more button that disables itself while loading and re-enables on error. */
export function appendMoreButton(container: HTMLElement, label: string, load: () => Promise<void>, onError: (error: unknown) => void, datasetKey?: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mw-btn mw-btn--ghost";
  if (datasetKey) button.dataset[datasetKey] = "";
  button.textContent = label;
  button.addEventListener("click", () => {
    button.disabled = true;
    void load().catch(error => { button.disabled = false; onError(error); });
  });
  container.append(button);
  return button;
}

const escapeAttr = (value: string): string => value.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[ch] ?? ch);
/** Sprite glyph markup (`#icon-<name>`) without pulling in the server `/ui` bundle. */
export function svgIcon(name: string, className = ""): string {
  return `<svg${className ? ` class="${escapeAttr(className)}"` : ""} aria-hidden="true"><use href="#icon-${escapeAttr(name)}"></use></svg>`;
}
/** Create an HTML element with optional `className` and `textContent`. */
export function createElement<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
/** Read a `Blob` or `File` as a `data:` URL string. */
export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}
/** Parse a 24-hour clock input (`9`, `930`, `9:30`, `09:30`, `9：30`, `9.30`) into `HH:MM`, or `null` when invalid. */
export function parseClockTime(text: string): string | null {
  const match = /^(\d{1,2})(?:[:：.]?(\d{2}))?$/u.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]), minutes = Number(match[2] ?? 0);
  return hours < 24 && minutes < 60 ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}` : null;
}

/** Opens the conversation that does a piece of the plugin's work (`open` of `services.agents.read`), on the person's own press: the Assistant's over the page, any other beside it. */
export function openAgentWork(host: Pick<UiPluginClientHost, "openBeside">, { surface, id }: NonNullable<PluginAgentWork["open"]>): void {
  if (surface === "assistant") document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: id } }));
  else host.openBeside(surface, id);
}
