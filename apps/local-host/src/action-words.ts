import type { HostHomeParts } from "./project-host-ports.js";
import { fragmentCandidateKey } from "./contextual/ranking.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ruleFunctionKey } from "@molis-ai/molis-work-contracts/modules/functions";
import {
  ActionError,
  actionErrorFromAvailability,
  bindActionHandler,
  ACTION_REFERENCE_SCHEMA,
  ACTION_USAGE_SCHEMA,
  ACTION_USAGES_INPUT_SCHEMA,
  ACTION_USAGES_INPUT_TYPE,
  ACTION_USAGES_OUTPUT_TYPE,
  defineActionUsagesAction,
  intakeMaterial,
  sceneConfigurationActions,
  type ActionCallContext,
  type ActionClient,
  type ActionDefinition,
  type ActionHandlerBinding,
  type ActionProviderRegistration,
  type ActionReference,
  type ActionSceneDefaultRule,
  type ActionSceneDefinition,
  type ActionUsage,
  type ActionView,
  type InferActionInput,
  type IntakeNeed,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, mcpActionReference, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { providerTextOwner, resolveManifestText, textArgs, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { activeLocale, localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { ActionCallRecord } from "./action-call-log.js";
import { installedPluginDeclarations } from "./effective-plugin-manifests.js";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-action-client.js";
import { HOST_SURFACE_REGISTRATIONS } from "./platform-sync-catalog.js";
import { SYSTEM_LIBRARY_WORDS } from "./system-action-words.js";
import { actionProviderReaders, manifestWordResolver, resolveActionProviderTitle, workbenchDisplayReader, workbenchPlatformText } from "./ui-text-provider.js";
import { currentLocale } from "./web-locale.js";

export type ActionLocaleReaders = Pick<ReadonlyMap<string, PluginTextReader | null>, "get"> & {
  readonly scenes?: readonly PluginManifest[];
};

/** A consumer supplies the labels for its configurable targets and its default judgment.
 * Match the declaration's own identities. Never parse its title, version or instructions. The declarations are the platform's parts and
 * the Home's installations, the same for every plugin, and the project's running releases over them. */
function sceneLabels(project: ActionLocaleReaders | undefined, home: string | undefined) {
  type Operation = keyof ReturnType<typeof sceneConfigurationActions>;
  const configuration = new Map<string, { owner: string; scene: ActionSceneDefinition; op: Operation }>();
  const rules = new Map<string, { owner: string; declaration: ActionSceneDefaultRule } | null>();
  const remember = (manifest: PluginManifest) => {
    const owner = manifest.plugin_uuid;
    for (const scene of manifest.action_scenes ?? []) {
      if (scene.configuration_permissions) {
        const generated = sceneConfigurationActions(scene);
        for (const op of Object.keys(generated) as Operation[]) {
          configuration.set(JSON.stringify([owner, generated[op].capability_id]), { owner, scene, op });
        }
      }
      const declaration = scene.default_rule;
      if (declaration) {
        const id = declaration.function_key;
        // A second claimant must never supply words for another publisher's rule.
        rules.set(id, rules.has(id) ? null : { owner, declaration });
      }
    }
  };
  const declared = [...HOST_SURFACE_REGISTRATIONS.map(({ manifest }) => manifest), ...installedPluginDeclarations(home).flatMap(({ manifest }) => manifest ? [manifest] : [])];
  for (const manifest of declared) {
    if (project?.get(manifest.plugin_uuid) === undefined) remember(manifest);
  }
  for (const manifest of project?.scenes ?? []) remember(manifest);
  return (view: Omit<ActionView, "availability">, rule: string | null) => {
    const owner = view.provider.plugin_id;
    if (view.provider.kind === "plugin" && owner) {
      return configuration.get(JSON.stringify([owner, view.capability_id]));
    }
    const match = rule && rules.get(rule);
    // The saved action can be a personal rule or a different release. Only localize an unchanged default.
    return match && match.declaration.name === view.action.title && match.declaration.instructions === view.action.description
      ? match : undefined;
  };
}

/** A destination's words in the reader's language: its name, its button, what it needs first, and what dropping a file on it does. */
interface DestinationWords { readonly title?: string; readonly intake?: string; readonly attach?: string; readonly needs?: readonly IntakeNeed[]; readonly file?: string }

/** People read the action's declared display words, including those owned by the system library. */
export function resolveActionLibraryWords<T extends Omit<ActionView, "availability">>(
  actions: readonly T[],
  options: {
    readonly host?: Pick<HostHomeParts, "shelf">;
    readonly homeDirectory?: string;
    readonly projectReaders?: ActionLocaleReaders;
    readonly locale?: string | null;
  } = {},
): {
  readonly titles: ReadonlyMap<T, string>;
  readonly descriptions: ReadonlyMap<T, string>;
  readonly providers: ReadonlyMap<T, string>;
  readonly fragments: ReadonlyMap<string, { readonly title: string; readonly hint: string }>;
  readonly verbs: ReadonlyMap<T, DestinationWords>;
} {
  const titles = new Map<T, string>();
  const descriptions = new Map<T, string>();
  const providers = new Map<T, string>();
  const fragments = new Map<string, { title: string; hint: string }>();
  const verbs = new Map<T, DestinationWords>();
  const readers = new Map<string, PluginTextReader | null>();
  const locale = options.locale ?? activeLocale() ?? currentLocale();
  let display: ReturnType<typeof workbenchDisplayReader> | undefined;
  let sceneFor: ReturnType<typeof sceneLabels> | undefined;
  const readerForOwner = actionProviderReaders(owner => options.projectReaders?.get(owner), options.host?.shelf, options.homeDirectory);
  for (const view of actions) {
    const { kind, provider_id, plugin_id } = view.provider;
    const identity = JSON.stringify([kind, provider_id, plugin_id]);
    if (!readers.has(identity)) {
      let reader: PluginTextReader | null = null;
      if (kind === "system") {
        reader = workbenchPlatformText;
      } else if (kind === "plugin" && plugin_id) {
        // The project's running release first, then the package the plugin's installation runs, the same for every plugin.
        reader = readerForOwner(plugin_id);
      }
      readers.set(identity, reader);
    }
    const reader = readers.get(identity) ?? null;
    // The reader is read from the plugin's Manifest; without one, the Plugin Runtime's stamp on the provider says whose words these are.
    const owner = kind === "system" ? WORKBENCH_TEXT_OWNER : reader?.textOwner ?? providerTextOwner(view.provider);
    const resolve = manifestWordResolver(reader, locale);
    const system = kind === "system" ? SYSTEM_LIBRARY_WORDS[`${provider_id}/${view.capability_id}`] : undefined;
    const title = view.action.title_text ?? system?.title;
    const description = view.action.description_text ?? system?.description;
    if (title) titles.set(view, resolveManifestText(owner, view.action.title, title, resolve));
    if (description) descriptions.set(view, resolveManifestText(owner, view.action.description, description, resolve));
    const rule = ruleFunctionKey({ provider_id, capability_id: view.capability_id });
    if (view.capability_id.startsWith("scenes.") || (rule && !title)) {
      const scene = (sceneFor ??= sceneLabels(options.projectReaders, options.homeDirectory ?? options.host?.shelf?.homeDirectory ?? scopedMolisWorkHome()))(view, rule);
      const source = scene && readerForOwner(scene.owner);
      if (scene && source) {
        const lookup = manifestWordResolver(source, locale);
        if ("declaration" in scene) {
          const { name_text, description_text } = scene.declaration;
          if (name_text) titles.set(view, resolveManifestText(source.textOwner, view.action.title, name_text, lookup));
          if (description_text) descriptions.set(view, resolveManifestText(source.textOwner, view.action.description, description_text, lookup));
        } else {
          const name = resolveManifestText(source.textOwner, scene.scene.title, scene.scene.title_text, lookup);
          const args = [{ name: "scene", kind: "text" as const, text: name }];
          const { text } = display ??= workbenchDisplayReader(locale);
          const workbenchOwner = workbenchPlatformText.owner;
          switch (scene.op) {
            case "targets":
              titles.set(view, text({ owner: workbenchOwner, key: "workbench.capability-library.scene-targets.title", args }));
              descriptions.set(view, text({ owner: workbenchOwner, key: "workbench.capability-library.scene-targets.description", args }));
              break;
            case "enable":
              titles.set(view, text({ owner: workbenchOwner, key: "workbench.capability-library.scene-enable.title", args }));
              descriptions.set(view, text({ owner: workbenchOwner, key: "workbench.capability-library.scene-enable.description", args }));
              break;
            case "disable":
              titles.set(view, text({ owner: workbenchOwner, key: "workbench.capability-library.scene-disable.title", args }));
              descriptions.set(view, text({ owner: workbenchOwner, key: "workbench.capability-library.scene-disable.description", args }));
              break;
          }
        }
      }
    }
    if (view.provider.title_text !== undefined) {
      providers.set(view, resolveActionProviderTitle(view.provider, { locale, readerForOwner }));
    }
    for (const choice of view.action.fragment_offer_choices ?? []) {
      if (!choice.title_text && !choice.hint_text) continue;
      fragments.set(fragmentCandidateKey({ provider_id, capability_id: view.capability_id }, choice), {
        title: resolveManifestText(owner, choice.title, choice.title_text, resolve),
        hint: resolveManifestText(owner, choice.hint, choice.hint_text, resolve),
      });
    }
    const { intake, attach } = view.action;
    const intakeVerb = intake && "verb_text" in intake && intake.verb_text ? resolveManifestText(owner, intake.verb, intake.verb_text, resolve) : undefined;
    const attachVerb = attach?.verb_text ? resolveManifestText(owner, attach.verb, attach.verb_text, resolve) : undefined;
    const needs = intake && "needs" in intake ? intake.needs?.map(need => ({ ...need, title: need.title_text ? resolveManifestText(owner, need.title, need.title_text, resolve) : need.title,
      ...(need.blank !== undefined && need.blank_text ? { blank: resolveManifestText(owner, need.blank, need.blank_text, resolve) } : {}) })) : undefined;
    const intakeTitle = intake && "title_text" in intake && intake.title_text ? resolveManifestText(owner, intake.title, intake.title_text, resolve) : undefined;
    const file = intakeMaterial(intake, "file"), fileHint = file?.hint_text ? resolveManifestText(owner, file.hint, file.hint_text, resolve) : undefined;
    if (intakeTitle !== undefined || intakeVerb !== undefined || attachVerb !== undefined || needs || fileHint !== undefined) verbs.set(view, { ...(intakeTitle === undefined ? {} : { title: intakeTitle }), ...(fileHint === undefined ? {} : { file: fileHint }), ...(intakeVerb === undefined ? {} : { intake: intakeVerb }), ...(attachVerb === undefined ? {} : { attach: attachVerb }), ...(needs ? { needs } : {}) });
  }
  return { titles, descriptions, providers, verbs, fragments };
}

/**
 * Call records as a person reads them: each action's and provider's title in the reader's language, from the keys the record kept
 * (`ActionCallRecord.words`), read the way the capability library reads the live action. A record with no words keeps the title it was given.
 */
export function localizeCallRecords<R extends ActionCallRecord>(rows: readonly R[], options: Parameters<typeof resolveActionLibraryWords>[1] = {}): R[] {
  const views = rows.map(row => ({ capability_id: row.capability_id,
    provider: { provider_id: row.provider_id, title: row.provider_title, ...row.words?.provider },
    action: { title: row.title, description: "", ...(row.words?.title_text ? { title_text: row.words.title_text } : {}) } }) as Omit<ActionView, "availability">);
  const words = resolveActionLibraryWords(views, options);
  return rows.map((row, index) => row.words
    ? { ...row, title: words.titles.get(views[index]!) ?? row.title, provider_title: words.providers.get(views[index]!) ?? row.provider_title } : row);
}

// ── Action usages provider ───────────────────────────────────────────────────────────────────────────────────────────

interface ReportedActionUsage extends ActionUsage { source: ActionReference; reporter: string }
export interface ActionUsagesResult { usages: ReportedActionUsage[]; issues: string[] }

const readDefinition: ActionDefinition<InferActionInput<typeof ACTION_USAGES_INPUT_SCHEMA>, ActionUsagesResult> = { capability_id: "actions.usages.read", operation: "query", action: {
  title: "能力的使用位置", description: "Find saved references to this capability across plugins, including workflow steps, role scopes and external grants. Do not invoke the capability.", kind: "query", effect: "read", scope: "home", scheduling: "concurrent",
  audiences: ["user", "agent", "mcp"], space: "home", permissions: [], subject_kinds: [], input_schema: ACTION_USAGES_INPUT_SCHEMA,
  output_schema: { type: "object", properties: { usages: { type: "array", items: { ...ACTION_USAGE_SCHEMA, properties: { ...ACTION_USAGE_SCHEMA.properties, source: ACTION_REFERENCE_SCHEMA, reporter: { type: "string" } },
    required: [...ACTION_USAGE_SCHEMA.required, "source", "reporter"] } }, issues: { type: "array", items: { type: "string" } } }, required: ["usages", "issues"] } } };

/**
 * Reporters are found by their contract type in the caller's own directory (its project, or Home). Owners the caller
 * may not read are not in that directory; one that is listed but refuses this caller is named in `issues`.
 * Registered once at Home, so every project sees the same query.
 */
export function actionUsagesProvider(clientFor: (caller: ActionCallContext) => ActionClient, permissions?: () => UnifiedPermissionService | undefined): ActionProviderRegistration {
  const read = readDefinition;
  const grants = defineActionUsagesAction("mcp.grants.usages", "对外接入的授权", [], "home");
  // Which clients may call what is the owner's own configuration; other clients never read it.
  const grantReporter: typeof grants = { ...grants, action: { ...grants.action, audiences: ["user"] } };
  const handlers: ActionHandlerBinding[] = [bindActionHandler(read, async (input, caller) => {
    const client = clientFor(caller);
    const directory = await client.discover(caller);
    const reporters = directory.filter(view => view.action.input_type === ACTION_USAGES_INPUT_TYPE && view.action.output_type === ACTION_USAGES_OUTPUT_TYPE);
    const usages: ReportedActionUsage[] = [], issues: string[] = [];
    const report = (reporter: string, error: unknown) => issues.push(readWorkbenchText("workbench.action-usages.error.report", caller.locale,
      textArgs({ reporter, reason: localizeWebErrorMessage(error, "common.error.unavailable", caller.locale) })));
    for (const reporter of reporters) {
      if (!reporter.availability.available) { report(reporter.provider.title, actionErrorFromAvailability(reporter.availability)); continue; }
      const source = { capability_id: reporter.capability_id, provider_id: reporter.provider.provider_id };
      try {
        const result = await client.invoke(caller, source, { action: input.action }) as { usages: ActionUsage[] };
        const ids = new Set<string>();
        for (const usage of result.usages) {
          if (ids.has(usage.usage_id)) throw new ActionError("actions.usage_invalid", "Duplicate usage id from action reporter", { text_key: "common.error.invalid" });
          ids.add(usage.usage_id);
        }
        usages.push(...result.usages.map(usage => ({ ...usage, source, reporter: reporter.provider.title })));
      } catch (error) {
        report(reporter.provider.title, error);
      }
    }
    return { usages, issues };
  })];
  // Each client's decision belongs to one provider and capability, whatever its version.
  if (permissions) handlers.push(bindActionHandler(grantReporter, async (input, caller) => {
    const service = permissions();
    const { capability_id, provider_id } = input.action;
    const key = provider_id ? capability.mcpAction(provider_id, capability_id) : capability.action("");
    const saved = service ? await listClientGrants(service, caller, key) : [];
    return { usages: saved.flatMap(grant => {
      const target = mcpActionReference(grant.capability);
      if (target?.capability_id !== capability_id || (provider_id && target.provider_id !== provider_id)
        || grantProjectId(grant) !== caller.project_id) return [];
      const client = grantClientId(grant), project = grantProjectId(grant), enabled = grant.effect === "allow";
      return [{
        usage_id: JSON.stringify([client, project, target.provider_id]),
        title: client === "agent:prologue"
          ? readWorkbenchText("workbench.action-usages.grant.builtin-ai", caller.locale)
          : readWorkbenchText("workbench.action-usages.grant.mcp-client", caller.locale, textArgs({ client })),
        detail: readWorkbenchText(enabled ? "workbench.action-usages.grant.enabled" : "workbench.action-usages.grant.disabled", caller.locale),
        enabled,
        href: `/settings/runtimes?${new URLSearchParams({ client, ...(project ? { project } : {}) })}`,
      }];
    }) };
  }));
  return {
    provider: { provider_id: "system.action-usages", title: "能力", title_text: { owner: "workbench", key: "workbench.provider.action-usages" }, kind: "system" },
    definitions: permissions ? [read, grantReporter] : [read], handlers,
  };
}
export const actionUsageActions = { read: readDefinition };
