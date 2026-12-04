import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentGrant, PluginConsentGranter, PluginConsentKind, PluginConsentRecord, PluginDeclarationNeedingConsent } from "@molis-ai/molis-work-contracts/platform/plugin-trust";

// The declarations of a Manifest that need consent (ac-trust T1, specs/archive/repository-anti-corruption/slices/ac-trust-install.md §2–§3).
// Pure rules: the install, the supervisor, the install preview and the tests read the same ones.

/** Who a consent is recorded as given by: the Host, for code its build owns; a person, for everything else. */
export const consentGranter = (owner: boolean): PluginConsentGranter => owner ? "host_build" : "user";

/** Whether one of a plugin's ledger rows is a standing agreement to this declaration from this publisher: the row is not revoked. */
export const consentStands = (rows: readonly PluginConsentRecord[], publisherSignature: string, kind: PluginConsentKind, subject: string): boolean =>
  rows.some(row => row.kind === kind && row.subject === subject && row.publisher_signature === publisherSignature && row.revoked_at === null);

/** A consent's subject, written the one way: a declaration that changes is another subject and asks again. */
export const consentSubject = {
  defaultGroup: (groupId: string): string => groupId,
  /** The target port reads the source plugin's output by default, for the source publisher that was current when the consent was given. */
  defaultWiring: (targetPort: string, source: { plugin_id: string; port: string }, sourcePublisherSignature: string): string =>
    `${targetPort}<-${source.plugin_id}:${source.port}@${sourcePublisherSignature}`,
};

/** A declaration of a Manifest that asks for consent. A default wiring's subject is complete once the source's publisher signature follows `prefix`. */
interface DeclaredConsent { readonly kind: PluginConsentGrant["kind"]; readonly prefix: string; readonly complete: boolean; readonly summary: string }

function declaredConsents(manifest: PluginManifest): DeclaredConsent[] {
  const declared: DeclaredConsent[] = [];
  for (const input of manifest.ports?.inputs ?? []) {
    const source = input.default_source;
    if (source) declared.push({ kind: "default_wiring", prefix: `${input.port}<-${source.plugin_id}:${source.port}@`, complete: false,
      summary: `端口「${input.port}」默认读取 ${source.plugin_id} 的「${source.port}」` });
  }
  for (const group of manifest.ports?.input_groups ?? []) {
    if (group.default === true) declared.push({ kind: "default_group", prefix: consentSubject.defaultGroup(group.group_id), complete: true, summary: `默认使用输入组「${group.title}」` });
  }
  return declared;
}

/**
 * What the Manifest declares that asks for consent, for a preview. `sourceSignature` says the publisher signature of a default
 * wiring's source plugin; a wiring whose source it cannot name is not listed, as it cannot be agreed to (nor bound).
 */
export function declarationsNeedingConsent(manifest: PluginManifest, sourceSignature: (pluginId: string) => string | undefined): (PluginDeclarationNeedingConsent & { kind: PluginConsentGrant["kind"] })[] {
  const listed: (PluginDeclarationNeedingConsent & { kind: PluginConsentGrant["kind"] })[] = [];
  for (const declaration of declaredConsents(manifest)) {
    if (declaration.complete) {
      listed.push({ kind: declaration.kind, subject: declaration.prefix, summary: declaration.summary });
      continue;
    }
    const source = manifest.ports?.inputs.find(input => declaration.prefix.startsWith(`${input.port}<-`) && input.default_source)?.default_source;
    const signature = source ? sourceSignature(source.plugin_id) : undefined;
    if (source && signature) listed.push({ kind: declaration.kind, subject: `${declaration.prefix}${signature}`, summary: declaration.summary });
  }
  return listed;
}

/** What the Host agrees to for code its build owns: every declaration of the Manifest it ships, so such a plugin works without being asked. */
export const ownerBuildConsents = (manifest: PluginManifest, sourceSignature: (pluginId: string) => string | undefined): PluginConsentGrant[] =>
  declarationsNeedingConsent(manifest, sourceSignature).map(({ kind, subject }) => ({ kind, subject }));

/** A consent must be to something the Manifest declares: a grant for another plugin's declaration, or a made-up one, is refused. */
export function assertConsentsDeclared(manifest: PluginManifest, grants: readonly PluginConsentGrant[]): void {
  const declared = declaredConsents(manifest);
  for (const grant of grants) {
    const known = declared.some(declaration => declaration.kind === grant.kind
      && (declaration.complete ? grant.subject === declaration.prefix : grant.subject.startsWith(declaration.prefix) && grant.subject.length > declaration.prefix.length));
    if (!known) throw pluginErrors.declaration_invalid(`同意的声明 ${grant.kind}（${grant.subject}）不在这个插件的 Manifest 里`);
  }
}
