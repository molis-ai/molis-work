import type { ImMember, ImMessage, ImRoom, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";

export interface DiscussionState {
  projectId: string;
  booted: boolean;
  booting: Promise<boolean> | null;
  member: ImMember | null;
  room: ImRoom | null;
  members: ImMember[];
  threads: ImThread[];
  unread: Record<string, boolean | number>;
  target: { kind: "main" | "thread"; threadId: string };
  messages: ImMessage[];
  before: number | null;
  locate: string;
  sourceMessage: ImMessage | null;
  quote: { id: string; author: string; body: string } | null;
  subjects: (ActionSubject & { label: string })[];
  dockedRight: boolean;
  bottomActive: boolean;
  error: string;
  retryRefresh: boolean;
  seq: number;
}

export function createState(): DiscussionState {
  return {
    projectId: "",
    booted: false,
    booting: null,
    member: null,
    room: null,
    members: [],
    threads: [],
    unread: {},
    target: { kind: "main", threadId: "" },
    messages: [],
    before: null,
    locate: "",
    sourceMessage: null,
    quote: null,
    subjects: [],
    dockedRight: false,
    bottomActive: false,
    error: "",
    retryRefresh: false,
    seq: 0,
  };
}

export const projectId = () => document.body?.dataset.projectId || "";
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
};
export const errorText = (error: unknown) => {
  if (typeof molisWorkRequest?.text === "function")
    return molisWorkRequest.text(error) || globalThis.t.text("workbench.discussion.request-failed");
  return (
    (error !== null && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message) ||
    globalThis.t.text("workbench.discussion.request-failed")
  );
};
export const imApi = <T>(path: string, body?: unknown) =>
  molisWorkRequest<T>("/im/api" + path, {
    ...(body === undefined ? {} : { body }),
    fallback: globalThis.t.text("workbench.discussion.request-failed"),
  });
