import type { ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerMaterial, ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { SearchHit } from "@molis-ai/molis-work-contracts/services/search";
import type { ComposerChoiceMention, ComposerMention, ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { formatMessage, type MwComposerLabels, type MwComposerStatus } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposerMenuSource, Fill } from "../composer-parts.js";
import { composerGenerations } from "../composer-rules.js";

/**
 * One mounted composer's state, shared by the parts of the page program (browser/composer.ts and its composer-*.ts helpers):
 * what it knows now, the elements it draws into, and the few calls the parts make on each other. One object per mount; a new
 * mount makes a new one, so nothing of an old generation is reached through it once its `signal` is aborted.
 */

export type Request = <T>(url: string, init: { body?: unknown; signal?: AbortSignal }) => Promise<T>;
export interface ComposerPickedMaterial {
  readonly title: string;
  readonly from: string;
  readonly material: ComposerMaterial;
}
export interface ComposerParentPickerRequest {
  readonly mode: "sources" | "mention";
  readonly layer: "ai" | "plain";
  readonly query?: string;
  readonly near?: { readonly kind: string; readonly id: string } | null;
  readonly anchor?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  readonly labels?: { readonly searching?: string; readonly nothing?: string; readonly unavailable?: string; readonly title?: string };
}
export type ComposerParentPicker = (request: ComposerParentPickerRequest, signal?: AbortSignal) => Promise<ComposerPickedMaterial | null>;
/**
 * One row of the strip. `key` names it while it lives, so the row keeps its element through its states (VUX-18); `file` is what was
 * added, kept for 重试 (`retry`: the page could not read it this time, so trying again may help); `thumb` is a picture's own preview.
 */
export type Item = { key: string; title: string; state: "reading" | "attached" | "failed"; reason?: string; material?: ComposerMaterial; from?: string;
  file?: File; reading?: AbortController; release?: () => void; retry?: boolean; thumb?: string; meta?: string; excerpt?: string };
let keys = 0;
/** A new row's key, unique in the document. */
export const itemKey = () => `f${++keys}`;
/** Uploads belong to a row, including while it waits for a receipt. */
export function letGo(items: readonly Item[]) {
  for (const item of items) {
    if (item.thumb) { URL.revokeObjectURL(item.thumb); delete item.thumb; }
    item.reading?.abort();
    const release = item.release;
    delete item.release;
    release?.();
  }
}
export type Source = ComposerMenuSource & { capability_id: string; provider_id: string };
export type Status = MwComposerStatus | undefined;
type AiOptions = Extract<ComposerOptions, { kind: "ai" }>;
type Check = () => Promise<"sent" | "not-sent" | "unknown">;

export interface EditorSnapshot {
  text: string;
  items: Item[];
  selection: [number, number, HTMLTextAreaElement["selectionDirection"]];
  delivery: AgentSteerMode;
  requestId: string;
  restoreTarget?: () => void;
  failure?: string;
}
export interface Composer {
  readonly root: HTMLElement; readonly shell: HTMLElement; readonly box: HTMLElement; readonly field: HTMLTextAreaElement; readonly id: string;
  readonly options: ComposerOptions; readonly labels: MwComposerLabels; readonly ai: AiOptions | null;
  readonly signal: AbortSignal; readonly queries: ReturnType<typeof composerGenerations>; readonly fill: Fill; readonly lang: string | undefined;
  readonly offersSources: boolean;
  readonly toolsInAdd: boolean;
  delivery: AgentSteerMode; running: boolean; phase: "" | "sending" | "failed" | "unknown"; failure: string; recovery?: ActionRecovery; check: Check | null; requestId: string;
  heldDrafts: EditorSnapshot[]; items: Item[]; note: Status; unsaved: boolean; restored: string; stopping: boolean; pausing: boolean;
  /** Why the page holds the composer now (`hold`), or "". */
  held: string;
  sources: Source[] | "unavailable" | undefined; picking: { source: Source; query: string; found?: ComposerPickItem[] | string } | null;
  /**
   * `@` typed at `at` in the text: what the system search, or the page's own `mentions`, found for the words after it; `taking` while a
   * chosen row of the page's own is being taken (`ComposerMention.take`).
   */
  mention: { at: number; query: string; found?: readonly (SearchHit | ComposerMention | ComposerChoiceMention)[] | string; taking?: true } | null;
  typed: string; open: HTMLElement | null; painted: string; paintedStrip?: string;
  /** Draws the parts again (composer-view.ts). */
  paint(controls?: boolean): void;
  /** Closes the open menu (composer-menus.ts). */
  close(refocus?: boolean): void;
}

export const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
export const http = () => (globalThis as { molisWorkRequest?: Request }).molisWorkRequest;
export const route = (path: string) => (document.body.dataset.routePrefix || "") + path;
export const parentPicker = () => (globalThis as { molisComposerSourcePicker?: ComposerParentPicker }).molisComposerSourcePicker;
export const storage = () => localStorage;

/** What a mount knows before anything is drawn: its options and how it words things. */
export type ComposerBasics = Pick<Composer, "options" | "labels" | "ai" | "fill" | "lang" | "offersSources" | "toolsInAdd">;
export function composerBasics(options: ComposerOptions, root: HTMLElement): ComposerBasics {
  const lang = document.documentElement.lang || undefined;
  const fill: Fill = (text, values) => formatMessage(text, Object.entries(values).map(([name, value]) => ({ name, kind: "text", text: value })), lang);
  const ai = options.kind === "ai" ? options : null;
  return { options, labels: options.labels, ai, fill, lang, offersSources: options.sources ?? Boolean(ai), toolsInAdd: root.hasAttribute("data-composer-tools-in-add") };
}

/** The state a new mount starts with; the parts fill in `paint` and `close`. */
export function composerState(basics: ComposerBasics, root: HTMLElement, signal: AbortSignal, id: string): Composer {
  const shell = root.querySelector<HTMLElement>(".mw-composer")!;
  return {
    ...basics, root, shell, box: shell.querySelector<HTMLElement>(".mw-composer__box")!, field: shell.querySelector<HTMLTextAreaElement>(".mw-composer__input")!, id,
    signal, queries: composerGenerations(),
    delivery: "next-boundary", running: false, phase: "", failure: "", check: null, requestId: "", heldDrafts: [], items: [], note: undefined, unsaved: false, restored: "", stopping: false, pausing: false, held: "",
    sources: undefined, picking: null, mention: null, typed: "", open: null, painted: "",
    paint: () => undefined, close: () => undefined,
  };
}

export const attached = (c: Composer) => c.items.filter((item) => item.state === "attached" && item.material).map((item) => item.material!);
export const blocked = (c: Composer) => c.items.some((item) => item.state !== "attached");
export const busy = (c: Composer) => c.phase === "sending" || c.phase === "unknown";
/** Words, a read attachment, or a command chip (its prompt is the task, even with nothing typed after it). */
export const sendable = (c: Composer) => !c.held && !busy(c) && !blocked(c) && (c.field.value.trim() !== "" || attached(c).length > 0 || Boolean(c.options.chip?.()));
