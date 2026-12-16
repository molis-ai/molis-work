import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PluginDevelopmentInput, PluginDevelopmentResult } from "@molis-ai/molis-work-contracts/platform/tooling";
import type { PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { format, inspectLocaleSet } from "@molis-ai/molis-work-plugin-sdk/ui";
import { definitionOrigin, installIdentity, loadDevelopmentLocalePacks, loadDevelopmentPlugin, PluginRuntime, readDevelopmentManifest, refuseLocaleProblems, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { pluginHomeFor } from "./home-side.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import { PluginHostExecutor, type PluginHostExecutorOptions } from "./plugin-executor.js";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { pluginChanged, type PluginManifestView } from "./effective-plugin-manifests.js";
import { hasHostUiText, installHostUiText } from "./ui-text-provider.js";
import { activeLocale, runDevelopmentText } from "./web-locale.js";

/** Who the development run acts as: the Host fixes it for this door, so a caller's arguments never name it. */
export const PLUGIN_DEVELOPMENT_ACTOR_ID = "local-plugin-developer";

/** Public developer fixture, with the same real owner ports used by the application Host. */
export async function runPluginDevelopment(input: PluginDevelopmentInput, options: PluginHostExecutorOptions & {
  repository: PluginRuntimeRepository;
  /**
   * Lets the project's version stores ask this run what its installation declares (A3): a write is judged by the Manifest of an
   * installation in effect in the project, and this run has no supervisor of its own; `grants` is what its installation was granted while it
   * runs, nothing otherwise. Returns the way to let go of it.
   */
  bindInstallation?: (view: PluginManifestView, grants: () => readonly string[] | undefined) => () => void;
}): Promise<PluginDevelopmentResult> {
  const definition = await loadDevelopmentPlugin(input.directory);
  const { locale, words } = await developmentLanguages(input.directory, definition.manifest, input.locale);
  // A developer's run: the page renders in the chosen language, and a sentence anywhere with no language throws, so the mistake shows here (§5.2).
  return runDevelopmentText(null, () => developPlugin(input, options, definition, words, locale));
}

/**
 * Whether the run could start in the language asked for, from the Manifest and the language files alone (no code of the project is loaded). The door asks this
 * before it makes the state directory, so a wrong `--locale` or a broken language file leaves nothing behind.
 */
export async function refuseUnusableDevelopmentLanguage(directory: string, requested: string | undefined): Promise<void> {
  await developmentLanguages(directory, await readDevelopmentManifest(directory), requested);
}

async function developmentLanguages(directory: string, manifest: PluginManifest, requested: string | undefined): Promise<{ locale: string | null; words: PluginLocaleReader | null }> {
  const locale = developmentLocale(manifest, requested);
  const words = await loadDevelopmentLocalePacks(directory, manifest);
  if (words !== null && locale !== null) refuseBrokenLocaleFiles(words, locale);
  return { locale, words };
}

/** The language the run renders in: `--locale`, or the plugin's default. One the plugin does not declare is refused, saying which it has. */
function developmentLocale(manifest: PluginManifest, requested: string | undefined): string | null {
  const declared = manifest.ui?.locales;
  if (declared === undefined) {
    if (requested !== undefined) throw new ActionError("actions.input_invalid", "Requested a locale for a plugin without locale files", { text_key: "workbench.plugin-development.error.no-locales", text_args: { requested } });
    return null;
  }
  if (requested === undefined) return declared.default;
  if (!declared.available.includes(requested)) {
    // The CLI checks the language before opening the development environment.
    if (!hasHostUiText()) installHostUiText();
    const available = runDevelopmentText(activeLocale() ?? declared.default, () => format.list.text(declared.available));
    throw new ActionError("actions.input_invalid", "Requested plugin locale is not declared", {
      text_key: "workbench.plugin-development.error.unsupported-locale", text_args: { requested, available },
    });
  }
  return requested;
}

/**
 * The two languages a run can show, read before anything starts: a broken file is the author's to fix, so it stops the run with every problem it has.
 * The two are then compared as `validate` compares them (`inspectLocaleSet`): differing arguments or a key the default lacks would show an unreplaced
 * `{…}`, so they stop the run the same way (§8.3 item 7). Another language short of a key is coverage, not a fault, and does not stop it. A plugin
 * here is never a content pack, so its words are held to the strict rules.
 */
function refuseBrokenLocaleFiles(words: PluginLocaleReader, locale: string): void {
  const packs = [...new Set([words.default, locale])].flatMap(tag => words.pack(tag) ?? []);
  const read = words.problems().filter(problem => problem.blocking);
  refuseLocaleProblems(read.length > 0 ? read : inspectLocaleSet(packs, { default: words.default }));
}

async function developPlugin(input: PluginDevelopmentInput, options: Parameters<typeof runPluginDevelopment>[1], definition: Awaited<ReturnType<typeof loadDevelopmentPlugin>>,
  words: PluginLocaleReader | null, locale: string | null): Promise<PluginDevelopmentResult> {
  const needsPartition = definition.manifest.databases?.partition !== undefined && !options.partitionScope;
  const fallbackHome = needsPartition && !options.home && options.projectLibrary?.path ? dirname(options.projectLibrary.path) : undefined;
  if (fallbackHome) ensureStorageSpace(fallbackHome);
  const home = options.home ?? (fallbackHome ? pluginHomeFor(fallbackHome) : undefined);
  const partitionScope = options.partitionScope ?? (needsPartition && home
    ? partitionPluginScope(home.directory, options.project_id, definition.manifest.plugin_uuid, installIdentity(definition.manifest))
    : undefined);
  if (!options.partitionScope && partitionScope) mkdirSync(partitionScope.root, { recursive: true, mode: 0o700 });
  const runtime = new PluginRuntime(options.repository, new PluginHostExecutor({ ...options, ...(home ? { home } : {}), ...(partitionScope ? { partitionScope } : {}), record: id => options.repository.get(id), localePacks: given => definitionOrigin(given) === definition ? words : null }), { installationChanged: () => pluginChanged(home?.directory), actions: options.actions, owners: HOST_CODE_OWNERS, inProcess: { admit: new Set([definition]) } });
  const installed = runtime.install({ definition, deployment: "local", ...(input.grants === undefined ? {} : { grants: input.grants }), retain_private_data: true });
  const id = installed.install.install_id;
  const inEffect = () => { const state = runtime.get(id)?.state; return state === "installed" || state === "running"; };
  let release: (() => void) | undefined;
  let result: Omit<PluginDevelopmentResult, "installation">;
  const ended = new AbortController();
  const current = () => { ended.signal.throwIfAborted(); if (runtime.get(id)?.state !== "running") throw new ActionError("actions.plugin_unavailable", "Development plugin stopped", { text_key: "common.error.plugin-unavailable" }); };
  const control = { signal: ended.signal, current, beforeEffect: async () => current() };
  try {
    release = options.bindInstallation?.({ alive: () => true, effectiveManifests: () => inEffect() ? [definition.manifest] : [], knownPluginIds: () => [definition.manifest.plugin_uuid] },
      // Its own start included: a held service the plugin reaches as it starts is answered by what this run was granted.
      () => { const record = runtime.get(id); return record && ["installed", "starting", "running"].includes(record.state) ? record.grants : undefined; });
    await runtime.start(id);
    const contribution = runtime.contribution(id);
    if (!contribution) throw pluginErrors.contribution_unredeemed("Plugin start returned no contribution", { key: "common.error.invalid" });
    let health: PluginDevelopmentResult["health"];
    let poll: PluginDevelopmentResult["poll"];
    const source = definition.manifest.integrations?.find(entry => entry.kind === "source");
    if (source) {
      // One source with no account: the run shows what the plugin does with nothing bound to it.
      const { connector_driver } = await contribution.sources![source.integration_id]!({ source_id: "development", connection_id: null, credential_ref: null, has_account: false, config: {} });
      health = await connector_driver.health(control);
      poll = await connector_driver.poll({ cursor: null }, control);
    } else {
      health = { ok: true, status: "connected", message: "Plugin started" };
      poll = { ok: true, mode: "live", events: [], cursor_after: null };
    }
    const rendered_ui = options.ui.list().filter(value => value.plugin_id === definition.manifest.plugin_uuid)
      .flatMap(value => (value.surfaces ?? []).map(surface => ({ contribution_id: value.contribution_id,
        surface: surface.surface_id, html: runDevelopmentText(locale, () => options.ui.render({ contribution_id: value.contribution_id, surface: surface.surface_id, model: null })) })));
    // A personal 成果 belongs to the Home's person, so the run's own versions are told apart by who produced them, not by owner.
    result = { health, poll, rendered_ui, artifacts: options.artifacts.query.listArtifacts(options.project_id)
      .filter(value => value.producer_plugin_id === definition.manifest.plugin_uuid
        && value.producer_binding_signature === definition.manifest.plugin_uuid && value.created_by === options.actor_id) };
  } finally {
    ended.abort();
    try { await runtime.uninstall(id, { retain_private_data: true }); }
    finally { release?.(); }
  }
  return { ...result, installation: runtime.get(id) };
}
