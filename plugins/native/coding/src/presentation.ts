import { bindDirectoryListHandler, bindPresentationOverviewHandler, createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionCallContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineDirectoryListAction, type DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { codingCreateSessionAction } from "./route-actions.js";
import { sessionTitleFor } from "./session-title.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toDirectoryEntries, type CodingSessionStore } from "./store.js";
import type { CodingSessionEntry } from "./projection.js";
import { CODING_SESSION_MARKS } from "./session-marks.js";

const rawValues = definePresentationValuesAction("coding.presentation.values", ["coding_session"], "编码会话显示字段", ["artifact:read"]);
const values = { ...rawValues, action: { ...rawValues.action, owner_only: true as const, title_text: { key: "coding.action.presentation-values.title" }, description: "Read coding session titles, statuses, and timestamps for cards and lists.", description_text: { key: "coding.action.presentation-values.description" } } };
const rawOverview = definePresentationOverviewAction("coding.presentation.overview", "编码会话首页概况", ["artifact:read"]);
const overview = { ...rawOverview, action: { ...rawOverview.action, owner_only: true as const, title_text: { key: "coding.action.presentation-overview.title" }, description: "Read recent coding sessions and quick-start entry for the project overview.", description_text: { key: "coding.action.presentation-overview.description" } } };
const rawDirectory = defineDirectoryListAction("coding.directory.list", ["artifact:read"]);
const directoryList = { ...rawDirectory, action: { ...rawDirectory.action, owner_only: true as const } };
const { capability_id } = codingCreateSessionAction;
const start = { capability_id };
const text = { type: "string" } as const;
const entry = objectSchema({
  session_id: text, title: text, updated_at: text, state: { enum: Object.keys(CODING_SESSION_MARKS) },
  untitled: { type: "boolean" }, delegated: { type: "boolean" }, goal_id: text, goal_title: text,
}, ["session_id", "title", "updated_at", "state"]);

const stageInput = { ...objectSchema({}), additionalProperties: false } as const;

/** The first paint needs the session directory without runtime, folder, model or draft data. */
export const codingStage = createActionDefinition<InferActionInput<typeof stageInput>, { sessions: CodingSessionEntry[] }>("coding.stage.read", "query", {
  title: "读取编码会话目录", title_text: { key: "coding.action.stage.title" },
  description: "Read this project's active Coding session directory and known goal titles for the current owner.",
  description_text: { key: "coding.action.stage.description" },
  owner_only: true, audiences: ["user"], permissions: ["artifact:read"], subject_kinds: ["coding_session"],
  input_schema: stageInput,
  output_schema: objectSchema({ sessions: { type: "array", items: entry } }),
});
export const codingPresentationActions = [values, overview, directoryList, codingStage];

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

/** The session list, stage and presentation reads all belong to the local owner. */
export function createCodingPresentationHandlers(projectId: string, sessions: Pick<CodingSessionStore, "get" | "list">, ownerActorId: string | undefined, knownTitle: (goalId: string) => string | undefined) {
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
        if (session.state === "waiting-approval" || session.state === "waiting-answer" || session.state === "reconcile-required") row.state = "waiting";
        if (session.state === "running") row.state = "running";
        return row;
      }) }];
    }),
    bindActionHandler(codingStage, (_input, caller) => {
      assertOwner(caller);
      if (caller.project_id !== projectId) throw new ActionError("actions.forbidden", "The requested project does not own this directory.", { text_key: "common.error.forbidden" });
      return { sessions: toDirectoryEntries(sessions.list(projectId), knownTitle) };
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
