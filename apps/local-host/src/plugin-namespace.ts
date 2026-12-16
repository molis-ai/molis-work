/**
 * A plugin's names in the project's shared tables (the key of a ledger edge; the journal's event types and operations, which
 * `plugin-project-journal.ts` names the same way) are stored as `<plugin_uuid>:<name>`. The plugin passes and reads back the bare
 * `<name>`; it never sees the namespace and cannot pass it. The id is the installation's own, taken from its Manifest when the
 * service is built and never from an input, so one plugin cannot write, claim or read a name that belongs to another (S-68).
 *
 * The separator is a colon because no owner id (a plugin UUID, or a platform owner such as `system.shelf`) has one, so no owner's
 * namespace can be a prefix of another's; with a dot, an owner `a` would cover the names of an owner `a.b` (BL-506).
 */
export function pluginNamespace(owner: string): { named(name: string): string; bare(name: string): string; owns(name: string): boolean } {
  if (owner.includes(":")) throw new Error("Plugin namespace owner contains a colon");
  const prefix = `${owner}:`;
  return Object.freeze({
    named: (name: string) => prefix + name,
    bare: (name: string) => name.slice(prefix.length),
    owns: (name: string) => name.startsWith(prefix),
  });
}
