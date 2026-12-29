import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort, pluginRequest, readStoredJson, requiredQuery, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork, type PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isImageModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import type { PluginImageModelSelection } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { GeneratedImage, ImageJob, ImageModel } from "../contract.js";

export type { GeneratedImage, ImageJob, ImageModel };

const uiText = globalThis.t;

/** The view's lifetime, from the browser Host's mount scope: what is started with it ends with it. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the Images page's client. */
export interface ImagesHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement, Element>,
  "bindDirectoryPage" | "root" | "drafts" | "route" | "pluginRoute" | "pluginId" | "projectId" | "loadMedia" | "confirm" | "onRefresh"> {
  mountPluginClient(root: HTMLElement): Scope | null;
}

/** One request to the Images routes; `path` follows `/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94`. */
export type ImagesRequest = <T>(method: "GET" | "POST" | "DELETE", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

type ModelChoice = PluginImageModelSelection & Pick<ImageModel, "api_format">;

/** A submission that may have reached the Host: its key, so a repeat of the same words reuses the same job. */
interface Pending { request_id: string; fingerprint: string; model: ModelChoice }

type DraftModel = { provider_id?: unknown; model_id?: unknown; api_format?: unknown } | null;
const readSelection = (model?: DraftModel): ModelChoice | null =>
  typeof model?.provider_id === "string" && model.provider_id && typeof model.model_id === "string" && model.model_id && isImageModelApiFormat(model.api_format)
    ? { provider_id: model.provider_id, model_id: model.model_id, api_format: model.api_format } : null;

/** What the browser keeps of an unfinished composition (sessionStorage, per project). */
export interface Draft {
  prompt?: unknown;
  size?: unknown;
  aspect_ratio?: unknown;
  model?: DraftModel;
  selected_id?: unknown;
  pending?: { request_id?: unknown; fingerprint?: unknown; model?: DraftModel } | null;
}

/** Elements shared by the page modules after mounting. */
export interface Elements {
  readonly compose: HTMLFormElement;
  readonly prompt: HTMLTextAreaElement;
  readonly size: HTMLInputElement;
  readonly ratio: HTMLInputElement;
  readonly generate: HTMLButtonElement;
  readonly result: HTMLElement;
  readonly model: HTMLSelectElement;
}

export interface ImagesState {
  context: string;
  /** The person's image models, as the platform's model settings hold them. */
  models: readonly ImageModel[];
  /** Whether they were read: until they are, nothing says there are none. */
  modelsRead: "" | "read" | "failed";
  /** The model the person picked here; null follows their default. */
  model: ModelChoice | null;
  /** The person writes the size or ratio in their own words instead of picking one of the model's. */
  ownSize: boolean;
  jobs: ImageJob[];
  olderPage?: { cursor: string; after: Pick<ImageJob, "created_at" | "id"> } | null;
  historyRead: Promise<void>;
  selectedJob: ImageJob | null;
  jobId: string;
  /** The history row that opened the workspace, even if a draft or a new result replaces the selection. */
  openerJobId?: string;
  pending: Pending | null;
  submitting: Pending | null;
  /** Edits and navigation made after Generate keep the page where the person left it. */
  draftVersion: number;
  /** Textareas display CR and CRLF as LF. Reusing or restoring an unchanged prompt keeps its original breaks. */
  originalPrompt: string;
  cancelling: boolean;
  listSeq: number;
  loadSeq: number;
  resultSignature: string;
  copyDraft?: { key: string; original: string; field: HTMLTextAreaElement; form: FormDraft; restored: Promise<boolean> };
}

export interface ImagesPage {
  readonly host: ImagesHost;
  readonly life: Scope;
  readonly root: HTMLElement;
  readonly el: Elements;
  readonly s: ImagesState;
  readonly request: ImagesRequest;
  readonly work: PageWork;
  readonly statuses: Readonly<Record<string, string>>;
  field<T extends HTMLElement = HTMLElement>(name: string): T;
  projectId(): string;
  showFailure(error: unknown, fallback?: string, selector?: string, steps?: UiFailureSteps): void;
  say(message: string, isError?: boolean, selector?: string): void;
  /** A manual choice takes priority. Until a submission is confirmed, a later default must not replace its model. */
  pickedModel(): ImageModel | undefined;
  saveDraft(): void;
  restoreDraft(): void;
  expand(): void;
  publishContext(job: ImageJob | null): void;
  syncGenerate(): void;
}

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `Images page is missing ${selector}`);

export function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: unknown, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = String(value || "");
  if (className) node.className = className;
  return node;
}

export function button(label: string, attr: string, value: string, variant = "ghost"): HTMLButtonElement {
  const node = text("button", label, `mw-btn mw-btn--${variant}`);
  node.type = "button";
  node.setAttribute(attr, value || "");
  return node;
}

export function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "" : uiText.text("common.generated.formatted", { value: dateArg(date.toISOString(), "datetime") });
}

export const sameModel = (one: PluginImageModelSelection, other: PluginImageModelSelection | undefined): boolean =>
  one.provider_id === other?.provider_id && one.model_id === other.model_id;

/** Parses `1024x1024` or `3:2` into positive width/height pairs; values like `auto` return null. */
export function parseDimensions(value: string): [number, number] | null {
  const parts = value.split(/[x:]/u);
  if (parts.length !== 2) return null;
  const width = Number(parts[0]), height = Number(parts[1]);
  return width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height) ? [width, height] : null;
}

export function promptText(field: HTMLTextAreaElement, original: string): string {
  return field.value === original.replace(/\r\n?/gu, "\n") ? original : field.value;
}

