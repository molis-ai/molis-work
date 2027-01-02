import type {
  AssistantCard, AssistantCharacter, AssistantDelegatedQuestion, AssistantMaterial, AssistantObjectRef,
  AssistantPendingReview, AssistantPluginMessage, AssistantRound, AssistantWork, AssistantWorkView,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  InteractionClient, InteractionClientHost,
} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { MemoryConversation } from "@molis-ai/molis-work-contracts/services/memory";
import type { InputReceipts } from "@molis-ai/molis-work-design-system";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import type { subscribeShellEvents } from "../shell-event-stream.js";

export type ReadText = typeof globalThis.t.text;
export type Subject = { kind: string; id: string };
export type WorkItem = { id: string; name: string };
/** What the key that opens the conversation has to tell; what is left out stays as it was. */
export interface ConversationKey {
  /** The assistant answered while the conversation was away. */
  unread?: true;
}
export type Project = { id: string; title?: string };
export interface LineEvent { subject: Subject; title: string; mark: string; owner?: string; group?: string }
export interface WaitingRow { key: string; at: string; settled: boolean; html: string }
export interface PositionList { clear(): void; update(force?: boolean): Promise<void>; destroy(): void }
type PositionOptions = { source(): object; onNavigate?(): void; onChange?(): void };
export interface Host {
  translate: ReadText;
  route(path: string): string;
  headers(): Record<string, string>;
  project: Project | null;
  firstTask?: string | null;
  homeReady?(): Promise<void> | undefined;
  interaction(root: HTMLElement, handlers: InteractionClientHost): InteractionClient;
  receipts: InputReceipts;
  teamComposerDrafts?: boolean;
  showToast?(message: string, failed?: boolean): void;
  openItem?(surface: string, id: string, title: string, opened?: { focus?: boolean; /** What to show of it: a round of a conversation. */ at?: string }): void;
  openBeside?(surface: string, id: string, title: string): void;
  pluginTitle?(surface: string): string;
  placeholder?(project: Project | null): string;
  /** Where no one project is open (the project list): the spaces a new conversation can be about, and the one the input speaks to now. */
  spaces?(): { id: string; label: string; current: boolean }[];
  /** Turns the input to another of those spaces (`setProject`). */
  moveTo?(id: string): void;
  lineEvent?(subject: Subject): LineEvent | null;
  lineEvents?(): LineEvent[];
  lineFocus?(subject: Subject | null): void;
  lineAttention?(): void;
  lineConversation?(state: ConversationKey): void;
  lineCard?(node: HTMLElement, event: LineEvent & { composed: boolean }): { destroy(): void; update(): void };
  linePlaced?(row: { subject: Subject; title: string; serves: Subject[]; own: boolean }): string;
  linePlace?(subject: Subject): void;
  lineWaiting?(): WaitingRow[];
  lineWaitingGo?(key: string): void;
  records?: {
    cardChoice(work: string, card: string, revision: number, picks: string[]): void;
    watchCard(node: HTMLElement, work: string, card: string, revision: number): void;
  };
  positions?: { mount(root: HTMLElement, read: (body: unknown, signal: AbortSignal) => Promise<unknown>, options: PositionOptions): PositionList;
    objects?(root: HTMLElement, read: (body: unknown, signal: AbortSignal) => Promise<unknown>, options: PositionOptions): import("../project-position.js").PositionObjects;
    workCard?(root: HTMLElement, port: import("../home/work-card.js").WorkCardPort): import("../home/work-card.js").WorkCardView };
  /** The home of the space this page is of, at one of its blocks. */
  goHome?(block: string): void;
  positionRead?(path: string, body: unknown, signal: AbortSignal): Promise<{ count: number; subjects?: Subject[]; can_restore?: boolean }>;
}

