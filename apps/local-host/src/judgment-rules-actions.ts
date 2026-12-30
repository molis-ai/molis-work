import { isExactAction } from "@molis-ai/molis-work-plugin-sdk";
import { judgmentConnection } from "@molis-ai/molis-work-service-models";
import { isDeepStrictEqual } from "node:util";
import { AGENT_MCP_DESTINATION_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, type JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import {
  ActionError, bindActionHandler, modelReadsAction, retainActionAuthority,
  type ActionCallContext, type ActionProvider, type ActionRegistryPort, type JudgmentUse, type JudgmentUseReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RegisteredJudgmentUses } from "@molis-ai/molis-work-kernel";
import { judgmentMismatchUnavailable } from "@molis-ai/molis-work-kernel";
import { FUNCTIONS_PROVIDER_ID, functionContextActions, functionsActionProvider, functionsErrors, isReadyToEvaluate, ruleFunctionAction, ruleFunctionProvider, ruleFunctionReference, type FunctionsActionPorts } from "@molis-ai/molis-work-module-judgment-rules";
import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { holdAssetEditPermission } from "./board-permission.js";
import { effectivePluginManifests, homeInstallationDirectory } from "./effective-plugin-manifests.js";
import {
  admitUseRules, functionsModelAvailable, openFunctionsService,
  projectRules, ruleDeclarer, type FunctionsHostOptions, type SubjectOfferSource,
} from "./judgment-rules-host.js";
import { createProjectJudgments, judgmentMismatch, judgmentUseOwner } from "./judgment-uses.js";
import type { HostActionClient } from "./local-host-project-line.js";
import { HOME_PROVIDER_ID } from "./local-provider-permissions.js";
import { pluginManifestRevision } from "./partition-plugin-scope.js";
import { shippedParts } from "./plugin-registry.js";
import { liveHostJudgmentRuleAuthoringCatalog } from "./recommendation-catalog.js";

// ---- Default-rule admission ----

function collectDefaultRuleOwners(manifests: Iterable<PluginManifest>, map: Map<string, string>): void {
  for (const manifest of manifests) {
    for (const use of manifest.judgment_uses ?? []) {
      if (use.default_rule && !map.has(use.default_rule.function_key)) {
        map.set(use.default_rule.function_key, manifest.plugin_uuid);
      }
    }
  }
}

export function hostRuleKeyOwners(homeDirectory = scopedMolisWorkHome()): ReadonlyMap<string, string> {
  const owners = new Map<string, string>([[SYSTEM_HOME_DOCK_FUNCTION_KEY, HOME_PROVIDER_ID]]);
  collectDefaultRuleOwners(effectivePluginManifests(undefined, homeDirectory), owners);
  if (homeDirectory) {
    // Before a fresh Home reconciles its release packages, unrecorded shipped declarations keep their reserved keys;
    // any plugin explicitly recorded (installed, running, or uninstalled) is governed solely by live effective manifests.
    const directory = homeInstallationDirectory(homeDirectory);
    collectDefaultRuleOwners(shippedParts().filter(({ manifest }) => !directory.has(manifest.plugin_uuid)).map(({ manifest }) => manifest), owners);
  }
  return owners;
}

export function admitProviderRules(homeDirectory: string | undefined, provider: ActionProvider, uses: readonly JudgmentUse[] | undefined): void {
  if (!homeDirectory || !uses?.length) return;
  const declarer = ruleDeclarer(provider);
  const ruleOwners = hostRuleKeyOwners(homeDirectory);
  for (const { default_rule: rule } of uses) {
    const owner = rule ? ruleOwners.get(rule.function_key) : undefined;
    if (rule && owner !== undefined && owner !== declarer) throw functionsErrors.rule_key_taken("Default rule key belongs to another provider", { key: "common.error.conflict" });
  }
  admitUseRules(homeDirectory, provider, uses);
}

// ---- System judgment-rules provider & live rule registrations ----

type FunctionContext = (caller: ActionCallContext) => { actions: HostActionClient; uses: readonly RegisteredJudgmentUses[]; projectId?: string };
const refusedIfUnavailable = (state: ReturnType<typeof judgmentMismatchUnavailable>) => { if (!state.available) throw refusalFromAvailability(state); };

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
  readonly modelAvailable = (): boolean => this.ports.modelAvailable();

  constructor(private readonly registry: ActionRegistryPort, readonly home: string, private readonly options: FunctionsHostOptions, context: FunctionContext,
    permissions: LocalPermissionService | undefined) {
    this.ports = {
      holdEdit: hostJudgmentRuleEditPermission(permissions),
      read: this.read,
      run: async operation => operation(this.service()),
      modelAvailable: () => functionsModelAvailable(home, options), connectionStatus: () => judgmentConnection(home),
      validateRecommendations: async (record, caller) => {
        const references = Object.values(record.action_map ?? {});
        if (!references.length) return;
        const directory = await context(caller).actions.discover(caller);
        for (const reference of references) {
          const action = directory.find(view => isExactAction(view, reference));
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
        if (current && isReadyToEvaluate(next) && this.read(service => service.breaksStandIn(next))) {
          throw new ActionError("actions.judgment_incompatible", "A rule standing in for a declared one must keep fitting its places", { text_key: "workbench.judgment-rules.error.stand-in-no-longer-fits" });
        }
        const { actions, uses } = context(caller);
        const useOf = (record: JudgmentRuleRecord) => [record.use_id, record.use_owner];
        const bound = current && isReadyToEvaluate(current) && isReadyToEvaluate(next) && !isDeepStrictEqual(
          [current.criteria, current.option_map, current.subject_kinds, useOf(current)], [next.criteria, next.option_map, next.subject_kinds, useOf(next)])
          ? (await this.judgments(actions).places(caller, uses, ruleFunctionReference(current))).filter(place => place.state === "on") : [];
        const named = next.use_id !== null && next.use_id !== AGENT_MCP_DESTINATION_ID;
        const pinnedAlready = current !== null && next.use_owner !== null && isDeepStrictEqual(useOf(current), useOf(next));
        if (!bound.length && (!named || pinnedAlready)) return {};
        const directory = await actions.discover(caller);
        let use: JudgmentUseReference | undefined;
        if (named && !pinnedAlready) {
          const purposes = liveHostJudgmentRuleAuthoringCatalog(directory, uses).destinations.filter(row => row.destination_id === next.use_id && (!next.use_owner || row.owner === next.use_owner));
          if (purposes.length > 1) throw new ActionError("actions.judgment_use_ambiguous", "Several plugins declare the selected use", { text_key: "workbench.judgment-rules.error.ambiguous-use" });
          const purpose = purposes[0];
          if (!purpose?.owner) throw new ActionError("actions.judgment_use_missing", "Selected use is missing or inaccessible to the caller", { text_key: "workbench.judgment-rules.error.use-missing" });
          if (purpose.availability?.available === false) throw refusalFromAvailability(purpose.availability);
          use = { use_id: purpose.destination_id, owner: purpose.owner };
        }
        const saved = ruleFunctionAction({ ...next, ...(use && { use_id: use.use_id, use_owner: use.owner }) });
        for (const place of bound) {
          const source = uses.find(({ provider }) => provider.provider_id === place.provider_id), declared = source?.uses.find(item => item.use_id === place.use_id);
          if (!source || !declared) continue;
          if (next.use_id !== null && place.use_id !== next.use_id) throw new ActionError("actions.judgment_incompatible", "A rule in use cannot be written for another use", { text_key: "workbench.judgment-rules.error.use-in-use" });
          const mismatch = judgmentMismatch({ use: declared, owner: judgmentUseOwner(source.provider) }, saved, directory);
          if (mismatch) refusedIfUnavailable(judgmentMismatchUnavailable("actions.judgment_incompatible", mismatch));
        }
        caller.signal?.throwIfAborted();
        return use ? { use } : {};
      },
    };
    const management = functionsActionProvider(this.ports);
    const judgmentProviderTitle = { owner: "workbench", key: "workbench.provider.judgment-rules" } as const;
    this.removeManagement = registry.registerProvider({ ...management,
      provider: { ...management.provider, title_text: judgmentProviderTitle },
      definitions: [...management.definitions, ...Object.values(functionContextActions)],
      handlers: [...management.handlers,
        bindActionHandler(functionContextActions.history, (_input, caller) => {
          const { projectId } = context(caller);
          return { judgments: this.ports.read(service => service.listJudgments()).filter(row => caller.project_id
            ? row.subject.project_id === caller.project_id || (projectId !== undefined && row.subject.project_id === projectId)
            : !row.subject.project_id) };
        }),
        bindActionHandler(functionContextActions.places, async (input, caller) => {
          const record = this.ports.read(service => service.get(input.id, caller.project_id ?? undefined));
          const { actions, uses } = context(caller);
          return { places: await this.judgments(actions).places(retainActionAuthority(caller, { ...functionContextActions.places, provider_id: FUNCTIONS_PROVIDER_ID }), uses, ruleFunctionReference(record)) };
        }),
        bindActionHandler(functionContextActions.configure, async (args, caller) => {
          const record = this.ports.read(service => service.get(args.id, caller.project_id ?? undefined));
          const { actions, uses } = context(caller);
          await this.judgments(actions).configure(retainActionAuthority(caller, { ...functionContextActions.configure, provider_id: FUNCTIONS_PROVIDER_ID }), uses, args, ruleFunctionReference(record));
          return { ok: true };
        }),
        bindActionHandler(functionContextActions.catalog, async (_input, caller) => {
          const { actions, uses } = context(caller);
          return { catalog: liveHostJudgmentRuleAuthoringCatalog(await actions.discover(caller), uses, this.home, !modelReadsAction(caller), caller.locale) };
        }),
      ],
    });
  }

  private judgments(actions: HostActionClient) {
    return createProjectJudgments({ actions, read: this.read, modelAvailable: this.ports.modelAvailable, homeDirectory: this.home });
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
    const { rules, asAsked } = this.ports.read(service => ({ rules: service.list(), asAsked: (record: JudgmentRuleRecord) => service.asAsked(record) }));
    const wanted = new Map<string, { record: JudgmentRuleRecord; registry: ActionRegistryPort; projectId?: string; homeOnly?: true }>();
    for (const stored of rules) {
      const record = asAsked(stored);
      if (isReadyToEvaluate(record)) wanted.set(ruleFunctionReference(record).capability_id,
        { record, registry: this.registry, ...(stored.declared_by && { homeOnly: true }) });
    }
    for (const [projectId, registry] of this.projects) {
      let view = this.directories.get(projectId);
      if (!view) {
        view = projectRules(this.home, projectId, this.offers);
        this.directories.set(projectId, view);
      }
      for (const rule of rules) {
        if (!rule.declared_by) continue;
        const declared = view(rule), record = declared && asAsked(declared);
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
