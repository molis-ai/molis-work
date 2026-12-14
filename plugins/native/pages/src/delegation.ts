import type { ActionDelegationDeclaration } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from "./presentation.js";

const document = { key: "document", title: "Page", title_text: { key: "pages.doc.name" }, kind: PAGES_SUBJECT_KIND, field: "id" };
const folder = { key: "folder", title: "Folder", title_text: { key: "pages.delegation.folder" }, empty_title: { key: "pages.delegation.root" }, kind: PAGES_FOLDER_KIND, field: "folder_id" };
// Pages cannot prove a nonempty Goal's current project/existence at its final write boundary yet.
const goal = { key: "goal", title: "Linked Goal", title_text: { key: "pages.delegation.goal" }, empty_title: { key: "pages.delegation.no-goal" }, kind: "goal", field: "goal_id", allowed_values: [""] };
const content = ["title", "body", "markdown", "starred"];

export const pagesDelegations = {
  create: { targets: [{ ...folder, default_value: "" }, { ...goal, default_value: "" }],
    operations: [{ key: "create", title_text: { key: "pages.delegation.create" }, title: "Create documents", fields: [...content, "template_id", "folder_id", "goal_id"], targets: ["folder", "goal"], when: "always" }], control_fields: ["request_id"] },
  update: { targets: [document, folder, goal], operations: [
    { key: "edit", title_text: { key: "pages.delegation.edit" }, title: "Edit documents", fields: content, targets: ["document"], when: content },
    { key: "move", title_text: { key: "pages.delegation.move" }, title: "Move documents", fields: ["folder_id"], targets: ["document", "folder"], when: ["folder_id"] },
    { key: "associate", title_text: { key: "pages.delegation.associate" }, title: "Link a Goal", fields: ["goal_id"], targets: ["document", "goal"], when: ["goal_id"] },
  ], control_fields: ["read_version", "edited_blocks"] },
  promote: { targets: [document, goal], operations: [
    { key: "publish", title_text: { key: "pages.delegation.publish" }, title: "Save a fixed result", fields: [], targets: ["document", "goal"], when: "always" },
    { key: "associate", title_text: { key: "pages.delegation.associate" }, title: "Link a Goal", fields: ["goal_id"], targets: ["document", "goal"], when: "always" },
  ], control_fields: [] },
  delete: { targets: [document], operations: [{ key: "delete", title_text: { key: "pages.delegation.delete" }, title: "Delete documents and comments", fields: [], targets: ["document"], when: "always" }], control_fields: [] },
  discard: { targets: [document], operations: [{ key: "discard", title_text: { key: "pages.delegation.discard" }, title: "Undo creation of an unchanged document without comments", fields: [], targets: ["document"], when: "always" }], control_fields: ["creation_token"] },
} satisfies Readonly<Record<string, ActionDelegationDeclaration>>;
