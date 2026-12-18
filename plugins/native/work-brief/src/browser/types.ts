import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { BriefView } from "../actions.js";
import type { AttentionItem, BriefChange, BriefProposal, BriefVersion, BriefVersionHead, Cite, Claim, NextMark, NextOption, ProposalConflict, SourceRow } from "../model.js";

export type { ActionSubject, AttentionItem, BriefChange, BriefProposal, BriefVersion, BriefVersionHead, BriefView, Cite, Claim, NextMark, NextOption, ProposalConflict, SourceRow };

/** The common request lifetime plus the mounted page's event and timer ownership. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the brief page's client. */
export type WorkBriefHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "root" | "mount" | "invokeAction" | "view" | "readRefusal" | "projectTitle" | "projectId" | "onRefresh" | "showToast">
  & Partial<Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "onOpenRecord">> & {
  mountPluginClient(root: HTMLElement): Scope | null;
};

export interface BriefPageState {
  loading: boolean;
  /** Which brief is open (`null`: the partition's home brief; string: a topic brief or saved 111-2 copy). */
  briefId: string | null;
  /** The brief could not be read: says so, never shows an empty brief. */
  error: unknown;
  /** The current version with everything around it; `changes` compares it with the version before. */
  head: BriefView | null;
  headRead: number;
  history: Page<BriefVersionHead> | null;
  historyRead: number;
  historyLoading: boolean;
  /** An older version the person opened; null while the current one is on show. */
  old: BriefView | null;
  thenNow: "then" | "now";
  /** The open popover: "ver", or "cite:<claim>:<index>". */
  pop: string;
  /** The sentence being edited (its claim id), or "+" for a new one of the person's own. */
  editing: string;
  /** The person's picks for a waiting proposal, by claim id. */
  picks: Record<string, "mine" | "theirs">;
  /** What the last refresh reported, until the page is left or refreshed again. */
  delta: { changed: boolean; version: number; changes: BriefChange[] } | null;
  busy: "" | "refresh" | "write";
}

export interface BriefPage {
  host: WorkBriefHost;
  scope: Scope;
  root: HTMLElement;
  body: HTMLElement;
  state: BriefPageState;
  render(): void;
  /** A refresh may resume after the person finishes editing or a write has read back its result. */
  whenIdle(signal: AbortSignal): Promise<void>;
  /** One of Work Brief's own actions, refused or failed in the person's words. */
  call<O>(capability: string, input: unknown): Promise<O>;
  /** A short notice on the workbench's own toast; `failed` keeps it as an alert. */
  toast(message: string, failed?: boolean): void;
  /** A failure as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
  failure(error: unknown, steps?: UiFailureSteps): void;
  /** Reads the brief again: how a write whose outcome is not known is checked. */
  recheck?: () => Promise<unknown>;
  /** Runs work; a failure becomes a toast. */
  run(work: () => Promise<unknown>): void;
}
