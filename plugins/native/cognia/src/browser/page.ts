import { OWN_SOURCES, ownSource } from "../filters.js";
export { OWN_SOURCES, ownSource, UNFILED } from "../filters.js";
import type { PluginDirectoryGrant } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import type { UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { afterPress, isAbort, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, type FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork, type PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { escapeHtml as esc, formatDirectoryDate, mountReadingIndex, renderButton, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AnswerFlags, Domain, Draft, DraftSummary, ImportEntry, Link, Material, Preview, Receipt, Recheck, Reference, Source } from "../types.js";

const uiText = globalThis.t;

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
  /** The conclusions whose materials say something else now. */
  rechecks: Recheck[];
  ai_available: boolean;
  ai_unavailable_reason: string | null;
}

/** One material opened for reading, with the links it makes and receives and the sources it cites. */
export interface Detail extends AnswerFlags { material: Material; current_revision: number | null; outgoing: Link[]; incoming: Material[]; references: Reference[] }

/** Where the reader was before a link or a citation was followed. */
export interface Viewport { top: number; start?: number; end?: number }
export type Place = ({ material: string; revision?: number } | { draft: string }) & {
  view: Viewport; cite?: string; beforePeek?: number; editing?: boolean; preview?: "preview" | "saved"; write?: Viewport; raw?: boolean;
};

/** What the model is asked: a question to a domain, a few chosen materials (fixed versions) to put together, or a conclusion to write again. */
export type AskInput = { readonly mode: "query"; readonly question: string; readonly domain_id: string }
  | { readonly mode: "synthesize"; readonly question: string; readonly material_refs: readonly { readonly id: string; readonly revision: number }[] }
  | { readonly mode: "synthesize"; readonly replaces: string };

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
export interface Editing {
  view?: Viewport;
  id: string | null;
  revision?: number;
  /** Bound once reading this form succeeds so typing cannot replace an unseen draft. */
  kept?: FormDraft;
  base: Words;
  left?: Words;
  saving: boolean;
  /** Until the draft's earlier version is known, editing can continue but saving would merge against the wrong text. */
  restoring?: "draft" | "version";
  /** Re-entered New while its previous submission was still waiting. */
  reopenedNew?: boolean;
  follow(): void;
}

/** One request to Cognia's library routes; `path` is relative to `/library`. A body makes it a POST. `key` is the write's one-time key. */
export type CogniaApi = <T>(path: string, body?: unknown, signal?: AbortSignal, key?: string) => Promise<T>;

/** The page's state and the few things every part of it needs. The parts (list, reader, editor, dialogs, asks) each own their DOM. */
export interface CogniaPage {
  readonly host: CogniaClientHost;
  readonly root: HTMLElement;
  readonly api: CogniaApi;
  readonly work: PageWork;
  readonly drafts: DraftStore;
  readonly dialog: HTMLDialogElement;
  proof?: { number: string; anchor: HTMLElement; view: Viewport; at: number };
  readonly outline: ReturnType<typeof mountReadingIndex>;
  state: Workspace;
  picks: Set<string>;
  /** Fixed versions shown when this page opened its draft form. */
  chosen: readonly Pick<Material, "id" | "revision" | "title">[];
  /** The person asked for every conclusion to look at again, not only the first few. */
  allRechecks: boolean;
  /** The conclusions to look at again are to be read with the next load: they may have changed since. */
  rechecksDue: boolean;
  /** Runs what draws the list, or needs what was just drawn in it, once no press is on it: a row drawn again under a press takes the click with it. */
  readonly listSettled: (draw: () => void) => void;
  drawList?: () => void;
  drawRechecks?: () => void;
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
  /** The last sheet still waiting for a save receipt under each draft key. */
  savingEdits?: Map<string | null, Editing>;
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
  opening?: { controller: AbortController; refreshing: boolean };
  timer: number | undefined;
  listScroll: number;
  listFocus: string | null;
}

export type { Domain, Draft, DraftSummary, ImportEntry, Link, Material, Preview, Receipt, Recheck, Reference, Source };

/** The library's own word for "in no domain", in the domain filter. */


/** What a material is, as its glyph and the glyph's name. */
export const ROLE: Record<Material["role"], readonly [icon: PluginIconName, key: string]> = {
  material: ["note", "cognia.role.material"], wiki: ["sparkles", "cognia.role.wiki"], index: ["list", "cognia.role.index"],
  log: ["history", "cognia.role.log"], attachment: ["paperclip", "cognia.role.attachment"],
};

/** What an import does with a file, in the order the list shows them. */
export const STATUS_KEY: Record<ImportEntry["status"], string> = {
  new: "cognia.status.new", update: "cognia.status.update", kept: "cognia.status.kept", skipped: "cognia.status.skipped", unchanged: "cognia.status.unchanged",
};

export const SKIP_REASON_KEY: Readonly<Record<string, string>> = {
  hidden: "cognia.skip.hidden",
  unsupported: "cognia.skip.unsupported",
  too_large: "cognia.skip.too-large",
  unreadable: "cognia.skip.unreadable",
  missing: "cognia.skip.missing",
  truncated: "cognia.skip.truncated",
};

/** The two sources every library has that are not an import: what a person wrote here and the drafts they saved. They cannot be renamed or deleted. */
export const localPath = (source: Pick<Source, "locator">): string => source.locator.startsWith("local:") ? source.locator.slice("local:".length) : "";

/** Where a material came from: its source and the folder in it. What was written here has no folder, and its file name is not for reading. */
export function originOf(material: Pick<Material, "source_id" | "path">, sources: readonly Source[]): string {
  if (ownSource(material.source_id)) return uiText.text(OWN_SOURCES[material.source_id]);
  const source = sources.find(item => item.id === material.source_id)?.name;
  return [source, ...material.path.split("/").slice(0, -1)].filter(Boolean).join(" › ");
}

export const option = (value: string, label: string): string => `<option value="${esc(value)}">${esc(label)}</option>`;
/** The domains to put a material in; the first choice is none. */
export const domainOptions = (domains: readonly Domain[]): string => option("", uiText.text("cognia.domain.unfiled")) + domains.map(domain => option(domain.id, domain.name)).join("");

/** What a draft is and how many materials it cites. */
export const draftFacts = (draft: Pick<DraftSummary, "mode" | "cited">): string => uiText.text("cognia.draft.facts", {
  kind: uiText.text(draft.mode === "query" ? "cognia.draft.answer" : "cognia.draft.synthesis"),
  cited: draft.cited ? uiText.text("cognia.draft.cited", { count: draft.cited }) : uiText.text("cognia.draft.uncited"),
});

/** The address of one library route (also what a download link points at). */
export const libraryUrl = (host: CogniaClientHost, path: string): string => host.pluginRoute("/library" + path);

/**
 * Requests to Cognia's library routes through the page's one request helper. A failure is the helper's plain Error with the
 * Host's `code` and `status`, and its message is what the person reads (translated where the Host's message has an English).
 */
export function cogniaApi(host: CogniaClientHost): CogniaApi {
  return <T>(path: string, body?: unknown, signal?: AbortSignal, key?: string) =>
    molisWorkRequest<T>(libraryUrl(host, path), { body, signal, scope: host.scope, ...(key ? { key } : {}) });
}

/** The Host's answer to "may Cognia read a folder of this machine": a grant to scan, or the person's cancel. */
export type DirectoryGrant =
  | ({ readonly status: "picked" } & PluginDirectoryGrant)
  | { readonly status: "cancelled" };

export function grantDirectory(host: CogniaClientHost, fallback: string, signal: AbortSignal): Promise<DirectoryGrant> {
  return molisWorkRequest<DirectoryGrant>(host.route("/api/host/directory-grants"), { method: "POST", body: { plugin_id: host.pluginId }, fallback, signal });
}

export function cogniaPage(host: CogniaClientHost, root: HTMLElement): CogniaPage {
  const parts = ["ask-slot", "rechecks", "drafts", "rows"].map(name => part(root, `[data-cognia-${name}]`));
  const outline = mountReadingIndex(part(root, "[data-cognia-reading]"), { mode: "headings", label: uiText.text("cognia.reading.outline") });
  host.scope.own(outline.destroy);
  const page: CogniaPage = {
    outline,
    host, root, listSettled: afterPress(target => parts.some(one => one.contains(target)), host.scope.signal), api: cogniaApi(host), work: createPageWork(root), drafts: new DraftStore(host.drafts, { changed: () => page.editing?.follow() }), dialog: part<HTMLDialogElement>(root, "[data-cognia-dialog]"),
    state: { materials: [], domains: [], sources: [], drafts: [], rechecks: [], ai_available: false, ai_unavailable_reason: null },
    picks: new Set(), chosen: [], allRechecks: false, rechecksDue: true, paintPicks: () => {}, cur: null, drawn: "", draft: null, editing: null, trail: [], asks: [], modelReady: false, loaded: false, listFailed: false, seq: 0, nextCursor: null, filterKey: "",
    timer: undefined, listScroll: 0, listFocus: null,
  };
  return page;
}

/** A required element inside another. */
export const part = requiredQuery(selector => `Cognia page is missing ${selector}`);

/** A required element of the mounted page. */
export const q = <T extends HTMLElement = HTMLElement>(page: Pick<CogniaPage, "root">, selector: string): T => part<T>(page.root, selector);

function showFailure(el: HTMLElement, error: unknown, steps?: UiFailureSteps): void {
  el.hidden = false;
  molisWorkRequest.show(el, error, undefined, steps);
}

/** One line at the foot of the page. An empty one clears it: the person's next step does, not what the page reads by itself. */
export function notice(page: CogniaPage, message: string): void {
  const el = q(page, "[data-cognia-notice]");
  page.listFailed = false;
  el.hidden = !message;
  el.textContent = message;
}

/** A failure there, as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
export function noticeFailure(page: CogniaPage, error: unknown, steps?: UiFailureSteps): void {
  if (!page.host.scope.alive || isAbort(error)) return;
  page.listFailed = false;
  showFailure(q(page, "[data-cognia-notice]"), error, steps);
}

/** The page's one dialog, drawn for a step: a title, what is in it, and its buttons. The focus goes to the step's own choice. */
export function draw(page: CogniaPage, input: { title: string; note?: string; body: string; foot: string; wide?: boolean }): void {
  const { dialog } = page;
  dialog.classList.toggle("is-wide", input.wide === true);
  dialog.innerHTML = `<form class="mw-form" method="dialog" data-cognia-dialog-form><header class="mw-form__header"><div><h2 id="cognia-dialog-title">${esc(input.title)}</h2>${input.note ? `<p>${esc(input.note)}</p>` : ""}</div></header>`
    + `<div class="mw-form__body" data-cognia-dialog-content>${input.body}</div><p class="cognia-dialog-error" role="alert" data-cognia-error hidden></p><footer class="mw-form__footer">${input.foot}</footer></form>`;
  if (!dialog.open) dialog.showModal();
  (dialog.querySelector<HTMLElement>("[autofocus]") ?? dialog).focus();
}

export const cancelButton = (label = uiText.text("cognia.dialog.cancel")): string => renderButton({ label, variant: "ghost", attrs: { "data-cognia-action": "close" } });

/** A failure in the dialog as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
export function dialogFailure(page: CogniaPage, error: unknown, steps?: UiFailureSteps): void {
  if (!page.host.scope.alive) return;
  showFailure(part(page.dialog, "[data-cognia-error]"), error, steps);
}

export const filterValue = (page: CogniaPage, name: "search" | "domain" | "source"): string => q<HTMLInputElement>(page, `[data-cognia-${name}]`).value;
export const domainName = (page: CogniaPage, id: string | null): string => page.state.domains.find(domain => domain.id === id)?.name ?? "";

/** The time of day for today, the day otherwise. */
export const whenOf = (iso: string): string => formatDirectoryDate(iso, uiText, { clockToday: true });
