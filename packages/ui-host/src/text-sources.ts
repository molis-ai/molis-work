import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import type { TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A language reader whose owner came from the resource registry or the redeemed Manifest. */
export interface PluginTextReader {
  readonly owner: string;
  /** The owner with the first segment of its keys: `pluginTextOwner(manifest)`, or `platformTextOwner(name)` for a platform owner. */
  readonly textOwner: TextOwner;
  readonly default: string;
  pack(locale: string): UiLocalePack | null;
}

interface Registration { readonly reader: PluginTextReader; readonly t: boolean }

const platform = new Map<string, PluginTextReader>();
const activated = new WeakMap<object, Registration>();
// Prefix index for in-process `t` lookups; platform prefixes stay protected while non-platform plugins may share a prefix (A-22).
const prefixes = new Map<string, { readonly owner: string; readonly platform: boolean; count: number }>();

function reservePrefix(owner: TextOwner, isPlatform: boolean): () => void {
  const { prefix } = owner, prior = prefixes.get(prefix);
  if (prior && (prior.platform || isPlatform) && prior.owner !== owner.owner) {
    throw new ActionError("ui.text_owner_conflict", `Owners ${prior.owner} and ${owner.owner} both claim platform prefix ${prefix}`, { kind: "conflict", text_key: "common.error.conflict" });
  }
  const entry = prior && prior.owner === owner.owner ? prior : { owner: owner.owner, platform: isPlatform, count: 0 };
  entry.count += 1;
  prefixes.set(prefix, entry);
  return () => { if (--entry.count === 0 && prefixes.get(prefix) === entry) prefixes.delete(prefix); };
}

/** Platform resource owners are the only readers shared by all activations and Homes. */
export function registerPlatformText(reader: PluginTextReader): void {
  reservePrefix(reader.textOwner, true);
  platform.set(reader.owner, reader);
}

/** Keep one reader per live activation, selected by object identity rather than by a plugin or install id. */
export function registerPluginText(reader: PluginTextReader, options: { readonly activation: object; readonly t: boolean }): () => void {
  if (activated.has(options.activation)) throw new Error("Plugin activation already registered its locale files");
  const release = options.t ? reservePrefix(reader.textOwner, false) : undefined;
  const entry = { reader, t: options.t };
  activated.set(options.activation, entry);
  return () => {
    if (activated.get(options.activation) !== entry) return;
    activated.delete(options.activation);
    release?.();
  };
}

/** The exact reader of the supplied activation, for an already checked page, view or invocation. */
export function pluginTextReader(activation: object): PluginTextReader | null {
  return activated.get(activation)?.reader ?? null;
}

export function pluginTextForOwner(owner: string, activation?: object): PluginTextReader | null {
  const scoped = activation && pluginTextReader(activation);
  return scoped?.owner === owner ? scoped : platform.get(owner) ?? null;
}

export function pluginTextOwnerOfPrefix(prefix: string, activation?: object): string | null {
  const scoped = activation && activated.get(activation);
  if (scoped && scoped.t && scoped.reader.textOwner.prefix === prefix) return scoped.reader.owner;
  const owner = prefixes.get(prefix)?.owner;
  return owner && platform.has(owner) ? owner : null;
}
