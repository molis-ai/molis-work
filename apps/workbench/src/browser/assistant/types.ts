import type {
  AssistantCard, AssistantCharacter, AssistantExecutorOffer, AssistantMaterial, AssistantPendingReview,
  AssistantRound, AssistantWork, AssistantWorkView,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  ComposerDraftAdapter, ComposerOutcome, InteractionClient, InteractionClientHost,
} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { InputReceipts } from "@molis-ai/molis-work-design-system";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import type { subscribeShellEvents } from "../shell-event-stream.js";
import type { createStepRow } from "./step-row.js";
import type { createPresentation } from "./stage.js";
import type { PageMessage } from "./page-messages.js";

export type ReadText = typeof globalThis.t.text;
export type Subject = { kind: string; id: string };
export type WorkItem = { id: string; name: string };
export type Project = { id: string; title?: string };
export interface LineEvent { subject: Subject; title: string; mark: string; owner?: string; group?: string }
export interface WaitingRow { key: string; at: string; settled: boolean; html: string }
export interface PositionList { clear(): void; update(force?: boolean): Promise<void>; destroy(): void }
export interface Host {
  translate: ReadText;
  route(path: string): string;
  headers(): Record<string, string>;
  project: Project | null;
  interaction(root: HTMLElement, handlers: InteractionClientHost): InteractionClient;
  receipts: InputReceipts;
  teamComposerDrafts?: boolean;
  showToast?(message: unknown, failed?: boolean): void;
  openItem?(surface: string, id: string, title: string): void;
  pluginTitle?(surface: string): string;
  placeholder?(project: Project | null): string;
  onExecutors?(id: string, offers: AssistantExecutorOffer[] | null): void;
  lineEvent?(subject: Subject): LineEvent | null;
  lineEvents?(): LineEvent[];
  lineFocus?(subject: Subject | null): void;
  lineAttention?(): void;
  lineConversation?(state: { unread: boolean }): void;
  lineCard?(node: HTMLElement, event: LineEvent & { composed: boolean }): { destroy(): void; update(): void };
  linePlaced?(row: { subject: Subject; title: string; serves: Subject[]; own: boolean }): string;
  linePlace?(subject: Subject): void;
  lineWaiting?(): WaitingRow[];
  lineWaitingGo?(key: string): void;
  records?: {
    cardChoice(work: string, card: string, revision: number, picks: string[]): void;
    watchCard(node: HTMLElement, work: string, card: string, revision: number): void;
  };
  positions?: { mount(root: HTMLElement, read: (body: unknown, signal: AbortSignal) => Promise<unknown>, options: { source(): object; onNavigate?(): void }): PositionList };
  positionRead?(path: string, body: unknown, signal: AbortSignal): Promise<{ count: number; subjects?: Subject[]; can_restore?: boolean }>;
}

// The Local Host enriches the public work response with the markup it draws for the current language.
export type Question = AssistantRound["awaiting_input"][number] & { html: string; from_composer?: boolean; draft_from_composer?: string };
export type Review = AssistantPendingReview & { html: string };
export type Card = AssistantCard & { html: string };
export type Round = Omit<AssistantRound, "turns" | "awaiting_input"> & {
  turns: (AssistantRound["turns"][number] & { html?: string })[];
  awaiting_input: Question[];
  skills_html?: string;
};
export type View = Omit<AssistantWorkView, "sdk_subtasks" | "rounds" | "cards" | "reviews"> & {
  sdk_subtasks?: { children?: Extract<AssistantWorkView["sdk_subtasks"], { children: unknown }>["children"]; error?: string };
  rounds: Round[]; cards: Card[]; reviews: Review[];
  next_html?: string; next_all_html?: string; has_waiting_step?: boolean; delivery_html?: string;
};
export type Api = <T = View>(path: string, method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown, route?: string) => Promise<T>;
export interface Store { get(key: string): string | null; set(key: string, value: string | null): void }
export interface Problem extends Error {
  action?: string; action_kind?: string; code?: string; status?: number;
  body?: { details?: { errors?: Record<string, string>; action?: string; action_kind?: string; work?: AssistantWork; unreadable?: { material_id: string; reason: string }[] } };
}
export interface Session {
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
  unseen: boolean;
}
export interface Selection {
  nextScope: "personal" | "project"; nextExec: string; nextMode: string;
  nextChar?: AssistantCharacter | null; pendingChar?: AssistantCharacter | null; talkDraft: string;
}
export interface Display {
  drawerOpen: boolean; discussionMode: boolean; discussionThreadId: string;
  presentation?: ReturnType<typeof createPresentation>; stepRow?: ReturnType<typeof createStepRow> | null;
}
export type SelectedText = { text: string; surface: HTMLElement | null; externalSession: boolean };
export interface Tray {
  files: AssistantMaterial[]; sel: SelectedText | null; materialRevision: number; background: PageMessage | null;
  removed: Set<string>; joined: Set<string>; delegatedMaterials: WeakSet<AssistantMaterial>;
}
export interface Editor {
  boundPage: BarReceiver | null; declined: BarReceiver | null;
  mountedEditor: string | null; draftRestoredMount: string | null;
  itemScopeDismissed: boolean; handedOver: boolean; sending: number;
}
export type Put = (child: HTMLElement) => void;

declare global {
  var molisWorkSubscribeShellEvents: typeof subscribeShellEvents | undefined;
  var molisWorkDiscussion: {
    openInBottom(threadId: string): void; leaveBottom(): void; syncPrimaryYield(): void;
    topics(): { id: string; title: string; updated_at: string }[]; unread(): Record<string, number>;
    memberCount(): number; dockRight(): void; activeTitle(): string; send(text: string): Promise<ComposerOutcome>;
    draftKey(id: string): string; draftAdapter(id: string): ComposerDraftAdapter;
  } | undefined;
}
