import { createElement, requiredQuery, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiClientTranslate as Translate, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PagesBody, PagesFolder, PagesRecord } from "../contract.js";
import type * as EditorModule from "../editor-browser.js";

/** The icon sprite entry the design system draws (`#icon-<name>`). */
export const ICON = (name: string) => svgIcon(name);

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  return createElement(tag, className);
}

/** The first `limit` whole characters of `value`: never half of one (an emoji is one character, two UTF-16 units), and reads no further than that. */
export function firstCharacters(value: string, limit: number): string {
  let end = 0, count = 0;
  for (const character of value) {
    if (count === limit) break;
    end += character.length;
    count += 1;
  }
  return value.slice(0, end);
}

export const required = requiredQuery(selector => `Pages page is missing ${selector}`);

/**
 * The workbench acts for a press (a download, a move) within five seconds of it and drops what comes later without an answer. A page whose
 * own work took longer than this asks for another press, so it never says something was done that was not.
 */
export const PRESS_HOLDS_MS = 3_500;

export const stop = (event: Event) => { event.preventDefault(); event.stopPropagation(); };

/** The failure's HTTP status, when it has one. */

/** The text of a document node, paragraphs apart; a body that is not a document gives nothing. */
export function docText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const { type, text, content } = node as { type?: string; text?: unknown; content?: unknown };
  return typeof text === "string" ? text : Array.isArray(content) ? content.map(docText).join(type === "doc" ? "\n" : "") : "";
}

export function withCursor(path: string, cursor: string | null, size?: number): string {
  const query = new URLSearchParams();
  if (cursor !== null) query.set("cursor", cursor);
  if (size !== undefined) query.set("page_size", String(size));
  return query.size ? path + "?" + query : path;
}

/** Folder counts, local search and opening a comment by its mark all need the complete collection. */
export async function readAllPages<T>(path: string, read: (path: string) => Promise<Page<T>>, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    signal?.throwIfAborted();
    const page: Page<T> = await read(withCursor(path, cursor));
    signal?.throwIfAborted();
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

export type { Translate, PagesBody, PagesFolder, PagesRecord };

export type PagesEditorApi = typeof EditorModule;
export type PagesEditor = EditorModule.PagesEditorHandle;

/** What the workbench hands the Pages client: the shared host fields it uses, and the page frame's own messages and lifetime. */
export interface PagesHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "side" | "messages" | "drafts" | "realtime" | "onRefresh" | "route" | "pluginRoute" | "pluginId" | "projectId" | "readRefusal" | "confirmBox" | "invokeAction" | "download" | "printDocument" | "loadMedia" | "recordSelected"> {
  readonly surfaceFor?: UiPluginClientHost<HTMLElement, HTMLDialogElement>["surfaceFor"];
  readonly mountPluginClient?: (root: HTMLElement) => PagesLifetime | null;
}

/** The part of the mount scope the page uses: the signal that ends with the page, and the cleanups to run then. */
export interface PagesLifetime {
  readonly signal?: AbortSignal;
  own(cleanup: () => void): unknown;
}

/** One request to the Pages routes; `tail` follows `/pages`. Without a `body` a GET reads; with one a POST writes. */
export type PagesRequest = <T>(method: "GET" | "POST", tail: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

export interface Goal { readonly id: string; readonly title: string }

/**
 * What an edit is saved from: the open document's title and body at the editing revision it was taken at, and the document
 * as the page last read it (`server_version`, `base`), which the save merges against (roadmap item 75).
 */
export interface Draft {
  readonly id: string;
  readonly title: string;
  readonly body: unknown;
  readonly version: number;
  readonly server_version: number;
  readonly baseTitle: string;
  readonly base: unknown;
}


export interface DocumentAnswer {
  readonly document: PagesRecord;
  readonly recovered?: boolean;
  readonly artifact?: unknown;
  /** The number of the version a pin answered. */
  readonly ordinal?: number;
}

/** The bar's and the Assistant's view of what the person has in hand here (`molis:surface-focus` detail). */
export interface SurfaceDetail {
  readonly context_id: string;
  readonly granularity: string;
  readonly screen?: { readonly rect: Readonly<Record<string, number>>; readonly placement?: string };
  readonly [key: string]: unknown;
}

/** The result a placement or version announces to the workbench. */
export interface PlacedDetail {
  readonly verb: string;
  readonly title: string;
  readonly object?: { readonly kind: string; readonly id: string };
  readonly file?: { readonly name: string; readonly format: string };
  readonly artifact?: unknown;
  /** The number of the version a pin answered. */
  readonly ordinal?: number;
  readonly note?: string;
}

export { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
