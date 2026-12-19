import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant, PluginConsentKind, PluginConsentRecord, PluginDeclarationNeedingConsent } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";

// The declarations of a Manifest that need consent (ac-trust T1, specs/archive/repository-anti-corruption/slices/ac-trust-install.md §2–§3).
// Pure rules: the install, the supervisor, the install preview and the tests read the same ones.

/** Whether one of a plugin's ledger rows is a standing agreement to this declaration of the plugin: an active row records consent. */
export const consentStands = (rows: readonly PluginConsentRecord[], kind: PluginConsentKind, subject: string): boolean =>
  rows.some(row => row.kind === kind && row.subject === subject && row.revoked_at === null);

/** A consent's subject, written the one way: a declaration that changes is another subject and asks again. */
export const consentSubject = {
  defaultGroup: (groupId: string): string => groupId,
  /** The target port reads the source plugin's output by default, as identified by its UUID and port. */
  defaultWiring: (targetPort: string, source: { plugin_id: string; port: string }): string =>
    `${targetPort}<-${source.plugin_id}:${source.port}`,
};

/** A declaration of a Manifest that asks for consent. The subject identifies the complete declaration. */
interface DeclaredConsent { readonly kind: PluginConsentGrant["kind"]; readonly subject: string; readonly source?: string; readonly summary: string }

function declaredConsents(manifest: PluginManifest): DeclaredConsent[] {
  const declared: DeclaredConsent[] = [];
  for (const input of manifest.ports?.inputs ?? []) {
    const source = input.default_source;
    if (source) declared.push({ kind: "default_wiring", subject: consentSubject.defaultWiring(input.port, source), source: source.plugin_id,
      summary: `端口「${input.port}」默认读取 ${source.plugin_id} 的「${source.port}」` });
  }
  for (const group of manifest.ports?.input_groups ?? []) {
    if (group.default === true) declared.push({ kind: "default_group", subject: consentSubject.defaultGroup(group.group_id), summary: `默认使用输入组「${group.title}」` });
  }
  return declared;
}

/**
 * The exact effects the install preview offers.
 */
export function declarationsNeedingConsent(manifest: PluginManifest): PluginDeclarationNeedingConsent[] {
  return declaredConsents(manifest).map(({ kind, subject, summary }) => ({ kind, subject, summary }));
}

/**
 * What installing the application agrees to for a package it preinstalls (129-6 ②, recorded as `host_build`): every declaration of its
 * Manifest whose default source is the platform's own producer or another package the release preinstalls (`isListed`), so it works
 * without being asked. A default wiring to anything else waits for the person, as an installed package's does.
 */
export const preinstallConsents = (manifest: PluginManifest, isListed: (pluginId: string) => boolean): PluginConsentGrant[] =>
  declaredConsents(manifest).filter(row => !row.source || systemOutputSource(row.source) !== undefined || isListed(row.source))
    .map(({ kind, subject }) => ({ kind, subject }));

/** A consent must be to something the Manifest declares: a grant for another plugin's declaration, or a made-up one, is refused. */
export function assertConsentsDeclared(manifest: PluginManifest, grants: readonly PluginConsentGrant[]): void {
  const declared = declaredConsents(manifest);
  for (const grant of grants) {
    const known = declared.some(declaration => declaration.kind === grant.kind
      && grant.subject === declaration.subject);
    if (!known) throw pluginErrors.declaration_invalid(`Consent does not match a declared ${grant.kind} grant`, { key: "common.error.invalid" });
  }
}
