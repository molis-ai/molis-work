import { declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentDefinitionRegistration, AgentDefinitionSource } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { judgmentRulePrompt, type PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { definitionOrigin, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { agentDeclarationsFor, agentDefinitionsFor, agentRegistration, assertInstructionRoles, declaredMethods } from "./agent-definitions/agent-definitions.js";
import { notRunning } from "./agent-definitions/skill-settings.js";
import { builtinRegistrations } from "./agent-definitions/builtin-agents.js";
import type { PluginPlatformHome } from "./home-side.js";
import { pluginPackageText } from "./ui-text-provider.js";
import { installedLocalePacks } from "./installed-code-definition.js";
import { bindAgentDisplayWords } from "./agent-definitions/display-words.js";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable } from "@molis-ai/molis-work-host-base";

/** An installId identifies one plugin UUID. Even content declaring nothing can become the newest one still running. */
type Hold = { pendingGeneration?: string };
type HeldVersion = { order: number; holds: Set<Hold>; registration: AgentDefinitionRegistration | null };
type Installation = { owner: string; nextOrder: number; versions: Map<string, HeldVersion>; remembered?: HeldVersion };
// Each installation's holds are its running instances': they leave with them, and every instance stops before its Host lets the Home go.
const holders = homeSlot("plugin-instruction-holds", () => new Map<string, Installation>());
const heldInstallation = (home: PluginPlatformHome, installId: string) => existingHomeTable(home.directory, holders)?.get(installId);
let hostOwners: ReadonlySet<string> | undefined;

// Re-enabling a disabled project can still be cancelled. Runtime also starts disabled records to restore a failed upgrade.
const pendingEnable = new AsyncLocalStorage<string | undefined>();

export function withPendingPluginEnable<T>(generation: string | undefined, start: () => Promise<T>): Promise<T> {
  return pendingEnable.run(generation, start);
}

/** Decision 70: there is no version order; the content that started holding last is the newest (a replacement starts after what it replaces). */
function newerThan(row: HeldVersion, previous: HeldVersion | undefined): boolean {
  return !previous || row.order > previous.order;
}

/** Track the declarations held here, independently of the Runtime's installation identity.
 * A package digest covers every file. A native Manifest omits Prompt and method bodies. */
function contentOf({ package_digest, manifest, prompt_bodies, methods }: PluginDefinition): string {
  if (package_digest) return package_digest;
  const digest = pluginManifestDigest(manifest);
  if (!manifest.prompts?.length && !manifest.methods?.length) return digest;
  const bodies = canonicalJsonText([prompt_bodies, methods?.map(({ skill_id, body }) => [skill_id, body])], "null");
  return `${digest}:${promptHash(bodies)}`;
}

function newestHeld(installation: Installation): HeldVersion | undefined {
  let newest: HeldVersion | undefined;
  for (const row of installation.versions.values()) {
    const running = [...row.holds].some(hold => hold.pendingGeneration === undefined);
    if (running && newerThan(row, newest)) newest = row;
  }
  return newest;
}

function showDeclaration(home: PluginPlatformHome, owner: string, installId: string, registration: AgentDefinitionRegistration | null): void {
  const registry = homeAgentDefinitions(home.directory);
  const concurrent: PromptDefinition[] = [];
  for (const content of heldInstallation(home, installId)?.versions.values() ?? []) {
    if (content.registration && content.registration !== registration && [...content.holds].some(hold => hold.pendingGeneration === undefined)) {
      concurrent.push(...content.registration.prompts);
    }
  }
  if (registration) registry.register(registration, installId, concurrent);
  else registry.unregister(owner, installId, concurrent);
}

function rememberDeclaration(home: PluginPlatformHome, owner: string, installId: string, registration: AgentDefinitionRegistration | null): void {
  const declarations = agentDeclarationsFor(home.directory);
  if (registration) declarations.remember(installId, registration);
  else if (declarations.has(installId, owner)) declarations.forgetOwner(installId, owner);
}

function rememberHeld(home: PluginPlatformHome, installId: string, installation: Installation, row: HeldVersion): void {
  if (installation.remembered === row) return;
  rememberDeclaration(home, installation.owner, installId, row.registration);
  installation.remembered = row;
}

/** Validate the incoming registration before remembering it. A rejected start returns the register to its previous view. */
function activateHeld(home: PluginPlatformHome, installId: string, installation: Installation, row: HeldVersion): void {
  if (!row.registration && !installation.remembered && !agentDeclarationsFor(home.directory).has(installId, installation.owner)) {
    installation.remembered = row;
    return;
  }
  const previous = homeAgentDefinitions(home.directory).installation(installation.owner, installId);
  showDeclaration(home, installation.owner, installId, row.registration);
  try { rememberHeld(home, installId, installation, row); }
  catch (error) { showDeclaration(home, installation.owner, installId, previous ?? null); throw error; }
}

/**
 * Registers what a definition carries for Agents for as long as the installation runs: the roles and Agent prompts of its Manifest's
 * `agent` block, its `prompts` with the bodies the package ships, so the person sees and edits them like every other and a call uses the edit,
 * and the methods
 * its Manifest declares with their bodies (`PluginDefinition.methods`), so other Agents use them as they use a built-in Plugin's
 * (decision #18, W4-02). Only on a platform that reaches a Home. A sandboxed package registers the same way
 * (PG-017 P1, V-20). Packaged text-only roles and methods are data for another Agent, never execution authority.
 * Returns what withdraws them, once.
 *
 * The register shows an installation's newest running content, whole: a replacement that starts while another project still runs the
 * content it replaced takes over the registration. Content that declares none of these replaces it with
 * nothing: what the Home remembered for the installation is forgotten. The last instance out leaves the newest declaration as not
 * running: the Home remembers it whole, the person still sees and edits it, it offers other Agents no method; uninstalling forgets it
 * (`forgetPluginAgentDefinitions`, PG-051 Q1 b).
 *
 * This is the one way a plugin's Agent definitions reach the register (PG-051): built-in or installed, a plugin's come with its
 * definition. A definition for an owner the Host registers itself (the assistant, Plugin Builder) is refused, as is one
 * that names an owner other than itself.
 */
export function registerPluginAgentDefinitions(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, installId: string,
  projectRecord?: PluginInstanceRecord | null): (() => void) | undefined {
  if (!home) return undefined;
  // A disabled project package stays invisible until its own installation generation finishes enabling.
  const pendingGeneration = pendingEnable.getStore();
  const hold: Hold = pendingGeneration && projectRecord?.installation_generation === pendingGeneration ? { pendingGeneration } : {};
  const { plugin_uuid: owner } = definition.manifest;
  const registration = pluginAgentRegistration(definition);
  hostOwners ??= new Set(builtinRegistrations().map(row => row.owner_id));
  if (hostOwners.has(owner)) {
    if (!registration) return undefined;
    throw pluginErrors.declaration_invalid(`Agent definitions for ${owner} are registered by the platform`, { key: "common.error.invalid" });
  }

  const byInstall = homeTable(home.directory, holders);
  const installation = byInstall.get(installId) ?? { owner, nextOrder: 0, versions: new Map<string, HeldVersion>() };
  const previous = newestHeld(installation);
  const revision = contentOf(definition);
  const row = installation.versions.get(revision) ?? { order: ++installation.nextOrder, holds: new Set<Hold>(), registration };
  if (hold.pendingGeneration === undefined && newerThan(row, previous)) activateHeld(home, installId, installation, row);
  const firstActive = hold.pendingGeneration === undefined && ![...row.holds].some(h => h.pendingGeneration === undefined);
  row.holds.add(hold);
  installation.versions.set(revision, row);
  byInstall.set(installId, installation);
  if (firstActive && previous && previous !== row && !newerThan(row, previous)) showDeclaration(home, owner, installId, previous.registration);

  return () => {
    const before = newestHeld(installation);
    if (!row.holds.delete(hold)) return;
    if (!row.holds.size) installation.versions.delete(revision);
    if (!installation.versions.size && byInstall.get(installId) === installation) {
      byInstall.delete(installId);
      if (!byInstall.size) dropHomeTable(home.directory, holders, byInstall);
    }
    const remaining = newestHeld(installation);
    if (remaining === before) {
      // An older content's last running instance has left. Its default can no longer stand in for the survivor.
      if (remaining && row !== remaining && hold.pendingGeneration === undefined && ![...row.holds].some(h => h.pendingGeneration === undefined)) {
        showDeclaration(home, owner, installId, remaining.registration);
      }
      return;
    }
    // The departing instance has stopped even when the durable write fails. Uninstall retries the surviving declaration.
    if (remaining) showDeclaration(home, owner, installId, remaining.registration);
    else if (row.registration) showDeclaration(home, owner, installId, notRunning(row.registration));
    rememberHeld(home, installId, installation, remaining ?? row);
  };
}

/** The Home's register with what ships in the Host already in it: the one plugins register into. */
export const homeAgentDefinitions = (homeDirectory: string) => agentDefinitionsFor(homeDirectory, builtinRegistrations);

/** The Manifest's prompts with the bodies the package ships: the one way a plugin's prompts are declared, whoever made the plugin. */
export function pluginPrompts(definition: Pick<PluginDefinition, "manifest" | "prompt_bodies">): PromptDefinition[] {
  return (definition.manifest.prompts ?? []).map(prompt => {
    const body = definition.prompt_bodies?.[prompt.prompt_id];
    if (body === undefined) throw pluginErrors.declaration_invalid(`Plugin ${definition.manifest.plugin_uuid} lacks the declared prompt file for ${prompt.prompt_id}`, { key: "common.error.invalid" });
    return { ...prompt, body };
  });
}

/** The one complete projection used by the executor and installed lifecycle callbacks. */
export function pluginAgentRegistration(definition: PluginDefinition, source: AgentDefinitionSource = pluginDefinitionSource(definition)): AgentDefinitionRegistration | null {
  const { plugin_uuid: owner, agent } = definition.manifest;
  const bodies = definition.methods ?? [], prompts = pluginPrompts(definition);
  for (const { default_rule: rule } of definition.manifest.judgment_uses ?? []) {
    if (rule) prompts.push(judgmentRulePrompt(rule.function_key, rule.instructions));
  }
  if (!agent && !prompts.length && !bodies.length) return null;
  const { methods, notes } = declaredMethods(definition.manifest.methods ?? [], bodies);
  const registration: AgentDefinitionRegistration = { ...agentRegistration(owner, source, agent, prompts),
    ...(methods.length ? { methods } : {}), ...(notes.length ? { notes } : {}) };
  assertInstructionRoles(registration);
  const reader = installedLocalePacks(definition) ?? pluginPackageText(definitionOrigin(definition).manifest);
  return reader ? bindAgentDisplayWords(registration, reader) : registration;
}

/** Provenance comes from the verified definition, never from body text or a consumer's request. */
function pluginDefinitionSource(definition: PluginDefinition): AgentDefinitionSource {
  const { plugin_uuid: plugin_id, name } = definition.manifest;
  return { kind: "plugin", plugin_id, title: name, state: "enabled" };
}

/** A lifecycle refresh confirms this version without acquiring a hold. Other projects keep their running versions, even during rollback. */
export function updatePluginAgentDefinitions(home: PluginPlatformHome, definition: PluginDefinition, installId: string, state: "enabled" | "disabled", generation?: string): void {
  const { plugin_uuid: owner } = definition.manifest;
  const installation = heldInstallation(home, installId);
  if (installation) {
    const row = installation.versions.get(contentOf(definition));
    if (row && state === "enabled" && generation) {
      const pending = [...row.holds].filter(hold => hold.pendingGeneration === generation);
      if (pending.length && newerThan(row, newestHeld(installation))) activateHeld(home, installId, installation, row);
      for (const hold of pending) delete hold.pendingGeneration;
      const active = newestHeld(installation);
      if (pending.length && active && active !== row) showDeclaration(home, owner, installId, active.registration);
    }
    // A retried disable may name the version whose last hold already left before its fallback could be saved.
    const remaining = newestHeld(installation);
    if (remaining) {
      rememberHeld(home, installId, installation, remaining);
      return;
    }
    if (state !== "disabled") return;
  }
  const registration = pluginAgentRegistration(definition);
  showDeclaration(home, owner, installId, registration && state === "disabled" ? notRunning(registration) : registration);
  rememberDeclaration(home, owner, installId, registration);
  if (installation) delete installation.remembered;
}

/**
 * A plugin without a code entrypoint runs no instance whose start and stop hold its Agent definitions (specs/skill-packs/
 * contract-design.md §3): while it is enabled on a Host, the Host holds them in the instance's place (`set`), and lets go when it is switched
 * off, taken off (`release`, before `forgetPluginAgentDefinitions`) or the Host closes (`releaseAll`). As with running instances, the
 * last hold let go leaves its Skills not running, so they are offered only while some Host has the plugin enabled and its package verified.
 */
export function declaredOnlyHolds(home: PluginPlatformHome | null | undefined) {
  const held = new Map<string, { revision: string; installId: string; release: () => void }>();
  const release = (pluginId: string) => { const hold = held.get(pluginId); held.delete(pluginId); hold?.release(); };
  return {
    set(definition: PluginDefinition, installId: string, state: "enabled" | "disabled"): void {
      const { plugin_uuid: pluginId } = definition.manifest, holds = state === "enabled" && declaresOnly(definition.manifest);
      const revision = contentOf(definition);
      const current = held.get(pluginId);
      if (holds && current?.revision === revision && current.installId === installId) return;
      // A new version is held before the earlier one is let go, so the Skills are not left not running in between.
      const acquired = holds ? registerPluginAgentDefinitions(home, definition, installId) : undefined;
      if (acquired) held.set(pluginId, { revision, installId, release: acquired });
      else held.delete(pluginId);
      current?.release();
    },
    release,
    releaseAll(): void { for (const pluginId of [...held.keys()]) release(pluginId); },
  };
}

/** An uninstallation's declarations leave the register and the Home (PG-051 Q1 b), unless it still runs somewhere. */
export function forgetPluginAgentDefinitions(home: PluginPlatformHome | null | undefined, installId: string): void {
  if (!home) return;
  const installation = heldInstallation(home, installId);
  if (installation) {
    const remaining = newestHeld(installation);
    if (remaining) { rememberHeld(home, installId, installation, remaining); return; }
  }
  const registry = homeAgentDefinitions(home.directory);
  for (const owner of agentDeclarationsFor(home.directory).forget(installId)) {
    registry.unregister(owner, installId);
  }
  if (installation) delete installation.remembered;
}
