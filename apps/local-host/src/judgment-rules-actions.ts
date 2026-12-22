import { isDeepStrictEqual } from "node:util";
import { AGENT_MCP_DESTINATION_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, type JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import {
  ActionError, bindActionHandler, retainActionAuthority, sceneConfigurationActions,
  type ActionCallContext, type ActionClient, type ActionProvider, type ActionProviderRegistration,
  type ActionRegistryPort, type ActionSceneClient, type ActionSceneDefinition, type ActionSceneReference,
  type ActionSceneTarget,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { actionSceneMismatch, sceneMismatchUnavailable } from "@molis-ai/molis-work-kernel";
import {
  FUNCTIONS_PROVIDER_ID, functionContextActions, functionsActionProvider, functionsErrors,
  isReadyToEvaluate, ruleFunctionAction, ruleFunctionKey, ruleFunctionProvider, ruleFunctionReference,
  type FunctionsActionPorts,
} from "@molis-ai/molis-work-module-judgment-rules";
import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { holdAssetEditPermission } from "./board-permission.js";
import {
  admitSceneRules, functionsConnectionSnapshot, functionsCredentialConfigured, openFunctionsService,
  projectRules, ruleDeclarer, type FunctionsHostOptions, type SubjectOfferSource,
} from "./judgment-rules-host.js";
import { HOME_PROVIDER_ID } from "./local-provider-permissions.js";
import { pluginManifestRevision } from "./partition-plugin-scope.js";
import { shippedParts } from "./plugin-registry.js";
import { liveHostJudgmentRuleAuthoringCatalog } from "./recommendation-catalog.js";
import { SYSTEM_SCENE_WORDS } from "./system-action-words.js";

// ---- Scene default-rule admission ----

let owners: ReadonlyMap<string, string> | undefined;

export function hostRuleKeyOwners(): ReadonlyMap<string, string> {
  owners ??= new Map([
    ...shippedParts().flatMap(({ manifest }) => (manifest.action_scenes ?? []).flatMap(scene => scene.default_rule ? [[scene.default_rule.function_key, manifest.plugin_uuid] as const] : [])),
    [SYSTEM_HOME_DOCK_FUNCTION_KEY, HOME_PROVIDER_ID],
  ]);
  return owners;
}

export function admitProviderRules(homeDirectory: string | undefined, provider: ActionProvider, scenes: readonly ActionSceneDefinition[] | undefined): void {
  if (!homeDirectory || !scenes?.length) return;
  const declarer = ruleDeclarer(provider);
  for (const { default_rule: rule } of scenes) {
    const owner = rule ? hostRuleKeyOwners().get(rule.function_key) : undefined;
    if (rule && owner !== undefined && owner !== declarer) throw functionsErrors.rule_key_taken("Default rule key belongs to another provider", { key: "common.error.conflict" });
  }
  admitSceneRules(homeDirectory, provider, scenes);
}

// ---- Scene configuration actions adapter ----

export function withSceneConfigurationActions(registration: ActionProviderRegistration, scenes: ActionSceneClient): ActionProviderRegistration {
  if (!registration.scenes?.length) return registration;
  const definitions = [...registration.definitions], handlers = [...registration.handlers];
  for (const scene of registration.scenes) {
    const owner = registration.scene_handlers?.find(handler => handler.scene_id === scene.scene_id && handler.version === scene.version);
    if (!owner?.targets || !scene.configuration_permissions) continue;
    const actions = sceneConfigurationActions(scene);
    const reference = { scene_id: scene.scene_id, scene_version: scene.version, provider_id: registration.provider.provider_id };
    for (const [operation, definition] of Object.entries(actions)) {
      const words = registration.provider.kind === "system"
        ? SYSTEM_SCENE_WORDS[`${registration.provider.provider_id}/${scene.scene_id}/${operation}`] : undefined;
      definitions.push(words ? { ...definition, action: { ...definition.action, ...words } } : definition);
    }
    handlers.push(bindActionHandler(actions.targets, async (input, caller) => {
      const targets = await scenes.targets(caller, input.judgment, reference);
      await caller.validate_authority?.({ ...actions.targets, provider_id: reference.provider_id });
      return { targets };
    }, { availability: owner.configuration_availability }));
    for (const [definition, enabled] of [[actions.enable, true], [actions.disable, false]] as const) {
      handlers.push(bindActionHandler(definition, async (args, caller) => {
        const origin = { ...definition, provider_id: reference.provider_id };
        const nested = retainActionAuthority(caller, origin);
        const target = (await scenes.targets(nested, undefined, reference)).find(row => row.binding_id === args.binding_id);
        if (!target) throw new ActionError("actions.binding_missing", "Configuration target missing or inaccessible", { text_key: "workbench.scene.error.target-missing" });
        await scenes.bind(nested, { scene_id: reference.scene_id, scene_version: reference.scene_version, scene_provider_id: reference.provider_id, binding_id: args.binding_id, project_id: target.project_id, function: args.judgment,
          title: target.title, href: target.href, enabled }, { provider_id: reference.provider_id, expected_revision: args.expected_revision,
          before_write: () => caller.validate_authority?.(origin) });
        return { ok: true };
      }, { availability: caller => {
        const configuration = owner.configuration_availability?.(caller) ?? { available: true };
        return configuration.available && enabled ? owner.availability?.(caller) ?? configuration : configuration;
      } }));
    }
  }
  return { ...registration, definitions, handlers };
}

// ---- System judgment-rules provider & live rule registrations ----

type FunctionContext = (caller: ActionCallContext) => { actions: ActionClient; scenes: ActionSceneClient; projectId?: string };

export function hostJudgmentRuleEditPermission(service: LocalPermissionService | undefined): FunctionsActionPorts["holdEdit"] {
  return holdAssetEditPermission(service, "judgment-rule");
}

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
          if (!action.availability.available) throw refusalFromAvailability(action.availability);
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
          if (purpose.availability?.available === false) throw refusalFromAvailability(purpose.availability);
          scene = { scene_id: matched.definition.scene_id, version: matched.definition.version, provider_id: matched.provider.provider_id };
        }
        if (bound.length) {
          const definition = ruleFunctionAction({ ...next, ...(scene && { scene_version: scene.version, scene_provider_id: scene.provider_id }) });
          for (const usage of bound) {
            const target = consumers.find(view => view.definition.scene_id === usage.scene_id && view.definition.version === usage.scene_version
              && (!usage.scene_provider_id || view.provider.provider_id === usage.scene_provider_id));
            if (!target) continue;
            if (target.definition.scene_id !== next.scene_id) throw new ActionError("actions.scene_incompatible", "A bound rule cannot change scenes", { text_key: "workbench.judgment-rules.error.scene-in-use" });
            const mismatch = actionSceneMismatch(target.definition,
              { ...definition, provider: { provider_id: FUNCTIONS_PROVIDER_ID, kind: "system", title: "判断规则" }, availability: { available: true } }, undefined, directory, target.provider);
            const refused = mismatch && sceneMismatchUnavailable("actions.scene_incompatible", mismatch);
            if (refused && !refused.available) throw refusalFromAvailability(refused);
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
            const view = directory.find(v => v.capability_id === query.capability_id && v.provider.provider_id === scene.provider.provider_id);
            if (!view?.availability.available) return [];
            const result = await actions.invoke(nested, { ...query, provider_id: scene.provider.provider_id },
              { judgment: ruleFunctionReference(record) }) as { targets: ActionSceneTarget[] };
            return result.targets;
          }));
          return { targets: targets.flat() };
        }),
        bindActionHandler(functionContextActions.configure, async (args, caller) => {
          const record = this.ports.read(service => service.get(args.id, caller.project_id ?? undefined));
          const { actions, scenes } = context(caller);
          const nested = retainActionAuthority(caller, { ...functionContextActions.configure, provider_id: FUNCTIONS_PROVIDER_ID });
          const scene = (await scenes.discoverScenes(nested)).find(s => s.definition.scene_id === args.scene_id && s.definition.version === args.scene_version
            && s.provider.provider_id === args.provider_id && s.definition.configuration_permissions);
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
