import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { ActionError, bindActionHandler, type ActionCallContext, type ActionExecutionContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertDirectLocalPerson, inspectBlueprint } from "@molis-ai/molis-work-plugin-sdk";
import { BLUEPRINTS_PROVIDER_ID, blueprintActions, blueprintsErrors, type BlueprintAdoptionTarget, type BlueprintDraftResult, type BlueprintDraftSaveInput, type BlueprintLibraryInput, type BlueprintLibraryPack, type BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { AdoptionExecution, assertCurrent, previewForReader, previewScene, type AdoptionProgress } from "./adopt.js";
import { captureSpace, setupRow } from "./capture.js";
import type { AdoptionAccess, ContentBinding, ContentOwner } from "./owners.js";
import type { SettingsAccess } from "./settings-owner.js";
import { AdoptionStore, pluginsOpened, type SceneSnapshot } from "./store.js";

export { BLUEPRINTS_HOME_TABLES, blueprintConfigReplica, type DiscoveredSetting, type SettingBinding } from "./store.js";
export { arrangementProvider, type ArrangementHostPorts, type ArrangementRecord, type ReplacedProposal } from "./arrangement.js";
export type { AdoptionAccess, AdoptionProgress, ContentBinding, ContentOwner, SceneSnapshot, SettingsAccess };

export type BlueprintDraftScope = Pick<ActionCallContext, "actor_id" | "project_id">;

export interface BlueprintsService {
  saveDraft(scope: BlueprintDraftScope, input: BlueprintDraftSaveInput, locale: string): BlueprintDraftResult;
  readDraft(scope: BlueprintDraftScope, draftId: string): BlueprintDraftResult["draft"];
  library(scope: BlueprintDraftScope, filter: BlueprintLibraryInput): Omit<BlueprintLibraryResult, "packs">;
}

/** Scoped blueprint draft & library service backed by the package-internal adoption store. */
export function createBlueprintsService(home: string): BlueprintsService {
  const store = new AdoptionStore(home);
  return {
    saveDraft: (scope, input, locale) => store.saveDraft(scope, input, locale),
    readDraft: (scope, draftId) => store.draft(scope, draftId),
    library: (scope, filter) => store.library(scope, filter),
  };
}

/** Asked by whoever else turned a Skill on, before turning it off again: a scene that found it on wrote nothing, so the Skill's own record does not tell. */
export const sceneUsesSkill = (home: string, scope: BlueprintDraftScope, skill: { readonly install_id: string; readonly skill_id: string; readonly revision: number }): boolean =>
  new AdoptionStore(home).holdsSkill(scope, skill);

export interface BlueprintHostPorts {
  readonly home: string;
  readonly locale: () => string;
  readonly access: (caller: ActionExecutionContext, projectId: string | null, preview?: BlueprintAdoptionTarget) => Promise<AdoptionAccess>;
  /** The scenes that packages on this computer carry, in the reader's language. The person's own saved ones are kept here. */
  readonly packs: (caller: ActionExecutionContext) => readonly SceneSnapshot[];
  readonly projectExists: (projectId: string) => Promise<boolean>;
  readonly ensureProject: (caller: ActionExecutionContext, id: string, displayName: string) => Promise<void>;
  readonly notify: (actor: string, progress: AdoptionProgress) => void;
}

function assertAdopter(caller: ActionExecutionContext) {
  assertDirectLocalPerson(caller, () => new ActionError("actions.forbidden", "Blueprint adoption requires the direct user", { text_key: "workbench.blueprints.error.person-only" }));
  assertCurrent(caller);
}

/** Competing changes to one space run in order, including scenes that only reuse what the first scene wrote. */
export function blueprintProvider(host: BlueprintHostPorts): ActionProviderRegistration {
  const store = new AdoptionStore(host.home), service = new AdoptionExecution(store, host.notify);
  const active = new Map<string, Promise<void>>();
  const serialized = async <T>(by: "preview_id" | "adoption_id", id: string, caller: ActionExecutionContext, run: () => Promise<T>): Promise<T> => {
    assertAdopter(caller);
    const { row, steps, preview } = store.load(caller, by, id);
    // What a plugin, a role or a Skill step touches is only known once it runs, so scenes going into one space run in order; so do those
    // that write what the person keeps across projects.
    const keys = new Set([row.preview_id, JSON.stringify([caller.actor_id, row.project_id])]);
    const layers = new Map(preview.parts.map(part => [part.part_id, part.layer]));
    if (steps.some(({ part_id, plan }) => layers.get(part_id) === "personal" || plan?.kind === "setting" && !plan.binding.project_scoped)) keys.add(JSON.stringify([caller.actor_id, null]));
    const previous = Array.from(keys, key => active.get(key));
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    for (const key of keys) active.set(key, pending);
    try {
      await Promise.all(previous);
      assertCurrent(caller);
      return await run();
    } finally {
      release();
      for (const key of keys) if (active.get(key) === pending) active.delete(key);
    }
  };
  const a = blueprintActions;
  const undo = <Op extends "remove" | "revert">(op: Op, caller: ActionExecutionContext, input: { adoption_id: string; request_id: string }) =>
    serialized("adoption_id", input.adoption_id, caller, () => service.undo(caller, input, op, project => host.access(caller, project)));
  const handlers = [
    bindActionHandler(a.library, async (input, caller) => {
      assertAdopter(caller);
      const one = "adoption_id" in input && input.adoption_id !== undefined || "preview_id" in input && input.preview_id !== undefined;
      const used = one ? undefined : store.scenesInUse(caller);
      const packs = one ? [] : [...store.setups(caller).map(setup => setupRow(setup, used!.has(setup.source.setup_id))),
        ...host.packs(caller).flatMap(({ source, blueprint }): BlueprintLibraryPack[] => source.kind === "package" ? [{
        source, title: blueprint.title, ...(blueprint.purpose && { work: blueprint.purpose.work }), ...(blueprint.example_task && { first_task: blueprint.example_task.input }),
        part_ids: blueprint.parts.map(part => part.part_id), plugins: pluginsOpened(blueprint),
        ...(blueprint.place && { place: blueprint.place }), ...(blueprint.ask && { ask: blueprint.ask }), ...(used!.has(source.plugin_id) && { in_use: true }) }] : [])];
      const library: BlueprintLibraryResult = { packs, ...store.library(caller, input) }, target = library.adoptions[0]?.target;
      if (library.preview) previewForReader(library.preview);
      if (library.preview?.target.kind === "new_project" && target?.kind === "project") {
        library.target_created = await host.projectExists(target.project_id);
        assertAdopter(caller);
      }
      return library;
    }),
    bindActionHandler(a.draftSave, async (input, caller) => {
      await caller.beforeEffect(); assertCurrent(caller);
      return store.saveDraft(caller, input, caller.locale ?? host.locale());
    }),
    bindActionHandler(a.draftRestore, async ({ change }, caller) => {
      await caller.beforeEffect(); assertCurrent(caller);
      store.restoreDraft(caller, change);
      return { restored: true as const };
    }),
    bindActionHandler(a.draftRead, (input, caller) => { assertCurrent(caller); return { draft: store.draft(caller, input.draft_id) }; }),
    bindActionHandler(a.setupCapture, async (_input, caller) => {
      assertAdopter(caller);
      if (!caller.project_id) throw new ActionError("actions.project_required", "Only a space can be read as a setup", { text_key: "common.error.project-required" });
      return captureSpace(await host.access(caller, caller.project_id), caller);
    }),
    bindActionHandler(a.setupSave, async (input, caller) => {
      assertAdopter(caller);
      const { title, parts } = input.blueprint;
      // What the person saw is what is kept: nothing of it is read again, and nothing that is theirs alone can be in it.
      if (inspectBlueprint(input.blueprint, { source: "draft" }).length || !("literal" in title) || !title.literal.trim() || parts.some(({ proposal }) => proposal.kind === "connection"))
        throw new ActionError("actions.input_invalid", "A setup needs a name and at least one part, and carries no connection", { text_key: "common.error.invalid" });
      await caller.beforeEffect(); assertCurrent(caller);
      return store.saveSetup(caller, input, caller.locale ?? host.locale());
    }),
    bindActionHandler(a.setupRead, (input, caller) => { assertAdopter(caller); return store.setup(caller, input.setup_id); }),
    bindActionHandler(a.setupDelete, async (input, caller) => {
      assertAdopter(caller);
      await caller.beforeEffect(); assertCurrent(caller);
      return store.deleteSetup(caller, input.setup_id);
    }),
    bindActionHandler(a.preview, async (input, caller) => {
      assertAdopter(caller);
      if (input.target.kind === "current_project" && !caller.project_id) throw new ActionError("actions.project_required", "Blueprint preview requires a project", { text_key: "workbench.blueprints.error.target-project-required" });
      const { source } = input;
      // What was drafted outside every project may land in the person's own space as well as in a project it makes.
      const scene = source.kind === "saved" ? store.setup(caller, source.setup_id) : source.kind === "draft" ? caller.project_id === PERSONAL_SPACE_PROJECT_ID && store.draftOutside(caller, source.draft_id) || store.draft(caller, source.draft_id)
        : host.packs(caller).find(pack => pack.source.kind === "package" && pack.source.plugin_id === source.plugin_id);
      if (!scene) throw blueprintsErrors.part_unsupported("Scene package is not on this computer", { key: "workbench.blueprints.error.package-unavailable" });
      const access = await host.access(caller, input.target.kind === "current_project" ? caller.project_id : null, input.target);
      return previewScene(store, access, caller, input, scene);
    }),
    bindActionHandler(a.apply, (input, caller) => serialized("preview_id", input.preview_id, caller, () =>
      service.apply(caller, input, project => host.access(caller, project), (id, name) => host.ensureProject(caller, id, name)))),
    bindActionHandler(a.read, (input, caller) => { assertAdopter(caller); return service.read(caller, input.adoption_id, project => host.access(caller, project)); }),
    bindActionHandler(a.revert, (input, caller) => undo("revert", caller, input)),
    bindActionHandler(a.remove, (input, caller) => undo("remove", caller, input)),
  ];
  return { provider: { provider_id: BLUEPRINTS_PROVIDER_ID, kind: "system", title: "Blueprint adoption", title_text: { owner: "workbench", key: "workbench.provider.blueprints" } },
    definitions: [a.library, a.draftSave, a.draftRestore, a.draftRead, a.preview, a.apply, a.read, a.revert, a.remove, a.setupCapture, a.setupSave, a.setupRead, a.setupDelete], handlers };
}
