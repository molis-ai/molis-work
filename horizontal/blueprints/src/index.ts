import { ActionError, bindActionHandler, type ActionCallContext, type ActionExecutionContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertDirectLocalPerson } from "@molis-ai/molis-work-plugin-sdk";
import { BLUEPRINTS_PROVIDER_ID, blueprintActions, blueprintsErrors, type BlueprintAdoptionTarget, type BlueprintDraftResult, type BlueprintDraftSaveInput, type BlueprintLibraryInput, type BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { AdoptionExecution, assertCurrent, previewForReader, previewSettings, type AdoptionProgress, type SettingsAccess } from "./adopt.js";
import { AdoptionStore } from "./store.js";

export { BLUEPRINTS_BASELINE, BLUEPRINTS_HOME_TABLES, BLUEPRINTS_STORE, blueprintConfigReplica, type DiscoveredSetting, type SettingBinding } from "./store.js";
export type { AdoptionProgress, SettingsAccess };

export type BlueprintDraftScope = Pick<ActionCallContext, "actor_id" | "project_id">;

export interface BlueprintsService {
  saveDraft(scope: BlueprintDraftScope, input: BlueprintDraftSaveInput, locale: string): BlueprintDraftResult;
  readDraft(scope: BlueprintDraftScope, draftId: string): BlueprintDraftResult["draft"];
  library(scope: BlueprintDraftScope, filter: BlueprintLibraryInput): BlueprintLibraryResult;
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

export interface BlueprintHostPorts {
  readonly home: string;
  readonly locale: () => string;
  readonly access: (caller: ActionExecutionContext, projectId: string | null, preview?: BlueprintAdoptionTarget) => Promise<SettingsAccess>;
  readonly projectExists: (projectId: string) => Promise<boolean>;
  readonly ensureProject: (caller: ActionExecutionContext, id: string, displayName: string) => Promise<void>;
  readonly notify: (actor: string, progress: AdoptionProgress) => void;
}

function assertAdopter(caller: ActionExecutionContext) {
  assertDirectLocalPerson(caller, () => new ActionError("actions.forbidden", "Blueprint adoption requires the direct user", { text_key: "workbench.blueprints.error.person-only" }));
  assertCurrent(caller);
}

/** Competing changes to one setting layer run in order, including scenes that only reuse the first scene's value. */
export function blueprintProvider(host: BlueprintHostPorts): ActionProviderRegistration {
  const store = new AdoptionStore(host.home), service = new AdoptionExecution(store, host.notify);
  const active = new Map<string, Promise<void>>();
  const serialized = async <T>(by: "preview_id" | "adoption_id", id: string, caller: ActionExecutionContext, run: () => Promise<T>): Promise<T> => {
    assertAdopter(caller);
    const { row, steps } = store.load(caller, by, id);
    const keys = new Set([row.preview_id]);
    for (const { plan } of steps) if (plan) {
      const project = plan.layer === "project" || plan.binding.project_scoped ? row.project_id : null;
      keys.add(JSON.stringify([caller.actor_id, project, plan.binding.provider_id, plan.key, plan.layer]));
    }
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
      const library = store.library(caller, input), target = library.adoptions[0]?.target;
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
    bindActionHandler(a.draftRead, (input, caller) => { assertCurrent(caller); return { draft: store.draft(caller, input.draft_id) }; }),
    bindActionHandler(a.preview, async (input, caller) => {
      assertAdopter(caller);
      if (input.source.kind !== "draft") throw blueprintsErrors.part_unsupported("Package adoption is not available", { key: "workbench.blueprints.error.package-unavailable" });
      if (input.target.kind === "current_project" && !caller.project_id) throw new ActionError("actions.project_required", "Blueprint preview requires a project", { text_key: "workbench.blueprints.error.target-project-required" });
      const draft = store.draft(caller, input.source.draft_id);
      const access = await host.access(caller, input.target.kind === "current_project" ? caller.project_id : null, input.target);
      return previewSettings(store, access, caller, input, draft);
    }),
    bindActionHandler(a.apply, (input, caller) => serialized("preview_id", input.preview_id, caller, () =>
      service.apply(caller, input, project => host.access(caller, project), (id, name) => host.ensureProject(caller, id, name)))),
    bindActionHandler(a.read, (input, caller) => { assertAdopter(caller); return service.read(caller, input.adoption_id, project => host.access(caller, project)); }),
    bindActionHandler(a.revert, (input, caller) => undo("revert", caller, input)),
    bindActionHandler(a.remove, (input, caller) => undo("remove", caller, input)),
  ];
  return { provider: { provider_id: BLUEPRINTS_PROVIDER_ID, kind: "system", title: "Blueprint adoption", title_text: { owner: "workbench", key: "workbench.provider.blueprints" } },
    definitions: [a.library, a.draftSave, a.draftRead, a.preview, a.apply, a.read, a.revert, a.remove], handlers };
}
