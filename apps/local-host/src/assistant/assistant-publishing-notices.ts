import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { withAssistantNotices } from "./assistant-connection-notices.js";
import { assistantWords } from "./assistant-saved-text.js";

/**
 * The person is told what the Assistant published for them (batch 111-1, publish-and-reference §4): which content, to which project, and where
 * it is recorded but not finished, so it will be carried out later. One notice for one version in one project, however often it is retried.
 */
export function raisePublishedNotices(home: string, version: { readonly version_uuid: string; readonly title: string }, projects: readonly { readonly project_id: string; readonly title: string; readonly finished: boolean }[]): void {
  withAssistantNotices(home, true, store => {
    for (const project of projects) {
      store.raiseNotice(LOCAL_PERSON_ACTOR_ID, { kind: "result", work_title: version.title, text: assistantWords(project.finished ? "workbench.assistant-notice.published" : "workbench.assistant-notice.publish-unfinished", { title: version.title, project: project.title }) },
        `published:${version.version_uuid}:${project.project_id}:${project.finished}`);
    }
  });
}
