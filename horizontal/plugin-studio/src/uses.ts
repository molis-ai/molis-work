import type { PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StudioPlan, StudioPlanUse } from "./plan.js";
import type { StudioNamedPart } from "./removed.js";

// What a draft uses of the platform and of other plugins, as one list the person can go through (batch 114-2). Nobody writes it down for them:
// before a build it is what the plan names, checked against the catalog when the plan was saved; after one, what the package declares; and once
// the plugin is installed, what it holds now.

/** An action a plugin of the personal space could call, in the person's language. The team reads it here and cannot call it. */
export interface StudioCapability {
  readonly capability_id: string;
  readonly provider_id: string;
  readonly provider: string;
  readonly title: string;
  readonly description: string;
  readonly effect: string;
  /** Whether it can be called now, in the space the plugin would run in. */
  readonly available: boolean;
  /** Where in the settings the person gets it back, while it cannot be called. */
  readonly settings?: string;
  readonly input_schema: unknown;
  /** Offered by a plugin this computer has and the personal space has not. */
  readonly elsewhere?: true;
  /** A sandbox cannot do it: it reaches an account, the network, this computer or more than one space, or is not the person's to call. Only they can try what takes it. */
  readonly untried?: true;
}

/** Somewhere in the workbench that has a use for an installed plugin; for the assistant, workflows and other plugins, what they can have it do, by the names the person sees. */
export interface StudioOffer {
  readonly at: "assistant" | "file" | "words" | "workflow" | "reminder" | "search" | "plugin";
  readonly names: readonly string[];
}

/** What a build is, read from its package: its pages and what it does, by the names the person sees, and where it could be used. */
export interface StudioMade { readonly pages: readonly string[]; readonly does: readonly string[]; readonly offers: readonly StudioOffer[];
  /** Why it asks for each permission. Why it calls another plugin is written for developers: there the action's own name says it. */
  readonly reasons: Readonly<Record<string, string>>;
  /** What each of its own actions goes by, by the action's id. */
  readonly titles: Readonly<Record<string, string>> }

