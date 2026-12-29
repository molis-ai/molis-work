import type { PagesTemplateChoice } from "../templates.js";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Goal, PagesEditor, PagesEditorApi, PagesFolder, PagesHost, PagesLifetime, PagesRecord, PagesRequest, SurfaceDetail, Translate } from "./dom.js";
import type { PagesImport, PagesImportFile } from "../action-schema.js";
import type { AutosaveController } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { PagesFocus } from "../focus.js";
import { pagePictures } from "./pictures.js";
import type { PagePictures } from "./pictures.js";

const uiText = globalThis.t;

/** Requests to Pages' routes in the current project (`tail` follows `/pages`). */
export function pagesRequest(host: PagesHost): PagesRequest {
  const projectId = host.projectId();
  const request = pluginRequest(host, {
    project: { id: () => host.projectId() === projectId ? projectId : "", missing: () => uiText.text(projectId ? "pages.error.project-changed" : "pages.error.no-project") },
    readRefusal: true,
    fallback: () => uiText.text("pages.error.request"),
  });
  return (method, tail, body, signal) => request(method, "/pages" + tail, body, signal,
    typeof body?.request_id === "string" ? body.request_id : undefined);
}

/** A document's body goes out with its pictures already kept, so no save carries their bytes. */
const withKeptPictures = (request: PagesRequest, pictures: PagePictures): PagesRequest => async (method, tail, body, signal) =>
  request(method, tail, body?.body ? { ...body, body: await pictures.stored(body.body) } : body, signal);

/** A document's route tail: `/<id>` and what follows it. */
export const pageTail = (id: string, tail = "") => "/" + encodeURIComponent(id) + tail;

/** The import dialog's own state: what was chosen, whether a request is out, and which project and route it is for. */
export interface ImportState {
  files: PagesImportFile[];
  busy: boolean;
  blocked: boolean;
  finished: readonly PagesRecord[];
  submission: PagesImport | null;
  project: string;
  base: string;
}

/**
 * Each mounted workbench keeps its host, frame elements and state together across events.
 */
export interface PagesPage {
  readonly host: PagesHost;
  readonly readText: Translate;
  readonly api: PagesRequest;
  readonly pictures: PagePictures;
  readonly Editor: PagesEditorApi;
  readonly bench: HTMLElement;
  readonly el: <T extends HTMLElement = HTMLElement>(selector: string) => T | null;
  readonly els: (selector: string) => NodeListOf<HTMLElement>;
  readonly list: HTMLElement | null;
  readonly rowsEl: HTMLElement;
  /** Holds the drawing of the rows back while one is pressed (`renderList`, which binds it before there is a row). */
  rowsSettled?: (draw: () => void) => void;
  drawRows?: () => void;
  readonly empty: HTMLElement;
  readonly searchEmpty: HTMLElement;
  readonly searchInput: HTMLInputElement | null;
  readonly workspace: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly titleInput: HTMLTextAreaElement;
  readonly goalSelect: HTMLSelectElement | null;
  readonly starEditor: HTMLElement | null;
  readonly editorHost: HTMLElement | null;
  readonly note: HTMLElement | null;
  /** The note line of the list, for what goes wrong while no document is open. */
  readonly listNote: HTMLElement | null;
  /** What can be done with the picked documents, at the foot of the list while there are any. */
  readonly selectionBar: HTMLElement | null;
  readonly confirmDialog: HTMLDialogElement | null;
  readonly nameDialog: HTMLDialogElement | null;
  readonly templateDialog: HTMLDialogElement | null;
  readonly moreMenu: HTMLElement | null;
  readonly moreButton: HTMLElement | null;
  readonly createMenu: HTMLElement | null;
  readonly createMore: HTMLElement | null;
  readonly moveMenu: HTMLElement | null;
  records: PagesRecord[];
  folders: Pick<PagesFolder, "id" | "title">[];
  sel: PagesRecord | null;
  creationToken?: string;
  sharedPreview?: PagesRecord;
  closeRoom?: () => void;
  roomKey?: string;
  roomReadOnly?: boolean;
  editorEpoch: number;
  editor: PagesEditor | null;
  saveTimer: ReturnType<typeof setTimeout> | 0;
  filling: boolean;
  query: string;
  templateFolderId: string;
  /** The templates as last read (`loadTemplates`). */
  templates: readonly PagesTemplateChoice[];
  /** How many published documents could not be read then; a template may be among them. */
  templatesUnreadable: number;
  /** The person set a default, and it was not among those read. */
  defaultTemplateMissing: boolean;
  goals: Goal[];
  /** Unset leaves the server's association untouched. An empty string explicitly unlinks it. */
  pendingGoalId?: string;
  /** The documents the open folder menu is for: one row's, or all the picked ones. */
  movingIds: readonly string[];
  readonly closedFolders: Set<string>;
  suppressFoldToggleUntil: number;
  listQueue: Promise<void>;
  selectionSeq: number;
  openingId: string | null;
  editRev: number;
  /** The edits the person chose to leave unsaved: the value `editRev` had then. Typing again asks again. */
  givenUp?: number;
  dirty: boolean;
  /** The open document's body cannot be shown by this editor: read-only, never autosaved (see fillEditor). */
  unshowable: boolean;
  saveQueue: Promise<unknown>;
  /** The save line beside the title (`followSave`), for the open document, and the write it follows. */
  autosave: AutosaveController | null;
  writing: Promise<unknown> | null;
  readonly versionDialogs: Map<HTMLDialogElement, () => void>;
  readonly publishing: Set<string>;
  /** What was pressed and has not been answered yet: a second press of the same thing sends nothing. */
  readonly sending: Set<string>;
  /** Several documents picked in the list (⌘ or Ctrl + click): in hand together, to compare or combine. */
  readonly picked: Set<string>;
  /** Where a range picked with Shift starts: the last document picked by itself. */
  pickAnchor: string;
  pickFolder?: string;
  focusNow: PagesFocus | null;
  focusShown: SurfaceDetail | null;
  toolsKey: string;
  landing: { report(): void };
  /** Opens the comments panel on a mark, or on the whole document (bound by the editor module once the editor API is there). */
  commentOpen: (markId: string | null) => Promise<void>;
  lifetime: PagesLifetime | null | undefined;
  readonly importing: ImportState;
}

