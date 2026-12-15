import type {
  JudgmentRuleRecord as Rule,
  JudgmentRuleAuthoringCatalog as Catalog,
} from "@molis-ai/molis-work-contracts/modules/functions";
import type { ActionSceneTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsPage } from "../page.js";
import { createCatalog } from "./catalog.js";

type Api = <T>(path: string, method: "GET" | "POST", body?: unknown) => Promise<T>;
export interface Host {
  root: Document | HTMLElement;
  page: SettingsPage;
  api: Api | null;
}
interface EditorState {
  records: Rule[];
  sel: Rule | null;
  selectSeq: number;
  openingId: string | null;
  saveTick?: ReturnType<typeof setTimeout>;
  dirty: boolean;
  editRevision: number;
  listSeq: number;
  usagesSeq: number;
  cat: Catalog;
  configReads: WeakMap<
    Element,
    Pick<ActionSceneTarget, "scene_id" | "scene_version" | "provider_id" | "binding_id"> & { id: string; enabled: boolean }
  >;
}
export type Context = ReturnType<typeof createContext>;
export function createContext(bench: HTMLElement, { page, api }: Host) {
  const editor: EditorState = {
    records: [],
    sel: null,
    selectSeq: 0,
    openingId: null,
    dirty: false,
    editRevision: 0,
    listSeq: 0,
    usagesSeq: 0,
    configReads: new WeakMap(),
    cat: { subjects: [], destinations: [], options: [] },
  };
  const list = bench.querySelector<HTMLElement>("[data-functions=directory]")!;
  const rowsEl = bench.querySelector<HTMLElement>("[data-functions-rows]")!;
  const empty = bench.querySelector<HTMLElement>("[data-functions-empty]")!;
  const workspace = bench.querySelector<HTMLElement>("[data-functions-stage-workspace]")!;
  const titleEl = bench.querySelector<HTMLElement>("[data-functions-editor-title]")!;
  const deleteBtn = bench.querySelector<HTMLButtonElement>("[data-functions-delete]")!;
  const copyBtn = bench.querySelector<HTMLButtonElement>("[data-functions-copy]")!;
  const form = bench.querySelector<HTMLFormElement>("[data-functions-editor]")!;
  const nameInput = bench.querySelector<HTMLInputElement>("[data-functions-name]")!;
  const keyInput = bench.querySelector<HTMLInputElement>("[data-functions-key]")!;
  const promptInput = bench.querySelector<HTMLTextAreaElement>("[data-functions-instructions]")!;
  const critLabel = bench.querySelector<HTMLElement>("[data-functions-criteria-label]")!;
  const addCrit = bench.querySelector<HTMLButtonElement>("[data-functions-add-criterion]")!;
  const criteriaHead = bench.querySelector<HTMLElement>("[data-functions-criteria-head]")!;
  const critHint = bench.querySelector<HTMLElement>("[data-functions-criteria-hint]")!;
  const critEl = bench.querySelector<HTMLElement>("[data-functions-criteria]")!;
  const paletteEl = bench.querySelector<HTMLElement>("[data-functions-palette]")!;
  const mapPanel = bench.querySelector<HTMLElement>("[data-functions-map-panel]")!;
  const mapEl = bench.querySelector<HTMLElement>("[data-functions-map]")!;
  const samplesEl = bench.querySelector<HTMLElement>("[data-functions-samples]")!;
  const sampleText = bench.querySelector<HTMLTextAreaElement>("[data-functions-preview-input]")!;
  const releaseFactsEl = bench.querySelector<HTMLElement>("[data-functions-release-facts]")!;
  const note = bench.querySelector<HTMLElement>("[data-functions-note]")!;
  const lastPreview = bench.querySelector<HTMLElement>("[data-functions-last-preview]")!;
  const usagesEl = bench.querySelector<HTMLElement>("[data-functions-usages]")!;
  const createBox = bench.querySelector<HTMLDialogElement>("[data-functions-create-dialog]")!;
  const createForm = bench.querySelector<HTMLFormElement>("[data-functions-create-form]")!;
  const choiceOnlyHint = bench.querySelector<HTMLElement>("[data-functions-choice-only]")!;
  const saveStatus = bench.querySelector<HTMLElement>("[data-functions-save-status]")!;
  const paletteFind = bench.querySelector<HTMLInputElement>("[data-functions-palette-search]")!;
  const paletteInfo = bench.querySelector<HTMLDetailsElement>("[data-functions-palette-details]")!;
  const destinationHint = bench.querySelector<HTMLElement>("[data-functions-destination-hint]")!;
  const trialHint = bench.querySelector<HTMLElement>("[data-functions-trial-hint]")!;
  const undoEl = bench.querySelector<HTMLElement>("[data-functions-undo]")!;
  const destKey = () => {
    const current = bench.querySelector<HTMLElement>("[data-functions-destination].is-current");
    if (!current) return editor.sel?.scene_id || "";
    return current.dataset.functionsDestination || "";
  };
  const req = <T = { function: Rule }>(method: "GET" | "POST", path: string, body?: unknown) =>
    molisWorkRequest<T>(path, { method, body, fallback: globalThis.t.text("workbench.judgment-rules-client.request-failed") });
  // Opened from a project, a save or delete goes through that project, like the uses and catalog: the scene bindings a save is
  // re-checked against are the ones in the space it comes from.
  const write = <T = { function: Rule }>(method: "GET" | "POST", path: string, body?: unknown) =>
    api ? api<T>(path, method, body) : req<T>(method, path, body);

  return {
    editor,
    bench,
    page,
    api,
    list,
    rowsEl,
    empty,
    workspace,
    titleEl,
    deleteBtn,
    copyBtn,
    form,
    nameInput,
    keyInput,
    promptInput,
    critLabel,
    addCrit,
    criteriaHead,
    critHint,
    critEl,
    paletteEl,
    mapPanel,
    mapEl,
    samplesEl,
    sampleText,
    releaseFactsEl,
    note,
    lastPreview,
    usagesEl,
    createBox,
    createForm,
    choiceOnlyHint,
    saveStatus,
    paletteFind,
    paletteInfo,
    destinationHint,
    trialHint,
    undoEl,
    destKey,
    req,
    write,
    ...createCatalog(editor, destKey, globalThis.t.text),
  };
}
