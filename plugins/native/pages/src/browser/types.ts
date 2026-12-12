import type { UiClientTranslate as Translate, UiPageMessages, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PagesBody, PagesFolder, PagesRecord } from "../contract.js";
import type * as EditorModule from "../editor-browser.js";

export type { Translate, PagesBody, PagesFolder, PagesRecord };

/** The editor's public surface: inlined into Pages' own client bundle (`/assets/molis-work-plugins/<plugin_uuid>.js`), which puts it on `window`. */
export type PagesEditorApi = typeof EditorModule;
export type PagesEditor = EditorModule.PagesEditorHandle;

declare global {
  interface Window {
    MolisWorkPagesEditor: PagesEditorApi;
  }
}

/** What the workbench hands the Pages client: the shared host fields it uses, and the page frame's own messages and lifetime. */
export interface PagesHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "drafts" | "realtime" | "onRefresh" | "route" | "pluginRoute" | "pluginId" | "projectId" | "readRefusal" | "confirmBox" | "invokeAction" | "download" | "printDocument"> {
  readonly surfaceFor?: UiPluginClientHost<HTMLElement, HTMLDialogElement>["surfaceFor"];
  /** The contextual side view of the comments, not the document page. */
  readonly side?: boolean;
  readonly messages: UiPageMessages;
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
