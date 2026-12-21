import type { ImageModelTemplate } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork, type PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GeneratedImage, ImageApiFormat, ImageConnection, ImageJob } from "../contract.js";

export type { GeneratedImage, ImageApiFormat, ImageConnection, ImageJob };

const uiText = globalThis.t;

/** The view's lifetime, from the browser Host's mount scope: what is started with it ends with it. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the Images page's client. */
export interface ImagesHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement, Element>,
  "root" | "drafts" | "route" | "pluginRoute" | "pluginId" | "projectId" | "loadMedia" | "confirm" | "connectionNeed" | "onRefresh" | "invalidate"> {
  mountPluginClient(root: HTMLElement): Scope | null;
}

/** One request to the Images routes; `path` follows `/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94`. */
export type ImagesRequest = <T>(method: "GET" | "POST" | "DELETE", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

/** A submission that may have reached the Host: its key, so a repeat of the same words reuses the same job. */
interface Pending { request_id: string; fingerprint: string }

/** What the browser keeps of an unfinished composition (sessionStorage, per project). */
export interface Draft {
  prompt?: unknown;
  size?: unknown;
  aspect_ratio?: unknown;
  connection_id?: unknown;
  selected_id?: unknown;
  pending?: { request_id?: unknown; fingerprint?: unknown } | null;
}

/** Elements shared by the page modules after mounting. */
export interface Elements {
  readonly compose: HTMLFormElement;
  readonly prompt: HTMLTextAreaElement;
  readonly size: HTMLInputElement;
  readonly ratio: HTMLInputElement;
  readonly generate: HTMLButtonElement;
  readonly result: HTMLElement;
  readonly dialog: HTMLDialogElement;
  readonly connectionForm: HTMLFormElement;
  readonly connectionName: HTMLInputElement;
  readonly connectionUrl: HTMLInputElement;
  readonly connectionModel: HTMLInputElement;
  readonly serviceMenu: HTMLDetailsElement;
}

export interface ImagesState {
  templates?: readonly ImageModelTemplate[];
  context: string;
  conns: ImageConnection[];
  /** Whether the services were read: until they are, nothing says there are none. */
  services: "" | "read" | "failed";
  /** The person writes the size or ratio in their own words instead of picking one of the model's. */
  ownSize: boolean;
  jobs: ImageJob[];
  olderPage?: { cursor: string; after: Pick<ImageJob, "created_at" | "id"> } | null;
  historyRead: Promise<void>;
  selectedJob: ImageJob | null;
  cid: string;
  jobId: string;
  /** The history row that opened the workspace, even if a draft or a new result replaces the selection. */
  openerJobId?: string;
  editingId: string;
  creatingId?: string;
  editingFormat: ImageApiFormat;
  pending: Pending | null;
  resumeConnection: string | null;
  submitting: boolean;
  saving: boolean;
  cancelling: boolean;
  listSeq: number;
  loadSeq: number;
  resultSignature: string;
  copyDraft?: { key: string; field: HTMLTextAreaElement; form: FormDraft; restored: Promise<boolean> };
  connectionCardSignal?: AbortSignal;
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
  pickedConn(): ImageConnection | undefined;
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

/** A write to this device's storage that cannot be kept still leaves the page working. */
export function remembered(write: () => void): void {
  try { write(); } catch { return; }
}

export function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "" : uiText.text("common.generated.formatted", { value: dateArg(date.toISOString(), "datetime") });
}

/** Parses `1024x1024` or `3:2` into positive width/height pairs; values like `auto` return null. */
export function parseDimensions(value: string): [number, number] | null {
  const [width, height] = value.split(/[x:]/u).map(Number);
  return width && height ? [width, height] : null;
}

/** The first `max` characters of `value`, for names and titles a person reads. One character can be two UTF-16 units (an emoji, say); a cut by
 * units can end between them, and encodeURIComponent on a name that ends on half of one throws. */
export const firstCharacters = (value: string, max: number): string => [...value].slice(0, max).join("");

/**
 * Requests to Images' routes. Leaving the page cancels them through the mount scope, so an answer that arrives late
 * never writes into a view that has moved on; a request with no answer keeps `status` 0 for the caller to say so.
 */
function imagesRequest(host: ImagesHost, life: Scope): ImagesRequest {
  return <T>(method: "GET" | "POST" | "DELETE", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string): Promise<T> =>
    molisWorkRequest<T>(host.pluginRoute(path), {
      method, scope: life, key,
      fallback: method === "POST" && path === "/jobs" ? uiText.text("images.compose.unconfirmed") : uiText.text("images.error.request"),
      ...(signal ? { signal } : {}),
      ...(method === "GET" || body === undefined ? {} : { body }),
    });
}

const elementsOf = (root: HTMLElement): Elements => {
  const field = <T extends HTMLElement>(name: string) => required<T>(root, `[data-images-${name}]`);
  return {
    compose: field("compose"), prompt: field("prompt"), size: field("size"), ratio: field("ratio"), generate: field("generate"),
    result: field("result"), dialog: field("dialog"), connectionForm: field("connection-form"), connectionName: field("connection-name"),
    connectionUrl: field("connection-url"), connectionModel: field("connection-model"),
    serviceMenu: field("service-menu"),
  };
};

const freshState = (context: string): ImagesState => ({
  context, conns: [], services: "", ownSize: false, jobs: [], historyRead: Promise.resolve(), selectedJob: null,
  cid: "", jobId: "", editingId: "", editingFormat: "openai-images",
  pending: null, resumeConnection: null, submitting: false, saving: false, cancelling: false, listSeq: 0, loadSeq: 0,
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
    pickedConn: () => s.conns.find((item) => item.id === s.cid),
    saveDraft() {
      remembered(() => sessionStorage.setItem(`molis-work-images-draft:${s.context}`, JSON.stringify({
        prompt: el.prompt.value, size: el.size.value, aspect_ratio: el.ratio.value, connection_id: s.cid, selected_id: s.jobId, pending: s.pending,
      })));
    },
    restoreDraft() {
      let draft: Draft = {};
      try { draft = (JSON.parse(sessionStorage.getItem(`molis-work-images-draft:${s.context}`) || "{}") as Draft | null) || {}; } catch { draft = {}; }
      const word = (value: unknown) => (typeof value === "string" ? value : "");
      el.prompt.value = word(draft.prompt);
      el.size.value = word(draft.size);
      el.ratio.value = word(draft.aspect_ratio);
      s.cid = word(draft.connection_id);
      s.jobId = word(draft.selected_id);
      const pending = draft.pending;
      s.pending = pending && typeof pending.request_id === "string" && typeof pending.fingerprint === "string"
        ? { request_id: pending.request_id, fingerprint: pending.fingerprint } : null;
    },
    expand() {
      root.dataset.expanded = "true";
      field("workspace").hidden = false;
    },
    /** The generation record on screen, for the placement bar and the Assistant. */
    publishContext(job) {
      const value: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: uiText.text("images.page.title") };
      if (job) value.object = { kind: job.status === "saved" && job.images.length ? "generated_image" : "image_job", id: job.id, version: `${job.status}:${(job.images || []).length}`, title: job.prompt };
      root.setAttribute("data-assistant-context", JSON.stringify(value));
    },
    syncGenerate() {
      if (!life.alive) return;
      const connection = page.pickedConn();
      // A service without a usable key can still be pressed: the key is asked for in place, on the platform's card (ASC-70).
      el.generate.disabled = s.submitting || !s.context || !connection || !el.prompt.value.trim();
      el.generate.textContent = s.submitting ? uiText.text("images.compose.submitting") : uiText.text("images.compose.generate");
      field("project-note").hidden = Boolean(s.context);
    },
  };
  return page;
}
