import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { DraftStore, FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { AnswerFlags, Domain, Draft, DraftSummary, Link, Material, Preview, Receipt, Reference, Source } from "../types.js";

/** What Cognia's page takes from the workbench's client host: the fields it uses, nothing it declares for itself. */
export type CogniaClientHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "root" | "onRefresh" | "scope" | "route" | "pluginRoute" | "pluginId" | "confirm" | "returns" | "drafts" | "showToast">;

/** A material as the list shows it: no body, and the sentence a search found. */
export type Summary = Omit<Material, "body" | "frontmatter"> & { excerpt: string };

/** Loaded rows, directory controls and model availability for this view. */
export interface Workspace {
  materials: Summary[];
  domains: Domain[];
  sources: Source[];
  drafts: DraftSummary[];
  ai_available: boolean;
  ai_unavailable_reason: string | null;
}
/** One material opened for reading, with the links it makes and receives and the sources it cites. */
export interface Detail extends AnswerFlags { material: Material; current_revision: number | null; outgoing: Link[]; incoming: Material[]; references: Reference[] }

/** Where the reader was before a link or a citation was followed. */
export type Place = { readonly material: string; readonly revision?: number } | { readonly draft: string };

/** What the model is asked: a question to a domain, or a few chosen materials (fixed versions) to put together. */
export type AskInput = { readonly mode: "query"; readonly question: string; readonly domain_id: string }
  | { readonly mode: "synthesize"; readonly question: string; readonly material_refs: readonly { readonly id: string; readonly revision: number }[] };
/**
 * One ask under way or failed, as its own row above the drafts. `key` is its one-time key: the same ask sent again carries the same
 * one until a draft comes back, so it never makes a second draft.
 */
export interface Ask { readonly title: string; readonly input: AskInput; readonly key: string; readonly row: HTMLElement; control: AbortController | null }

/** What a sheet holds. */
export interface Words { readonly title: string; readonly body: string; readonly domain: string }
/**
 * The sheet being written on: a material of the library (`id`), or a new one until its first save. `base` is what the library holds,
 * `left` what the sheet held when it was put away. One save is out at a time (`saving`).
 */
export interface Editing { id: string | null; kept: FormDraft; base: Words; left?: Words; saving: boolean; /** Says again what the sheet holds: the words changed, or whether they are kept did. */ follow(): void }

/** The page's state and the few things every part of it needs. The parts (list, reader, editor, dialogs, asks) each own their DOM. */
export interface CogniaPage {
  readonly host: CogniaClientHost;
  readonly root: HTMLElement;
  readonly api: CogniaApi;
  readonly work: PageWork;
  readonly drafts: DraftStore;
  readonly dialog: HTMLDialogElement;
  state: Workspace;
  picks: Set<string>;
  /** Draws the rows' selection and the bar that goes with it. */
  paintPicks(): void;
  /** The material open in the reader, and what came with it. */
  cur: Detail | null;
  fixedRevision?: number;
  /** The reader's markup as last drawn: a refresh that finds the same leaves the page alone. */
  drawn: string;
  /** The draft open in the reader. */
  draft: Draft | null;
  editing: Editing | null;
  trail: Place[];
  asks: Ask[];
  /** Back from the settings with the model they went for: the ask line says so until something else is typed. */
  modelReady: boolean;
  /** True after the list loaded at least once. */
  loaded: boolean;
  /** The line at the foot of the page is about a list load that failed: the next one that works takes it away. */
  listFailed: boolean;
  /** Counts the list loads; an answer that is not the latest is dropped. */
  seq: number;
  nextCursor: string | null;
  filterKey: string;
  /** A newer selection or a return to the list cancels the reader's pending request. */
  opening?: AbortController;
  timer: number | undefined;
  listScroll: number;
  listFocus: string | null;
}

/** One request to Cognia's library routes; `path` is relative to `/library`. A body makes it a POST. `key` is the write's one-time key. */
export type CogniaApi = <T>(path: string, body?: unknown, signal?: AbortSignal, key?: string) => Promise<T>;

export type { Domain, Draft, DraftSummary, Link, Material, Preview, Receipt, Reference, Source };
export type { ImportEntry } from "../types.js";
