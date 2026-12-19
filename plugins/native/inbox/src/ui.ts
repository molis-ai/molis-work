import type { PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { UiContributionDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { INBOX_ORIGIN_SLOT } from "./identity.js";

export const INBOX_UI_CONTRIBUTION_ID = "io.molis.work.native.inbox.ui.v1";

export const inboxUiDescriptor: UiContributionDeclaration = {
  contribution_id: INBOX_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Inbox",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [{ slot_id: INBOX_ORIGIN_SLOT, accepts: [], accepts_forms: ["card"], max: 1 }],
};

export const inboxUiContribution = { descriptor: inboxUiDescriptor };

export const inboxPresentation = {
  objects: [{
    kind: "inbox_entry",
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" },
      { key: "origin", role: "origin" }, { key: "summary", role: "summary" }, { key: "judgment", role: "judgment" }],
    // Only open entries are shown (presentation.ts); each state reads as on the Inbox page (待处理、处理中), not as the ring family's word.
    status: { field: "status", map: { open: { ring: "waiting", label: { key: "inbox.projection.open" } },
      in_progress: { ring: "running", label: { key: "inbox.projection.working" } } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at", "origin"] },
      card: { fields: ["title", "status", "updated_at", "origin", "summary", "judgment"] }, peek: { fields: ["title", "status", "updated_at", "origin", "summary", "judgment"] } },
    text: { lines: ["title", "status", "updated_at", "origin", "summary", "judgment"] },
  }],
  overview: { capability_id: "inbox.presentation.overview" },
} as const satisfies PresentationDeclaration;
