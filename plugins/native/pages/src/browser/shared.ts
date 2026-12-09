import type { PlacementPutInput, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PagesPage } from "./page.js";
import type { DocumentAnswer, PagesRecord } from "./types.js";
import { pageTail } from "./request.js";

interface SharedPage {
  host: Pick<PagesPage["host"], "projectId" | "realtime"> & {
    invokeAction(ref: ActionReference, input: PlacementPutInput): Promise<unknown>;
  };
  Editor: Pick<PagesPage["Editor"], "readSharedPage">;
  api(method: "GET", path: string): Promise<DocumentAnswer>;
  sharedPreview?: PagesRecord;
}

export async function materializeShared(page: SharedPage, shared: PagesRecord) {
  const { id, title, body, created_at, updated_at } = shared;
  try {
    await page.host.invokeAction({ capability_id: "pages.placement.put", version: 1 }, {
      kind: "pages_document", target_id: id, request_id: id,
      record: { title, body, starred: false, created_at, updated_at, version: 1, comments: [] },
    });
  } catch (error) {
    // Another window may have materialized or edited the page before this read finished.
    try { return (await page.api("GET", pageTail(id))).document; }
    catch { throw error; }
  }
  return (await page.api("GET", pageTail(id))).document;
}

export async function readTeamPage(page: SharedPage, id: string): Promise<PagesRecord> {
  if (!page.host.realtime || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(id)) {
    throw new Error(globalThis.t.text("pages.realtime.unavailable"));
  }
  const project = page.host.projectId();
  const result = await page.Editor.readSharedPage(page.host, id).catch(() => { throw new Error(globalThis.t.text("pages.realtime.unavailable")); });
  if (!project || project !== page.host.projectId()) throw new Error(globalThis.t.text("pages.realtime.unavailable"));
  const time = new Date().toISOString();
  const record: PagesRecord = { id, project_id: project, title: result.title || globalThis.t.text("pages.doc.untitled"), body: result.body,
    created_at: time, updated_at: time, version: 1, folder_id: "", goal_id: "", artifact_id: "", artifact_version: 0, starred: false };
  if (result.readOnly) {
    page.sharedPreview = record;
    return record;
  }
  return materializeShared(page, record);
}