// The Local Host enriches the public work response with the markup it draws for the current language.
export type Question = AssistantRound["awaiting_input"][number] & { html: string; delegated_from?: AssistantDelegatedQuestion["delegated_from"] };
export type Review = AssistantPendingReview & { html: string };
export type Card = AssistantCard & { html: string };
export type StableReply = import("@molis-ai/molis-work-plugin-sdk/page-globals").StreamTextOptions["stable"];
export type Round = Omit<AssistantRound, "turns" | "awaiting_input"> & {
  turns: (AssistantRound["turns"][number] & { html?: string })[];
  awaiting_input: Question[];
  skills_html?: string;
};
export type View = Omit<AssistantWorkView, "sdk_subtasks" | "rounds" | "cards" | "reviews" | "delegated_reviews" | "delegated_questions" | "unsettled_writes"> & {
  sdk_subtasks?: { children?: Extract<AssistantWorkView["sdk_subtasks"], { children: unknown }>["children"]; error?: string };
  rounds: Round[]; cards: Card[]; reviews: Review[]; delegated_reviews?: Review[]; delegated_questions?: Question[];
  unsettled_writes?: (NonNullable<AssistantWorkView["unsettled_writes"]>[number] & { html: string })[];
  next_html?: string; next_all_html?: string; has_waiting_step?: boolean; delivery_html?: string;
};
export type Api = <T = View>(path: string, method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown, route?: string, signal?: AbortSignal) => Promise<T>;
export interface Store { get(key: string): string | null; set(key: string, value: string | null): void }
export interface Problem extends Error {
  action?: string; recovery?: string; code?: string; status?: number; callId?: string | null;
  /** The message never left: its words are still in the input. */
  unsent?: boolean;
  body?: { recovery?: string; details?: { errors?: Record<string, string>; action?: string; work?: AssistantWork; unreadable?: { material_id: string; reason: string }[] } };
}
export interface Session {
  readonly signal: AbortSignal;
  board?: import("@molis-ai/molis-work-plugin-sdk/ui").ConversationBoardState;
  project: Project | null;
  works: AssistantWork[];
  curId: string | null;
  view: View | null;
  problem: Problem | null;
  curEvent: string | null;
  eventTabs: (LineEvent & { key: string })[];
  currentWorkItem: WorkItem | null;
  urgentWorks: Set<string>;
  unreadWorks: Set<string>;
  askedIn: string | null;
  justSent?: { work: string; run?: string; request: string };
  /** Non-mutating check of whether the new-conversation draft is currently sending or awaiting a receipt. */
  newDraftStatus?: () => { readonly sending: boolean; readonly checkingReceipt: boolean };
  unseen: boolean;
}
export interface Selection {
  nextScope: "personal" | "project";
  /** The role the next message changes to: null for none; left out, it stays as it is (`pendingChar`: the conversation in front; `nextChar`: a new one). */
  nextChar?: null; pendingChar?: AssistantCharacter | null;
  /** 无痕 for the conversation the next message starts: from its first word on. */
  nextRemembering?: MemoryConversation;
  /** What counts as done in it, as the person typed it. */
  readonly nextDoneWhen: ReturnType<typeof import("./done-when.js").createNextDoneWhen>;
}
export interface Starter { label: string; prompt?: string; key?: string; kind?: string; hint?: string; object_key?: string }
export interface RecordElement extends HTMLElement {
  ix?: InteractionClient; ixBase?: string; ixKey?: string; ixBound?: ChildNode | null;
}
export interface PageMessage {
  message_id: string; purpose: AssistantPluginMessage["purpose"];
  source: AssistantPluginMessage["source"] & { title: string };
  object: AssistantObjectRef | null; thread: NonNullable<AssistantPluginMessage["thread"]> | null;
  materials: { kind?: "object"; title: string; text?: string; url?: string }[];
  text: string; work_id: string | null;
}
export interface StepRowHandle {
  paint(): void;
  offer(message: PageMessage, unconfirmed: boolean): void;
}
export interface PresentationHandle {
  set(next: boolean): void;
  paint(): void;
  problem(next: Problem | null): boolean;
  showDirectory(): void;
  closeDrawer(): void;
  restore(): void;
  readonly on: boolean;
}
export interface Display {
  drawerOpen: boolean;
  presentation?: PresentationHandle; stepRow?: StepRowHandle | null;
}
export type SelectedText = { readonly text: string; readonly externalSession: boolean; readonly included: boolean };
export interface Tray {
  files: AssistantMaterial[]; sel: SelectedText | null; materialRevision: number; background: PageMessage | null;
  removed: Set<string>; joined: Set<string>; delegatedMaterials: WeakSet<AssistantMaterial>;
}
export interface Editor {
  boundPage: BarReceiver | null; declined: BarReceiver | null;
  mountedEditor: string | null; draftRestoredMount: string | null;
  itemScopeDismissed: boolean; sending: number;
}
export type Put = (child: HTMLElement) => void;

declare global {
  var molisWorkSubscribeShellEvents: typeof subscribeShellEvents | undefined;
}
