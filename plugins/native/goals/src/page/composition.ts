import type { UiPageData, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  activeUiLocale, format, prefixLocalLinks, renderArtifactReference, renderList, renderSubjectArtifacts, t as uiText,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalsStageData } from "../stage-action.js";
import { createGoalsDocuments } from "./documents.js";
import type { GoalsPagePorts } from "./ports.js";
import { createGoalsRenderers } from "./renderers.js";
import type { GoalsPageView } from "./view.js";
import { createGoalsWorkbenchStage } from "./workbench-stage.js";

/** Compose the page in the plugin frame, including dialogs and all partial refreshes. */
export function createGoalsPage<TView extends GoalsPageView>(ports: GoalsPagePorts<TView>) {
  const goals = createGoalsRenderers<TView>(ports);
  const documents = createGoalsDocuments<TView>({ ...ports, goals });
  return { goals, documents };
}

/** Only the current frame’s stage action supplies goal data. The platform supplies the project and the visible artifact versions. */
export function composeGoalsPage(host: Pick<UiPluginClientHost, "projectId" | "projectTitle" | "route">, result: UiPageData<unknown>) {
  const { context, data } = result as UiPageData<GoalsStageData>;
  const locale = activeUiLocale();
  if (!data || !context || !locale) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
  if (data.route_error) throw Object.assign(new Error(data.route_error.error), data.route_error);
  const versions = new Map(data.proposal_versions.map(entry => [entry.proposal_id, entry.review_version]));
  const ports: GoalsPagePorts<GoalsPageView> = {
    proposalReviewVersion(id) {
      const version = versions.get(id);
      if (!version) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
      return version;
    },
    eventReviewVersion(id) {
      if (!data.selected || data.selected.goal_id !== id) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
      return data.selected.review_version;
    },
    readText: uiText.text, currentLocale: () => locale,
    formatDate: at => at ? format.date(at, "datetime-numeric") : uiText.text("goals.document-ui.not-recorded"),
    renderReference: renderArtifactReference, creatableKinds: () => context.creatable_kinds, prefixLocalLinks, renderList,
  };
  const page = createGoalsPage(ports);
  const { selected } = data;
  const artifact = context.artifacts;
  const states = new Map(data.presentation_states.map(({ goal_id, status }) => [goal_id, status]));
  const decorate = (item: GoalsPageView["goals"][number]) => ({ ...item,
    ...(item.goal.goal_id === selected?.goal_id ? { event_document: selected.document } : {}),
    ...(artifact && item.goal.goal_id === artifact.subject_id
      ? { artifact_embed_html: renderSubjectArtifacts(artifact), artifact_outputs: artifact.outputs, artifact_inputs: artifact.inputs } : {}),
    ...(states.has(item.goal.goal_id) ? { presentation_status: states.get(item.goal.goal_id) } : {}),
  });
  const projectId = host.projectId();
  const project = projectId ? { project_id: projectId, display_name: host.projectTitle() } : null;
  const snapshot = project
    ? { ...data.collection.snapshot, board: { ...data.collection.snapshot.board, project_id: "" } }
    : data.collection.snapshot;
  const view: GoalsPageView = { ...data.collection, snapshot, project, demo: context.demo, route_prefix: host.route(""),
    goals: data.collection.goals.map(decorate), archived_goals: data.collection.archived_goals.map(decorate), trashed_goals: data.collection.trashed_goals.map(decorate) };
  return { view, stage: createGoalsWorkbenchStage(page, ports), documents: page.documents, selection: data.selection };
}