export const jobTitle = (job: ImageJob): string => job.prompt || uiText.text("images.publication.picture");

/** The first `max` characters of `value`, for names and titles a person reads. One character can be two UTF-16 units (an emoji, say); a cut by
 * units can end between them, and encodeURIComponent on a name that ends on half of one throws. */
export const firstCharacters = (value: string, max: number): string => [...value].slice(0, max).join("");

/**
 * Requests to Images' routes. Leaving the page cancels them through the mount scope, so an answer that arrives late
 * never writes into a view that has moved on; a request with no answer keeps `status` 0 for the caller to say so.
 */
function imagesRequest(host: ImagesHost, life: Scope): ImagesRequest {
  return pluginRequest(host, {
    scope: life,
    fallback: (method, path) => method === "POST" && path === "/jobs" ? uiText.text("images.compose.unconfirmed") : uiText.text("images.error.request"),
  });
}

const elementsOf = (root: HTMLElement): Elements => {
  const field = <T extends HTMLElement>(name: string) => required<T>(root, `[data-images-${name}]`);
  return {
    compose: field("compose"), prompt: field("prompt"), size: field("size"), ratio: field("ratio"), generate: field("generate"),
    result: field("result"), model: field("model"),
  };
};

const freshState = (context: string): ImagesState => ({
  context, models: [], modelsRead: "", model: null, ownSize: false, jobs: [], historyRead: Promise.resolve(), selectedJob: null,
  jobId: "", pending: null, submitting: null, draftVersion: 0, originalPrompt: "", cancelling: false, listSeq: 0, loadSeq: 0,
  resultSignature: "",
});

/** The browser owns drafts only; jobs and credentials belong to the local host. */
export function createPage(host: ImagesHost, life: Scope, root: HTMLElement): ImagesPage {
  const el = elementsOf(root);
  const field = <T extends HTMLElement = HTMLElement>(name: string): T => required<T>(root, `[data-images-${name}]`);
  const projectId = () => String(host.projectId() || "");
  const s = freshState(projectId());
  const statuses = {
    saved: uiText.text("images.status.saved"), running: uiText.text("images.status.running"), succeeded: uiText.text("images.status.succeeded"), failed: uiText.text("images.status.failed"),
    cancelled: uiText.text("images.status.cancelled"), interrupted: uiText.text("images.status.interrupted"),
  };
  const page: ImagesPage = {
    host, life, root, el, s, statuses, field, projectId,
    request: imagesRequest(host, life), work: createPageWork(root),
    say(message, isError = false, selector = "[data-images-note]") {
      if (!life.alive) return;
      const node = required<HTMLElement>(root, selector);
      node.textContent = message || "";
      node.hidden = !message;
      node.classList.toggle("is-error", Boolean(message && isError));
    },
    showFailure(error, fallback = uiText.text("images.error.request"), selector = "[data-images-note]", steps) {
      if (!life.alive || isAbort(error)) return;
      const node = required<HTMLElement>(root, selector);
      node.hidden = false;
      node.classList.add("is-error");
      molisWorkRequest.show(node, error, fallback, steps);
    },
    pickedModel() {
      const choice = s.model ?? s.pending?.model;
      if (!choice) return s.models.find(item => item.is_default) ?? s.models[0];
      // The same model ID can switch from sizes to aspect ratios. Dropping a size would create a new paid request.
      return s.models.find(item => sameModel(item, choice) && (!s.pending || item.api_format === choice.api_format));
    },
    saveDraft() {
      writeStoredJson(`molis-work-images-draft:${s.context}`, {
        prompt: promptText(el.prompt, s.originalPrompt), size: el.size.value, aspect_ratio: el.ratio.value, model: s.model, selected_id: s.jobId, pending: s.pending,
      }, "session");
    },
    restoreDraft() {
      const stored = readStoredJson<Draft | null>(`molis-work-images-draft:${s.context}`, null, "session");
      const draft: Draft = stored && typeof stored === "object" ? stored : {};
      const word = (value: unknown) => (typeof value === "string" ? value : "");
      s.originalPrompt = word(draft.prompt);
      el.prompt.value = s.originalPrompt;
      el.size.value = word(draft.size);
      el.ratio.value = word(draft.aspect_ratio);
      s.model = readSelection(draft.model);
      s.jobId = word(draft.selected_id);
      const pending = draft.pending, model = readSelection(pending?.model);
      s.pending = pending && model && typeof pending.request_id === "string" && typeof pending.fingerprint === "string"
        ? { request_id: pending.request_id, fingerprint: pending.fingerprint, model } : null;
    },
    expand() {
      root.dataset.expanded = "true";
      field("workspace").hidden = false;
    },
    /** The generation record on screen, for the placement bar and the Assistant. */
    publishContext(job) {
      const value: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: uiText.text("images.page.title") };
      if (job) value.object = { kind: job.status === "saved" && job.images.length ? "generated_image" : "image_job", id: job.id, version: job.revision ?? `${job.status}:${(job.images || []).length}`, title: jobTitle(job) };
      root.setAttribute("data-assistant-context", JSON.stringify(value));
    },
    syncGenerate() {
      if (!life.alive) return;
      el.generate.disabled = !!s.submitting || !s.context || !page.pickedModel()?.available || !el.prompt.value.trim();
      el.generate.textContent = s.submitting ? uiText.text("images.compose.submitting") : uiText.text("images.compose.generate");
      field("project-note").hidden = Boolean(s.context);
      field("pending-note").hidden = !s.pending || !!s.submitting;
    },
  };
  return page;
}
