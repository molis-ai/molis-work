import { actionReachesAudience, isIrreversible, PERSONAL_SPACE_PROJECT_ID, type ActionSchema, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_FORM_KINDS, type FormKind, type PresentationObject, type PresentationObjectAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { PLACEMENT_PROVIDER_ID, placementActions } from "@molis-ai/molis-work-contracts/services/placement";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import type { SurfaceCandidate, SurfaceCardAction, SurfaceConsequence, SurfaceItem, SurfaceItemAction, SurfaceItemNotice, SurfaceRequest, SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { presentationFormFields } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ownedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { invalidInput, subjectKey, surfaceErrors, viewRef, type SurfaceComposePorts, type SurfacePlugin } from "./ports.js";

export interface Position {
  forms: readonly FormKind[];
  refuse: ReadonlySet<string>;
  max: number;
}

const fixed = (forms: readonly FormKind[], max = Infinity): Position => ({ forms, max, refuse: new Set() });
const conversation = fixed(["chip", "card"], 6);
const attention = fixed(["row"]);
const home = fixed(["row", "card"]);

export function positionFor(slot: SurfaceSlot, plugins: readonly SurfacePlugin[]): Position {
  switch (slot.kind) {
    case "conversation":
    case "discussion": return conversation;
    case "attention": return attention;
    case "home": return home;
    case "plugin-slot": {
      const active = plugins.filter(entry => entry.plugin_id === slot.plugin_id && entry.state === "running");
      if (!active.length) throw surfaceErrors.slot_unknown("No active mount at this position", { key: "common.error.not-found" });
      const mounts = active.flatMap(plugin => plugin.slots.filter(entry => entry.slot_id === slot.slot_id && entry.accepts_forms?.length));
      const mount = mounts.length === 1 ? mounts[0] : undefined;
      return { forms: PRESENTATION_FORM_KINDS.filter(form => mount?.accepts_forms?.includes(form)), max: mount?.max ?? Infinity, refuse: new Set(mount?.refuse_kinds) };
    }
    default: throw surfaceErrors.slot_unknown("Position does not support composition", { key: "common.error.not-found" });
  }
}

export function deliveredSubjects(request: SurfaceRequest): ReadonlySet<string> {
  const keys = request.delivery_subjects?.map(subjectKey) ?? [];
  const selected = new Set(keys);
  const asked = new Set(request.subjects?.map(subjectKey));
  if (selected.size !== keys.length || keys.some(key => !asked.has(key))) {
    throw invalidInput("Delivered subjects must be requested and unique");
  }
  return selected;
}

export function formAt(position: Position, preferred: FormKind, object?: PresentationObject): Pick<SurfaceItem, "form" | "fields"> {
  const forms = [...position.forms];
  const fallback = { form: forms[0]!, fields: [] };
  if (!object) return fallback;
  const ceiling = PRESENTATION_FORM_KINDS.indexOf(preferred);
  for (const form of forms.reverse()) {
    if (PRESENTATION_FORM_KINDS.indexOf(form) > ceiling) continue;
    const chosen = presentationFormFields(object, form);
    if (!chosen || !position.forms.includes(chosen.form)) continue;
    const fields = object.fields.filter(field => chosen.fields.includes(field.key));
    return { form: chosen.form, fields: chosen.fields.map(key => ({ key, role: fields.find(field => field.key === key)!.role })) };
  }
  return fallback;
}

export function ownsView(plugin: SurfacePlugin, view: ActionView): boolean {
  return plugin.install_id === view.provider.plugin_install_id && view.provider.kind === "plugin" && view.provider.plugin_id === plugin.plugin_id
    && (plugin.scope === "project") === (view.provider.project_id !== undefined);
}

function declaredAction(ref: string, owner: SurfacePlugin, views: readonly ActionView[]): ActionView | undefined {
  const matches = views.filter(view => viewRef(view) === ref);
  const own = matches.filter(view => ownsView(owner, view));
  const choices = own.length ? own : matches;
  return choices.length === 1 ? choices[0] : undefined;
}

export function directoryAction(view: ActionView, primary: boolean): SurfaceCardAction {
  const consequence: SurfaceConsequence[] = [];
  if (view.action.external) consequence.push("external");
  if (view.action.execution?.cost === "metered") consequence.push("cost");
  if (isIrreversible(view.action.effect)) consequence.push("irreversible");
  return { ref: viewRef(view), provider_id: view.provider.provider_id, primary, ...(consequence.length ? { consequence } : {}) };
}

function actionFor(declaration: PresentationObjectAction, view: ActionView, primary: boolean): SurfaceItemAction {
  return { ...directoryAction(view, primary), ...(declaration.input_from ? { prepared_input: { ...declaration.input_from } } : {}) };
}

function noticeApplies(declaration: PresentationObjectAction, status: string | undefined, view: ActionView): boolean {
  const when = declaration.unavailable?.when;
  if (!when) return false;
  return (!when.status || (status !== undefined && when.status.includes(status)))
    && (!when.codes || (!view.availability.available && when.codes.includes(view.availability.code)));
}

function safeNext(declaration: PresentationObjectAction, view: ActionView): boolean {
  const metadata = view.action;
  const read = view.operation === "query" && (metadata.kind === "query" || metadata.kind === "navigation")
    && metadata.effect === "read" && metadata.external !== true && metadata.execution?.cost !== "metered"
    && !metadata.permissions.includes("model:invoke");
  const required = metadata.input_schema.required;
  return read && (!Array.isArray(required) || required.every(key => typeof key === "string" && Object.hasOwn(declaration.input_from ?? {}, key)));
}

function genericOperations(form: FormKind, slot: SurfaceSlot, owner: SurfacePlugin, views: readonly ActionView[], dependencies: ActionView[]): SurfaceItemAction[] {
  const actions: SurfaceItemAction[] = [{ ref: "open", primary: false }];
  if (form === "chip" || form === "row") actions.push({ ref: "peek", primary: false });
  // A conversation draws its objects itself, each where it belongs, and offers there what a card would (decision 120).
  if (form === "card" || form === "chip" && slot.kind === "conversation") {
    const available = (definition: { capability_id: string }) => views.find(view => view.availability.available
      && view.capability_id === definition.capability_id && view.provider.provider_id === PLACEMENT_PROVIDER_ID);
    // From the personal space an object reaches a project as a version the person publishes, not as a link to the original.
    const personal = views.some(view => ownsView(owner, view) && view.provider.project_id === PERSONAL_SPACE_PROJECT_ID);
    const link = personal ? undefined : available(placementActions.link), convert = available(placementActions.convert);
    if (link) { actions.push({ ref: "place", primary: false }); dependencies.push(link); }
    if (convert) { actions.push({ ref: "hand_off", primary: false }); dependencies.push(convert); }
  }
  return actions;
}

export function operationsFor(object: PresentationObject, owner: SurfacePlugin, form: FormKind, slot: SurfaceSlot, status: string | undefined,
  views: readonly ActionView[], diagnose: SurfaceComposePorts["diagnostic"]): Pick<SurfaceItem, "actions" | "notices"> & { dependencies: readonly ActionView[] } {
  const matched = (object.actions ?? []).flatMap(declaration => {
    const when = declaration.when;
    if (when?.slots && !when.slots.includes(slot.kind)) return [];
    if (when?.status && (status === undefined || !when.status.includes(status))) return [];
    const view = declaredAction(declaration.ref, owner, views);
    if (!view) { diagnose?.("action_missing", { plugin_id: owner.plugin_id, ref: declaration.ref }); return []; }
    return [{ declaration, view, notice: noticeApplies(declaration, status, view) }];
  });
  const usable = matched.filter(item => item.view.availability.available && !item.notice);
  const primary = usable.find(item => item.declaration.primary);
  const actions = usable.map(item => actionFor(item.declaration, item.view, item === primary));
  const dependencies = usable.map(item => item.view);
  const notices: SurfaceItemNotice[] = [];
  for (const item of matched) {
    const notice = item.declaration.unavailable;
    if (!item.notice || !notice) continue;
    const next = usable.find(candidate => candidate.declaration.ref === notice.next && safeNext(candidate.declaration, candidate.view));
    notices.push({ reason: ownedTextRef(notice.reason, owner.text_owner), ...(next ? { next: actionFor(next.declaration, next.view, false) } : {}) });
  }
  // A notice's next action is drawn from these same usable operations.
  actions.push(...genericOperations(form, slot, owner, views, dependencies));
  return { actions, dependencies, ...(notices.length ? { notices } : {}) };
}

const SYSTEM_META_AUTHORING_PROVIDERS: ReadonlySet<string> = new Set(["system.plugin-studio"]);

function isSystemMetaAuthoring({ provider, capability_id }: Pick<ActionView, "provider" | "capability_id">): boolean {
  return provider.kind === "system" && (
    SYSTEM_META_AUTHORING_PROVIDERS.has(provider.provider_id)
    || capability_id.startsWith("functions.authoring.")
  );
}

/**
 * A model proposes it and the person presses it, so its provider offers it to both. Any action carrying `input_type` speaks a fixed
 * platform protocol envelope (values read, search source, kit report, file-copy intake, placement/artifact/slot command) rather than a
 * free-standing surface button. Personal-space actions and system meta-authoring tools stay out of project surfaces.
 */
export function canBeProposed(view: ActionView, projectId?: string | null): boolean {
  const { action, availability } = view;
  if (!availability.available || !actionReachesAudience(action, "user") || !actionReachesAudience(action, "agent")) return false;
  if (action.input_type !== undefined) return false;
  if (action.space === "personal" && projectId !== PERSONAL_SPACE_PROJECT_ID) return false;
  if (isSystemMetaAuthoring(view)) return false;
  return true;
}

/** Read off the declaration: building every contract's validator here would hold the Host up for seconds, and most are never called. */
const needsInput = ({ required, anyOf, oneOf, allOf }: ActionSchema): boolean => Boolean(Array.isArray(required) && required.length || anyOf || oneOf || allOf);

/**
 * Everything in the caller's own directory and Skill catalog that can go on a surface, in their order. Nothing is listed here by name, so
 * what is installed, connected or enabled later is here too. `isMcpTool` is the Host's, which gives those tools their ids.
 */
export function surfaceCandidates(
  views: readonly ActionView[],
  skills: readonly SkillCatalogEntry[],
  isMcpTool: (view: ActionView) => boolean,
  options?: { readonly project_id?: string | null },
): SurfaceCandidate[] {
  return [
    ...views.filter(view => canBeProposed(view, options?.project_id)).map((view): SurfaceCandidate => {
      const { primary: _primary, ...identity } = directoryAction(view, false), { title, description, effect, subject_kinds, input_schema } = view.action;
      return { kind: isMcpTool(view) ? "mcp_tool" : "action", title, description, provider: view.provider.title, ...identity, effect, subject_kinds: [...subject_kinds], needs_input: needsInput(input_schema) };
    }),
    ...skills.filter(skill => skill.availability.available && skill.state !== "off" && skill.user_invocable).map((skill): SurfaceCandidate => ({
      kind: "skill", title: skill.name, description: skill.description, provider: skill.pack.title, skill: skill.ref,
      ...(skill.when_to_use ? { when_to_use: skill.when_to_use } : {}), applies_to: skill.applies_to,
    })),
  ];
}
