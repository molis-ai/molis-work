import type { PageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import type { FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { GeneratedImage, ImageApiFormat, ImageConnection, ImageJob } from "../contract.js";

export type { GeneratedImage, ImageApiFormat, ImageConnection, ImageJob };
export type { UiClientTranslate as Translate } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiClientScope, UiClientTranslate as Translate, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

/** The view's lifetime, from the browser Host's mount scope: what is started with it ends with it. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the Images page's client. */
export interface ImagesHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement, Element>,
  "root" | "drafts" | "route" | "pluginRoute" | "pluginId" | "projectId" | "loadMedia" | "confirm" | "connectionNeed" | "onRefresh" | "invalidate"> {
  mountPluginClient(root: HTMLElement): Scope | null;
}

/** A failed request: the Host's plain Error with its `code` and HTTP `status` (0 when there was no answer). */
export type Failure = Error & { status?: number; code?: string };

/** One request to the Images routes; `path` follows `/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94`. */
export type ImagesRequest = <T>(method: "GET" | "POST" | "DELETE", path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string) => Promise<T>;

/** A submission that may have reached the Host: its key, so a repeat of the same words reuses the same job. */
export interface Pending { request_id: string; fingerprint: string }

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
  templates?: readonly import("@molis-ai/molis-work-contracts/modules/model-providers").ImageModelTemplate[];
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
  readonly readText: Translate;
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
