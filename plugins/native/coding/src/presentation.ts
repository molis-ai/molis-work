import { bindDirectoryListHandler, bindPresentationOverviewHandler } from "@molis-ai/molis-work-plugin-sdk";
import { defineDirectoryListAction, type DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { codingCreateSessionAction } from "./route-actions.js";
import { sessionTitleFor } from "./session-title.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CodingSessionStore } from "./store.js";

const rawValues = definePresentationValuesAction("coding.presentation.values", ["coding_session"], "编码会话显示字段", ["artifact:read"]);
const values = { ...rawValues, action: { ...rawValues.action, owner_only: true as const, title_text: { key: "coding.action.presentation-values.title" }, description: "Read coding session titles, statuses, and timestamps for cards and lists.", description_text: { key: "coding.action.presentation-values.description" } } };
const rawOverview = definePresentationOverviewAction("coding.presentation.overview", "编码会话首页概况", ["artifact:read"]);
const overview = { ...rawOverview, action: { ...rawOverview.action, owner_only: true as const, title_text: { key: "coding.action.presentation-overview.title" }, description: "Read recent coding sessions and quick-start entry for the project overview.", description_text: { key: "coding.action.presentation-overview.description" } } };
const rawDirectory = defineDirectoryListAction("coding.directory.list", ["artifact:read"]);
const directoryList = { ...rawDirectory, action: { ...rawDirectory.action, owner_only: true as const } };
const { capability_id } = codingCreateSessionAction;
const start = { capability_id };
export const codingPresentationActions = [values, overview, directoryList];

export const codingPresentation = {
  objects: [{
    kind: "coding_session",
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" }, { key: "created_at", role: "happened_at" }],
    status: { field: "status", map: { idle: { ring: "idle" }, running: { ring: "running" }, paused: { ring: "paused" },
      "waiting-answer": { ring: "answer", attention: "needs_decision" }, "waiting-approval": { ring: "approval", attention: "needs_decision" },
      failed: { ring: "failed", attention: "failed" }, stopped: { ring: "stopped" }, cancelled: { ring: "cancelled" },
      "reconcile-required": { ring: "verify" }, queued: { ring: "queued" }, done: { ring: "done" } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at"] },
      card: { fields: ["title", "status", "created_at", "updated_at"] }, peek: { fields: ["title", "status", "created_at", "updated_at"] } },
    text: { lines: ["title", "status", "updated_at"] },
    // A session can be made into a work item on the mainline; Coding offers no 「建成」 or next step of its own.
    item: {},
  }],
  overview: { capability_id: overview.capability_id, start: [start] },
} as const satisfies PresentationDeclaration;

/** Sessions are personal, so the same owner check applies to all three reads. */
export function createCodingPresentationHandlers(projectId: string, sessions: Pick<CodingSessionStore, "get" | "list">, ownerActorId: string | undefined) {
  const assertOwner = (caller: ActionCallContext) => {
    if (!ownerActorId || caller.actor_id !== ownerActorId) {
      throw new ActionError("actions.owner_mismatch", "Presentation requires the local owner", { text_key: "common.error.forbidden" });
    }
  };
  return [
    bindDirectoryListHandler(directoryList, caller => {
      assertOwner(caller);
      return [{ rows: sessions.list(projectId).map((session): DirectoryListRow => {
        const row: DirectoryListRow = { id: session.session_id, title: sessionTitleFor(session) };
        if (session.state === "waiting-approval" || session.state === "waiting-answer") row.state = "waiting";
        if (session.state === "running") row.state = "running";
        return row;
      }) }];
    }),
    bindPresentationValuesHandler(values, (input, caller) => {
      assertOwner(caller);
      return { items: input.subjects.filter(subject => subject.kind === "coding_session").map((subject): PresentationValueItem => {
        try {
          const session = sessions.get(projectId, subject.id);
          const named = session.untitled ? tryUiText("coding.session.new-title") ?? session.title : session.title;
          const title = session.delegated ? tryUiText("coding.session.delegated-title", { title: named }) ?? named : named;
          if (!session.archived) return { subject, revision: session.updated_at, state: "ok",
            values: { title, status: session.state, updated_at: session.updated_at, created_at: session.created_at } };
        } catch (error) {
          if (!(error instanceof ActionError && error.code === "coding.session_unknown")) throw error;
        }
        return { subject, revision: "0", state: "deleted" };
      }) };
    }),
    bindPresentationOverviewHandler(overview, 50, (_input, caller) => {
      assertOwner(caller);
      const recent = sessions.list(projectId).slice(0, 5);
      return { summary: { key: recent.length ? "coding.presentation.summary" : "coding.presentation.empty" },
        subjects: recent.map(session => ({ kind: "coding_session", id: session.session_id })), start: [start] };
    }),
  ];
}
