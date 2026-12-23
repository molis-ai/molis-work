import type { UiHelpDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const GOALS_STAGE_CONTRIBUTION_ID = "io.molis.work.goals.stage";

/** Single source of truth for Goals' Scheme A on-demand help (referenced by `goalsManifest.ui.help` and mounted on stage). */
export const GOALS_UI_HELP: UiHelpDeclaration = {
  default_topic: "page",
  topics: [{
    id: "page",
    title: { key: "goals.help.title" },
    sections: [
      { id: "what", heading: { key: "common.help.section-what" }, body: { key: "goals.help.what" } },
      { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "goals.help.example-1" }, { key: "goals.help.example-2" }] },
      { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "goals.help.scope" } },
      { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "goals.help.advanced-summary" }, body: { key: "goals.help.advanced" } },
    ],
  }],
};

export const goalsStageUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: GOALS_STAGE_CONTRIBUTION_ID, kind: "primary-page", label: "Goals",
    slots: [{ slot_id: "goals.cited", accepts: [], accepts_forms: ["card"], max: 1 }],
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "create-dialog", target_slot_id: "workbench.overlay", format: "declarative-html" },
    ],
  },
};
