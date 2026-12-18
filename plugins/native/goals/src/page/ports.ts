import type { GoalInputsCreatableKind } from "./inputs.js";

export type GoalsTranslate = (text: string, values?: Record<string, string | number>) => string;

/** Browser composition reads the active locale and structured page context from the public SDK. */
export interface GoalsPagePorts<TView> {
  proposalReviewVersion: (proposalId: string) => string;
  eventReviewVersion: (goalId: string) => string;
  readText: GoalsTranslate;
  currentLocale: () => string;
  formatDate: (value: string | null | undefined) => string;
  renderList: (values: string[], empty: string) => string;
  prefixLocalLinks: (html: string, routePrefix: string) => string;
  /** An Artifacts reference, as a chip. */
  renderReference: (value: string, label?: string) => string;
  /** The kinds a Goal's inputs offer to make new, from the plugins the page shows. */
  creatableKinds: (view: TView) => readonly GoalInputsCreatableKind[];
}
