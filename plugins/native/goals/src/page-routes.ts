import type { UiPageRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";

/** Public deep links. The frame reads changes through the stage data action. */
export const GOALS_PAGE_ROUTES: UiPageRouteDeclaration[] = [
  { route_id: "project-page", path: "/", params: { collection: "current" } },
  { route_id: "archive-page", path: "/archive", params: { collection: "archive" } },
  { route_id: "trash-page", path: "/trash", params: { collection: "trash" } },
  { route_id: "goal-page", path: "/goals/:goal_id", params: { collection: "current" } },
  { route_id: "archive-goal-page", path: "/archive/goals/:goal_id", params: { collection: "archive" } },
  { route_id: "trash-goal-page", path: "/trash/goals/:goal_id", params: { collection: "trash" } },
];
