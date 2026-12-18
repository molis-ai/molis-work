import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { prefixLocalLinks, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { composeGoalsPage } from "../page/composition.js";
import type { GoalCollection } from "./types.js";

type GoalHost = Pick<UiPluginClientHost<HTMLElement>, "root" | "scope" | "projectId" | "projectTitle" | "route" | "view">;
type GoalRead =
  | { route_kind: "document"; view: GoalCollection; goal_id: string }
  | { route_kind: "momentum"; view: GoalCollection; goal_id?: string }
  | { route_kind: "refresh"; view: GoalCollection; goal_id?: string; projection?: "collection" };
export type ReadGoalView = (input: GoalRead, signal?: AbortSignal) => Promise<string>;

export function mountGoals(host: GoalHost): ReadGoalView {
  const { root, scope, view: { initial } } = host;
  const { view, stage, documents, selection } = composeGoalsPage(host, initial);
  const id = initial.request?.goal_id;
  const result = stage.render(view, id, selection === "archive", selection === "trash");
  root.className = "goals-stage-root workspace";
  Object.assign(root.dataset, {
    goalSurface: "", workSurface: GOALS_PLUGIN_ID, workSurfaceLabel: "Goals", boardView: selection,
    initialGoalId: result.selectedId, directGoal: String(Boolean(id)),
  });
  root.innerHTML = prefixLocalLinks(
    `${result.stage}\n${result.frame}\n${documents.renderCreateDialog(view)}\n${documents.renderGoalTrashDialog()}\n<script id="molis-work-data" type="application/json">${documents.dataJson(view)}</script>`,
    view.route_prefix,
  );

  return async (input, signal) => {
    scope.assertCurrent(signal);
    const answer = await host.view.readData({ input, signal });
    scope.assertCurrent(signal);
    const next = composeGoalsPage(host, answer);
    if (next.selection !== input.view) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
    const html = input.route_kind === "document"
      ? next.documents.renderGoalDocumentFragment(next.view, input.goal_id, input.view)
      : input.route_kind === "momentum"
        ? next.documents.renderMolisWorkMomentumFragment(next.view, input.goal_id ?? "", input.view)
        : next.stage.renderMolisWorkRefreshFragment(next.view, input.goal_id, input.view === "archive", input.view === "trash", input.projection === "collection");
    if (!html) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
    return html;
  };
}
