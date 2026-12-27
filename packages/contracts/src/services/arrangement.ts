import { objectSchema } from "../platform/shared-helpers.js";
import { inputSchemaFor, type ActionDefinition, type ActionSchema } from "../platform/actions.js";
import { defineErrorCodes } from "../platform/action-errors-and-client.js";
import { BLUEPRINT_SOURCE_SCHEMA, type BlueprintSource } from "../platform/blueprints.js";

/**
 * Arranging a space (118-2): the tools the Assistant holds only in an arranging conversation, which one of the arranging entries opens
 * (the first run, a new project, an empty project, a folder opened as a project). An ordinary conversation is never offered them
 * (`agent_session`), and none of them opens a plugin, makes a role or a project: a proposal is a scene draft, adopted by the person's own
 * press through `system.blueprints`.
 */
export const ARRANGEMENT_PROVIDER_ID = "system.arrangement";

/** What kind of conversation an action is for, and a round's own kind: written by the Host from the work, never by an input. */
export const ARRANGEMENT_SESSION = "arrangement";

export const arrangementErrors = /* @__PURE__ */ defineErrorCodes("arrangement", {
  /** The round's conversation arranges nothing, or its arrangement was already adopted or left. */
  closed: "conflict",
  /** No material of this arrangement has the label asked for. */
  material_missing: "not_found",
  /** The proposal named by this change was replaced, taken back or adopted. */
  change_gone: "conflict",
});

/** Where the arrangement goes: a project not made yet, the person's own space, or a project they have. */
export type ArrangementTargetKind = "new_project" | "personal" | "project";

export interface ArrangementPlugin { plugin_uuid: string; name: string; summary?: string }
export interface ArrangementMaterial { label: string; title: string; chars: number }

export interface ArrangementRoleProposal { title: string; instructions: string }

/** What the Assistant proposed, as the page previews it. `unknown_plugins` are the ids no plugin on this computer has: nothing opens for them. */
export interface ArrangementProposal {
  source: BlueprintSource;
  understanding: string;
  title: string;
  first_task: string;
  /** The plugins it opens, those of a ready-made scene too: the plan says what they work with (a code folder) before the person says yes. */
  plugins: string[];
  /** The open plugins this proposal takes out of the space's directory; what they keep stays. Empty for a project not made yet. */
  put_away: string[];
  unknown_plugins: string[];
  /** What the plugins on this computer cannot do for this purpose, in the Assistant's words. */
  gaps: string[];
}

export interface ArrangementState {
  target: ArrangementTargetKind;
  /** What the space already has; null for a project not made yet. `guidance` is null when it could not be read. */
  space: { title: string; plugins: ArrangementPlugin[]; roles: string[]; guidance: string[] | null } | null;
  /** Every plugin on this computer a space can open. */
  available_plugins: ArrangementPlugin[];
  /** What the person chose to be read. Held and left-out files are never listed. */
  materials: ArrangementMaterial[];
  proposal: ArrangementProposal | null;
}

export interface ArrangementScene {
  source: BlueprintSource;
  title: string;
  /** What it is for and the first thing to do in it. A setup the person saved says neither. */
  work?: string;
  plugins: string[];
  roles: string[];
  first_task?: string;
  /** The space already holds this scene. */
  in_use?: true;
}

export interface ArrangementMaterialReadInput { label: string; offset?: number; length?: number }
/** What the person brought is somebody's text: it travels marked, whatever the round's instructions say (S-13). */
export interface ArrangementMaterialReadResult { label: string; title: string; trust: "untrusted"; text: string; next: number | null }

export interface ArrangementProposeInput {
  understanding: string;
  title: string;
  /** A ready-made scene or one the person saved, as it is, by its id. What it opens and sets up is its own, so nothing else is listed beside it. */
  scene?: string;
  plugins?: string[];
  put_away?: string[];
  roles?: ArrangementRoleProposal[];
  first_task: string;
  gaps?: string[];
}
/** `change_id` takes this proposal back while it is the latest one (`arrangement.proposal.undo`). */
export interface ArrangementProposeResult { change_id: string; unknown_plugins: string[]; proposal: ArrangementProposal }

const token = { type: "string", pattern: "\\S" } as const;
const tokens = { type: "array", items: token } as const;
const nullValue = { type: "null" } as const;
const plugin = objectSchema({ plugin_uuid: token, name: token, summary: token }, ["plugin_uuid", "name"]);
const proposal = objectSchema({
  source: BLUEPRINT_SOURCE_SCHEMA, understanding: token, title: token, first_task: token, plugins: tokens, put_away: tokens, unknown_plugins: tokens, gaps: tokens,
});
const none = objectSchema({});

