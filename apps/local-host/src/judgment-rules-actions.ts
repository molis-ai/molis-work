import { pluginManifestRevision } from "./plugin-manifest-changes.js";
import { FUNCTIONS_PROVIDER_ID, functionsActionProvider, ruleFunctionKey, ruleFunctionProvider, ruleFunctionAction, ruleFunctionReference, functionContextActions, isReadyToEvaluate, type FunctionsActionPorts } from "@molis-ai/molis-work-module-judgment-rules";
import { isDeepStrictEqual } from "node:util";
import { bindActionHandler, sceneConfigurationActions, retainActionAuthority, ActionError, type ActionRegistryPort, type ActionCallContext, type ActionClient, type ActionSceneClient, type ActionSceneReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_MCP_DESTINATION_ID, type JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { actionSceneMismatch, sceneMismatchUnavailable } from "@molis-ai/molis-work-kernel";
import { functionsConnectionSnapshot, functionsCredentialConfigured, openFunctionsService, projectRules, type FunctionsHostOptions, type SubjectOfferSource } from "./judgment-rules-host.js";
import { liveHostJudgmentRuleAuthoringCatalog } from "./recommendation-catalog.js";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { holdAssetEditPermission } from "./board-permission.js";

type FunctionContext = (caller: ActionCallContext) => { actions: ActionClient; scenes: ActionSceneClient; projectId?: string };

/**
 * Who may change or delete a saved judgment rule, answered by the Host's one permission service and nothing else: the person acting
 * directly, whoever the person allowed this rule (`asset:edit:judgment-rule:<id>`), and an enabled plugin holding `functions:manage`
 * (user decision 103, decided in the service by `ASSET_MANAGE_PERMISSIONS`, not here). The question is "may it change this rule",
 * so a delete asks `local_write` too; the delete itself stays destructive where the action is dispatched. Only an `allow` lets it
 * through; a prompt, a refusal, a check that throws, or a Host without a permission service is a refusal.
 */
export function hostJudgmentRuleEditPermission(service: LocalPermissionService | undefined): FunctionsActionPorts["holdEdit"] {
  return holdAssetEditPermission(service, "judgment-rule");
}

/** Ephemeral registrations reflect the existing function store; this is not a second function catalog. */
export class SystemFunctionsActions {
  private readonly registrations = new Map<string, { projectId?: string; hash: string; dispose(): void }>();
  private readonly projects = new Map<string, ActionRegistryPort>();
  private revision = pluginManifestRevision;
  private readonly directories = new Map<string, ReturnType<typeof projectRules>>();
  private offers: readonly SubjectOfferSource[] = [];
  private readonly ports: FunctionsActionPorts;
  private readonly removeManagement: () => void;
  private serviceResource?: ReturnType<typeof openFunctionsService>;
  readonly read: FunctionsActionPorts["read"] = operation => operation(this.service());

  constructor(private readonly registry: ActionRegistryPort, private readonly home: string, private readonly options: FunctionsHostOptions, context: FunctionContext,
    permissions: LocalPermissionService | undefined) {
    this.ports = {
      holdEdit: hostJudgmentRuleEditPermission(permissions),
      read: this.read,
      run: async operation => operation(this.service()),
      credentialAvailable: () => functionsCredentialConfigured(home, options), connectionStatus: () => functionsConnectionSnapshot(home, options),
      validateRecommendations: async (record, caller) => {
        const references = Object.values(record.action_map ?? {});
        if (!references.length) return;
        const directory = await context(caller).actions.discover(caller);
        for (const reference of references) {
          const action = directory.find(view => view.capability_id === reference.capability_id && view.provider.provider_id === reference.provider_id);
          if (!action || !action.action.audiences.some(audience => audience === "agent" || audience === "mcp")) throw new ActionError("actions.recommendation_missing", "Recommended action or version is inaccessible", { text_key: "workbench.judgment-rules.error.recommendation-missing" });
          if (!action.availability.available) throw new ActionError(action.availability.code, action.availability.reason, { text_key: action.availability.text_key, text_args: action.availability.text_args });
          if (record.subject_kinds.length && action.action.subject_kinds.length && !record.subject_kinds.some(kind => action.action.subject_kinds.includes(kind))) {
            throw new ActionError("actions.recommendation_incompatible", "Recommended action does not support this subject kind", { text_key: "workbench.judgment-rules.error.incompatible-recommendation" });
          }
          await caller.validate_authority?.(reference);
        }
        caller.signal?.throwIfAborted();
      },
      checkSave: async (current, next, caller) => {
        const { actions, scenes } = context(caller);
        const sceneOf = (record: JudgmentRuleRecord) => [record.scene_id, record.scene_version, record.scene_provider_id];
        // A save that would stop a rule from evaluating is refused before this, for every rule. Bindings matter only when a rule that
        // evaluates now keeps evaluating but might no longer fit the scene it is bound to; they are the ones in the caller's own space.
        const bound = current && isReadyToEvaluate(current) && isReadyToEvaluate(next) && !isDeepStrictEqual(
          [current.criteria, current.scene_map, current.subject_kinds, sceneOf(current)], [next.criteria, next.scene_map, next.subject_kinds, sceneOf(next)])
          ? (await scenes.usages(caller, { ...ruleFunctionAction(current), provider_id: FUNCTIONS_PROVIDER_ID })).filter(usage => usage.enabled) : [];
        const named = next.scene_id !== null && next.scene_id !== AGENT_MCP_DESTINATION_ID;
        const pinnedAlready = current !== null && next.scene_version !== null && isDeepStrictEqual(sceneOf(current), sceneOf(next));
        if (!bound.length && (!named || pinnedAlready)) return {};
        const [directory, consumers] = await Promise.all([actions.discover(caller), scenes.discoverScenes(caller)]);
        let scene: ActionSceneReference | undefined;
        if (named && !pinnedAlready) {
          const matches = consumers.filter(view => view.definition.scene_id === next.scene_id
            && (!next.scene_version || view.definition.version === next.scene_version)
            && (!next.scene_provider_id || view.provider.provider_id === next.scene_provider_id));
          if (matches.length > 1) throw new ActionError("actions.scene_ambiguous", "Multiple versions match the selected scene", { text_key: "workbench.judgment-rules.error.ambiguous-scene" });
          const matched = matches[0];
          if (!matched) throw new ActionError("actions.scene_missing", "Selected scene not found", { text_key: "workbench.judgment-rules.error.scene-missing" });
          const purpose = liveHostJudgmentRuleAuthoringCatalog(directory, matches).destinations.find(row => row.destination_id === next.scene_id
            && row.scene_version === matched.definition.version && row.provider_id === matched.provider.provider_id);
          if (!purpose) throw new ActionError("actions.scene_missing", "Selected scene is inaccessible to the caller", { text_key: "workbench.judgment-rules.error.scene-missing" });
          if (purpose.availability?.available === false) throw new ActionError(purpose.availability.code, purpose.availability.reason, { text_key: purpose.availability.text_key, text_args: purpose.availability.text_args });
          scene = { scene_id: matched.definition.scene_id, version: matched.definition.version, provider_id: matched.provider.provider_id };
        }
        if (bound.length) {
          // A rule in use keeps fitting every scene that uses it; the save is refused and the last saved rule stays in effect.
          const definition = ruleFunctionAction({ ...next, ...(scene && { scene_version: scene.version, scene_provider_id: scene.provider_id }) });
          for (const usage of bound) {
            const target = consumers.find(view => view.definition.scene_id === usage.scene_id && view.definition.version === usage.scene_version
              && (!usage.scene_provider_id || view.provider.provider_id === usage.scene_provider_id));
            if (!target) continue;
            if (target.definition.scene_id !== next.scene_id) throw new ActionError("actions.scene_incompatible", "A bound rule cannot change scenes", { text_key: "workbench.judgment-rules.error.scene-in-use" });
            const mismatch = actionSceneMismatch(target.definition,
              { ...definition, provider: { provider_id: FUNCTIONS_PROVIDER_ID, kind: "system", title: "判断规则" }, availability: { available: true } }, undefined, directory, target.provider);
            const refused = mismatch && sceneMismatchUnavailable("actions.scene_incompatible", mismatch);
            if (refused && !refused.available) throw new ActionError(refused.code, refused.reason, { text_key: refused.text_key, text_args: refused.text_args });
          }
        }
        caller.signal?.throwIfAborted();
        return scene ? { scene } : {};
      },
    };
    const management = functionsActionProvider(this.ports);
    const judgmentProviderTitle = { owner: "workbench", key: "workbench.provider.judgment-rules" } as const;
    this.removeManagement = registry.registerProvider({ ...management,
      provider: { ...management.provider, title_text: judgmentProviderTitle },
      // A rule is deleted when this Home's rule store has no rule of its key; one still being filled in is kept, only not registered.
      deleted: reference => {
        const key = ruleFunctionKey(reference);
        return key !== null && this.ports.read(service => service.getByKey(key)) === null;
      },
      definitions: [...management.definitions, ...Object.values(functionContextActions)],
      handlers: [...management.handlers,
        bindActionHandler(functionContextActions.history, (_input, caller) => {
          const { projectId } = context(caller);
          return { judgments: this.ports.read(service => service.listJudgments()).filter(row => caller.project_id
            ? row.subject.project_id === caller.project_id || (projectId !== undefined && row.subject.project_id === projectId)
            : !row.subject.project_id) };
        }),
        bindActionHandler(functionContextActions.targets, async (input, caller) => {
          const record = this.ports.read(service => service.get(input.id, caller.project_id ?? undefined));
          const { actions, scenes } = context(caller);
          const nested = retainActionAuthority(caller, { ...functionContextActions.targets, provider_id: FUNCTIONS_PROVIDER_ID });
          const [directory, consumers] = await Promise.all([actions.discover(nested), scenes.discoverScenes(nested)]);
          const targets = await Promise.all(consumers.filter(scene => scene.definition.configuration_permissions).map(async scene => {
            const query = sceneConfigurationActions(scene.definition).targets;
            const view = directory.find(view => view.capability_id === query.capability_id && view.provider.provider_id === scene.provider.provider_id);
            if (!view?.availability.available) return [];
            const result = await actions.invoke(nested, { ...query, provider_id: scene.provider.provider_id },
              { judgment: ruleFunctionReference(record) }) as { targets: import("@molis-ai/molis-work-contracts/platform/actions").ActionSceneTarget[] };
            return result.targets;
          }));
          return { targets: targets.flat() };
        }),
        bindActionHandler(functionContextActions.configure, async (args, caller) => {
          const record = this.ports.read(service => service.get(args.id, caller.project_id ?? undefined));
          const { actions, scenes } = context(caller);
          const nested = retainActionAuthority(caller, { ...functionContextActions.configure, provider_id: FUNCTIONS_PROVIDER_ID });
          const scene = (await scenes.discoverScenes(nested)).find(scene => scene.definition.scene_id === args.scene_id && scene.definition.version === args.scene_version
            && scene.provider.provider_id === args.provider_id && scene.definition.configuration_permissions);
          if (!scene) throw new ActionError("actions.binding_missing", "Original binding is missing or inaccessible", { text_key: "workbench.judgment-rules.error.binding-missing" });
          const configuration = sceneConfigurationActions(scene.definition);
          await actions.invoke(nested, { ...(args.enabled ? configuration.enable : configuration.disable), provider_id: args.provider_id },
            { binding_id: args.binding_id, judgment: ruleFunctionReference(record),
              ...(args.expected_revision !== undefined ? { expected_revision: args.expected_revision } : {}) });
          return { ok: true };
        }),
        bindActionHandler(functionContextActions.catalog, async (_input, caller) => {
          const { actions, scenes } = context(caller);
          const [directory, consumers] = await Promise.all([actions.discover(caller), scenes.discoverScenes(caller)]);
          return { catalog: liveHostJudgmentRuleAuthoringCatalog(directory, consumers) };
        }),
        bindActionHandler(functionContextActions.usages, async (input, caller) => {
          const record = this.ports.read(service => service.get(input.id, caller.project_id ?? undefined));
          const { scenes } = context(caller);
          return { usages: await scenes.usages(caller, { ...ruleFunctionAction(record), provider_id: FUNCTIONS_PROVIDER_ID }) };
        }),
      ],
    });
  }

  private service() {
    return (this.serviceResource ??= openFunctionsService(this.home, this.options, () => this.offers)).service;
  }

  openProject(projectId: string, registry: ActionRegistryPort): void {
    this.projects.set(projectId, registry);
    this.refresh();
  }

  closeProject(projectId: string): void {
    this.projects.delete(projectId);
    this.directories.delete(projectId);
    for (const [key, registration] of this.registrations) {
      if (registration.projectId !== projectId) continue;
      this.registrations.delete(key);
      registration.dispose();
    }
  }

  refresh(offers?: readonly SubjectOfferSource[]): void {
    // A grouped installation can already have changed while its single change notification is pending.
    if (offers || this.revision !== pluginManifestRevision) {
      this.revision = pluginManifestRevision;
      if (offers) this.offers = offers;
      this.directories.clear();
    }
    const rules = this.ports.read(service => service.list());
    const wanted = new Map<string, { record: JudgmentRuleRecord; registry: ActionRegistryPort; projectId?: string; homeOnly?: true }>();
    for (const record of rules) {
      if (isReadyToEvaluate(record)) wanted.set(ruleFunctionReference(record).capability_id,
        { record, registry: this.registry, ...(record.declared_by && { homeOnly: true }) });
    }
    for (const [projectId, registry] of this.projects) {
      let view = this.directories.get(projectId);
      if (!view) {
        view = projectRules(this.home, projectId, this.offers);
        this.directories.set(projectId, view);
      }
      for (const rule of rules) {
        if (!rule.declared_by) continue;
        const record = view(rule);
        if (record && isReadyToEvaluate(record)) wanted.set(JSON.stringify([projectId, record.function_key]), { projectId, record, registry });
      }
    }
    for (const [key, registration] of this.registrations) {
      if (!wanted.has(key)) { registration.dispose(); this.registrations.delete(key); }
    }
    // One project that is closing (its entry no longer takes registrations) must not stop the others, nor the rules after it.
    let failure: unknown;
    for (const [key, { projectId, record, registry, homeOnly }] of wanted) {
      const hash = JSON.stringify([record.config_hash, ruleFunctionAction(record), homeOnly]);
      const existing = this.registrations.get(key);
      if (existing?.hash === hash) continue;
      existing?.dispose();
      this.registrations.delete(key);
      const ruleProvider = ruleFunctionProvider(record, this.ports);
      try {
        const dispose = registry.registerProvider({ ...ruleProvider, home_only: homeOnly,
          provider: { ...ruleProvider.provider, title_text: { owner: "workbench", key: "workbench.provider.judgment-rules" } } });
        this.registrations.set(key, { projectId, hash, dispose });
      } catch (error) {
        if (projectId && error instanceof ActionError && error.code === "host.project_closing") {
          this.closeProject(projectId);
          continue;
        }
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  dispose(): void {
    try {
      for (const registration of this.registrations.values()) registration.dispose();
      this.registrations.clear();
      this.removeManagement();
    } finally { this.serviceResource?.close(); }
  }
}