/** Bind the elements created by mountPagesWorkbench in this frame. */
export function createPage(host: PagesHost, Editor: PagesEditorApi): PagesPage {
  const { root: bench } = host;
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => bench.querySelector<T>(selector);
  const request = pagesRequest(host), pictures = pagePictures(request, host);
  return {
    host, readText: uiText.text, api: withKeptPictures(request, pictures), pictures, Editor, bench, el,
    els: (selector) => bench.querySelectorAll<HTMLElement>(selector),
    list: el("[data-pages=directory]"), rowsEl: el("[data-pages-rows]")!, empty: el("[data-pages-empty]")!, searchEmpty: el("[data-pages-search-empty]")!,
    searchInput: el<HTMLInputElement>("[data-pages-search]"), workspace: el("[data-pages-stage-workspace]")!, titleEl: el("[data-pages-editor-title]")!,
    statusEl: el("[data-pages-editor-status]")!, titleInput: el<HTMLTextAreaElement>("[data-pages-title]")!, goalSelect: el<HTMLSelectElement>("[data-pages-goal]"),
    starEditor: el("[data-pages-star-editor]"), editorHost: el("[data-pages-editor]"), note: el("[data-pages-note]"),
    listNote: el("[data-pages-list-note]"), selectionBar: el("[data-pages-selection]"),
    confirmDialog: el<HTMLDialogElement>("[data-pages-confirm]"), nameDialog: el<HTMLDialogElement>("[data-pages-name]"), templateDialog: el<HTMLDialogElement>("[data-pages-template-dialog]"),
    moreMenu: el("[data-pages-more-menu]"), moreButton: el("[data-pages-more]"), createMenu: el("[data-pages-create-menu]"), createMore: el("[data-pages-create-more]"), moveMenu: el("[data-pages-move-menu]"),
    records: [], folders: [], sel: null, editorEpoch: 0, editor: null, saveTimer: 0, filling: false, query: "", templateFolderId: "", templates: [], templatesUnreadable: 0, defaultTemplateMissing: false, goals: [], movingIds: [],
    closedFolders: new Set(), suppressFoldToggleUntil: 0, listQueue: Promise.resolve(), selectionSeq: 0, openingId: null, editRev: 0, dirty: false, unshowable: false, saveQueue: Promise.resolve(), autosave: null, writing: null,
    versionDialogs: new Map(), publishing: new Set(), sending: new Set(), picked: new Set(), pickAnchor: "", focusNow: null, focusShown: null, toolsKey: "", landing: { report() {} }, commentOpen: async () => {}, lifetime: undefined,
    importing: { files: [], busy: false, blocked: false, finished: [], submission: null, project: "", base: "" },
  };
}