const state = objectSchema({
  target: { enum: ["new_project", "personal", "project"] },
  space: { oneOf: [objectSchema({ title: token, plugins: { type: "array", items: plugin }, roles: tokens, guidance: { oneOf: [tokens, nullValue], description: "What the project is told in every conversation. Null when it could not be read: say so instead of taking it for none." } }), nullValue] },
  available_plugins: { type: "array", items: plugin },
  materials: { type: "array", items: objectSchema({ label: token, title: { type: "string" }, chars: { type: "integer", minimum: 0 } }) },
  proposal: { oneOf: [proposal, nullValue] },
});
const scenes = objectSchema({ scenes: { type: "array", items: objectSchema({
  source: BLUEPRINT_SOURCE_SCHEMA, title: token, work: token, plugins: tokens, roles: tokens, first_task: { type: "string" }, in_use: { const: true },
}, ["source", "title", "plugins", "roles"]) } });
const materialInput = inputSchemaFor<ArrangementMaterialReadInput>()(objectSchema({
  label: token, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1 },
}, ["label"]));
const materialOutput = objectSchema({
  label: token, title: { type: "string" }, trust: { const: "untrusted" }, text: { type: "string" }, next: { oneOf: [{ type: "integer", minimum: 0 }, nullValue] },
});
const proposeInput = inputSchemaFor<ArrangementProposeInput>()(objectSchema({
  understanding: { ...token, description: "One sentence naming what this looks like, for the person to confirm or correct." },
  title: { ...token, description: "A short name for the space." },
  scene: { ...token, description: "The source.plugin_id or source.setup_id of a scene from arrangement.scenes.list, to propose that scene exactly as it is. Leave out plugins, put_away and roles." },
  plugins: { ...tokens, uniqueItems: true, description: "plugin_uuid values from available_plugins, most useful first. Required unless scene is given." },
  put_away: { ...tokens, uniqueItems: true, description: "For a space that already exists: plugin_uuid values from space.plugins to take out of its directory. What they keep stays." },
  roles: { type: "array", items: objectSchema({ title: token, instructions: token }) },
  first_task: { ...token, description: "The first thing to do there, as a request the person could send." },
  gaps: { ...tokens, description: "What none of the available plugins can do for this purpose." },
}, ["understanding", "title", "first_task"]));

function arrangementAction<Input, Output>(capability_id: string, title: string, description: string, operation: "query" | "command",
  input_schema: ActionSchema, output_schema: ActionSchema, more: Partial<ActionDefinition["action"]> = {}): ActionDefinition<Input, Output> {
  return { capability_id, operation, action: {
    title, description, audiences: ["agent"], plugin: false, agent_session: ARRANGEMENT_SESSION, input_schema, output_schema,
    scope: "project", permissions: [], subject_kinds: [],
    kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", ...more,
  } };
}

export const arrangementActions = {
  state: arrangementAction<Record<string, never>, ArrangementState>("arrangement.state.read", "Read the space being arranged",
    "Read what this space already has, the plugins available on this computer, the materials the person chose and the current proposal.", "query", none, state),
  scenes: arrangementAction<Record<string, never>, { scenes: ArrangementScene[] }>("arrangement.scenes.list", "List ready-made scenes",
    "List the ready-made and saved scenes the person can use instead of a new arrangement. One marked in_use is already set up in this space.", "query", none, scenes),
  material: arrangementAction<ArrangementMaterialReadInput, ArrangementMaterialReadResult>("arrangement.materials.read", "Read a chosen material",
    "Read one chosen material by its label, whole or from an offset. Pass next as the offset to go on.", "query", materialInput, materialOutput),
  propose: arrangementAction<ArrangementProposeInput, ArrangementProposeResult>("arrangement.proposal.save", "Save the proposed arrangement",
    "Save the proposed arrangement for the person to preview, replacing the previous one. Nothing opens until the person accepts it.", "command", proposeInput,
    objectSchema({ change_id: token, unknown_plugins: tokens, proposal }), { undo: { capability_id: "arrangement.proposal.undo", input: { change_id: "change_id" } } }),
  undo: arrangementAction<{ change_id: string }, { proposal: ArrangementProposal | null }>("arrangement.proposal.undo", "Take back the proposed arrangement",
    "Take back the latest proposed arrangement and return to the one before it, if there was one.", "command", objectSchema({ change_id: token }),
    objectSchema({ proposal: { oneOf: [proposal, nullValue] } }), { audiences: ["agent", "user"] }),
  /** An ordinary conversation's one way here: it tidies nothing itself, and offers the person the page that does. */
  tidy: arrangementAction<Record<string, never>, { opened: true }>("arrangement.tidy.open", "Open the tidy-up page",
    "Open the page where the person tidies up this project: what is open now, a list of changes to look over, and one undo for all of it. When they ask to tidy, reorganize or slim down the project's plugins, roles or setup, offer this with suggest-action instead of changing those yourself.",
    "query", none, objectSchema({ opened: { const: true } }), { audiences: ["agent", "user"], agent_session: undefined,
      result_view: {
        summary: "Project organization page opened",
        summary_text: { owner: "workbench", key: "workbench.action-result.arrangement-tidy-opened" },
        link: {
          label: "Open organization page",
          label_text: { owner: "workbench", key: "workbench.action-result.open-tidy" },
          href_template: "/onboarding?mode=new-project&project={project_id}&tidy",
        },
      } }),
  /** The other way out of an ordinary conversation: nothing is saved here, the person looks at what would be and saves it themselves. */
  setup: arrangementAction<Record<string, never>, { opened: true }>("arrangement.setup.open", "Look at this project as a setup to keep",
    "Open the view where the person looks over how this project is set up (open plugins, roles, workflows, how the panes stand) and keeps it as a setup to start other projects from. Documents, project guidance, chosen objects and accounts stay behind. When they ask to keep, save or reuse this arrangement, offer this with suggest-action; you cannot save it for them.",
    "query", none, objectSchema({ opened: { const: true } }), { audiences: ["agent", "user"], agent_session: undefined,
      result_view: {
        summary: "Ready to review and save as a project template",
        summary_text: { owner: "workbench", key: "workbench.action-result.arrangement-setup-ready" },
        link: {
          label: "Review and save template",
          label_text: { owner: "workbench", key: "workbench.action-result.review-setup" },
          href_template: "/projects/{project_id}?save-setup",
        },
      } }),
};