/** What the Studio asks of the Host about the rest of Molis Work: it reads, and nothing here calls anything. */
export interface StudioCatalogPort {
  actions(call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<readonly StudioCapability[]>;
  /** These, where a plugin this computer has offers them without being in the personal space; with `null` all that a plugin could call there. */
  elsewhere(capabilityIds: readonly string[] | null, call: { readonly locale: string | null }): readonly StudioCapability[];
  /** A service of the platform's a plugin can declare, and whether the person is asked for it when they install; none for a name the platform does not have. */
  permission(permission: string): { readonly asked: boolean } | undefined;
  /** Where the installed plugin can be used, by what its actions declare. */
  offers(pluginUuid: string, call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<readonly StudioOffer[]>;
  /** What the package with this Manifest is; `read` answers the text of one of its files. Nothing of it is run. */
  made(manifest: PluginManifest, read: (path: string) => string | null, call: { readonly locale: string | null }): StudioMade;
  /** All the installed copy declares that somebody may miss, by what it goes by to the person; none when it is not installed. */
  parts(pluginUuid: string, call: { readonly locale: string | null }): readonly StudioNamedPart[];
  /** The package it runs from, for a draft whose source is gone. */
  package(pluginUuid: string): { readonly name: string; readonly bundle: PluginPackageBundle } | undefined;
  /** What was uninstalled with its data kept, by the package that wrote it. */
  left(pluginUuid: string): { readonly content: string; readonly trial: boolean } | undefined;
  /** The installed copy of this plugin, whether it is on trial and which of its permissions the person has turned off; none when it is not installed. */
  installed(pluginUuid: string): { readonly manifest: PluginManifest; readonly trial: boolean; readonly content: string; readonly off: readonly string[]; /** It is in place and does not start. */ readonly stopped?: true } | undefined;
}

export interface StudioUse {
  readonly kind: "permission" | "action";
  readonly id: string;
  /** The names an action goes by, in the person's language; a permission's are the page's to say. */
  readonly title?: string;
  readonly provider?: string;
  readonly reason?: string;
  /** What the person goes without if it is not there. */
  readonly without?: string;
  /** Agreed to when the plugin is installed. */
  readonly asked: boolean;
  /** `planned`: named in the plan and not in the package; `written`: in both; `added`: only in the package; `on` and `off`: the installed plugin's. */
  readonly state: "planned" | "written" | "added" | "on" | "off";
  /** The platform or another plugin offers it now. */
  readonly available: boolean;
  /** The plugin does not start without it. */
  readonly needed?: true;
  /** Where in the settings it is got back, while it is not offered. */
  readonly settings?: string;
  /** Its plugin is not in the personal space, and is put there with this one. */
  readonly joins?: true;
}

export interface StudioUses {
  readonly from: "plan" | "package" | "installed";
  readonly uses: readonly StudioUse[];
  /** Once there is a build: what the latest one is. */
  readonly made?: Pick<StudioMade, "pages" | "does">;
  /** Once there is a build: where it can be used, or could be once it is installed. */
  readonly offers?: readonly StudioOffer[];
}

type Declared = { readonly kind: StudioUse["kind"]; readonly id: string; readonly reason?: string; readonly needed?: true };
const keyOf = ({ kind, id }: Pick<Declared, "kind" | "id">) => `${kind}\0${id}`;
const planned = (use: StudioPlanUse): Declared & { readonly without?: string } => ({
  kind: "permission" in use ? "permission" : "action", id: "permission" in use ? use.permission : use.capability_id,
  reason: use.reason, ...(use.without === undefined ? {} : { without: use.without }),
});

function declaredBy(manifest: PluginManifest): Declared[] {
  const local = manifest.local_access;
  return [
    ...manifest.permissions.map(({ permission, reason }) => ({ kind: "permission" as const, id: permission, reason })),
    ...(["files", "network"] as const).flatMap(one => local?.[one] ? [{ kind: "permission" as const, id: `local:${one}` }] : []),
    ...(manifest.requires ?? []).map(({ capability_id, optional }) => ({ kind: "action" as const, id: capability_id, ...(optional ? {} : { needed: true as const }) })),
  ];
}

/** `declaredBy` without the plugin's own permissions: what its own actions ask of a caller is nothing it uses of the workbench. */
export function studioUses(plan: StudioPlan | null, built: PluginManifest | null, installed: ReturnType<StudioCatalogPort["installed"]>,
  catalog: Pick<StudioCatalogPort, "permission"> & { readonly actions: readonly StudioCapability[]; readonly reasons?: StudioMade["reasons"] }): StudioUses {
  const wanted = new Map((plan?.uses ?? []).map(use => [keyOf(planned(use)), planned(use)]));
  const brings = new Set((built?.dependencies ?? []).flatMap(({ plugin_uuid, enable_with }) => enable_with ? [plugin_uuid] : []));
  const about = (one: Declared, state: StudioUse["state"]): StudioUse => {
    const said = wanted.get(keyOf(one)), action = one.kind === "action" ? catalog.actions.find(({ capability_id }) => capability_id === one.id) : undefined;
    const service = one.kind === "permission" ? catalog.permission(one.id) : undefined, reason = said?.reason ?? catalog.reasons?.[one.id] ?? one.reason;
    const joins = !installed && action?.elsewhere === true && brings.has(action.provider_id);
    return { kind: one.kind, id: one.id, ...(action ? { title: action.title, provider: action.provider } : {}), ...(reason === undefined ? {} : { reason }),
      ...(said?.without === undefined ? {} : { without: said.without }), asked: one.kind === "permission" && (one.id.startsWith("local:") || service?.asked === true), state,
      available: one.kind === "action" ? joins || action?.available === true : service !== undefined || one.id.startsWith("local:"), ...(action?.settings === undefined ? {} : { settings: action.settings }), ...(joins ? { joins } : {}), ...(one.needed ? { needed: one.needed } : {}) };
  };
  const ofOthers = (manifest: PluginManifest) => declaredBy(manifest).filter(({ kind, id }) => kind === "action" || id.startsWith("local:") || catalog.permission(id) !== undefined);
  if (installed) return { from: "installed", uses: ofOthers(installed.manifest).map(one => about(one, installed.off.includes(one.id) ? "off" : "on")) };
  if (!built) return { from: "plan", uses: [...wanted.values()].map(one => about(one, "planned")) };
  const written = ofOthers(built), has = new Set(written.map(keyOf));
  return { from: "package", uses: [...written.map(one => about(one, wanted.has(keyOf(one)) ? "written" : "added")), ...[...wanted.values()].filter(one => !has.has(keyOf(one))).map(one => about(one, "planned"))] };
}
