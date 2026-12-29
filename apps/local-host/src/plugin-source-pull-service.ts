import { configuredSources } from "./configured-sources.js";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PLUGIN_EVIDENCE_READ_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION, PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_QUERY_PERMISSION, PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION,
  type PluginSourcePullClient,
} from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { createPluginSourcePullClient, requirePluginReadGrant, type PluginConnectorPort, type PluginSourcePullPort } from "@molis-ai/molis-work-plugin-runtime";
import { createEvidenceContentStore, createLazyFileSecretStore, runWithMolisWorkHome, type EvidenceContentStore, type SecretStore, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";
import type { PluginDatabaseConnection } from "./plugin-database-client.js";
import type { SnapshotGit } from "./configured-sources.js";
import { accountSources, type ConnectorSourcePortOptions } from "@molis-ai/molis-work-service-connectors";
import { pullWebQuery, webQueryFingerprint } from "./web-search-actions.js";
import { homeIntegrationRegistry, type IntegrationRegistry } from "./integration-registry.js";
import { receiveOwnerFile } from "./plugin-owner-files.js";
import { withDeclaringPlugins } from "./partition-plugin-hosts.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";

type FetchPort = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Raises `SOURCE_PULL_EVIDENCE_KEY_MISSING` (the public code Feed reads); `tests/security-invariants-evidence-shared-key.test.ts` asserts the code Feed records. */
const sourcePullErrors = defineErrorCodes("host.source_pull", { evidence_key_missing: "unavailable", evidence_unavailable: "unavailable" });

/** The Manifest permissions that make the Host build `services.sourcePull`. */
export const SOURCE_PULL_PERMISSIONS: readonly string[] = [PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_QUERY_PERMISSION, PLUGIN_EVIDENCE_READ_PERMISSION, PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION];

export interface SourcePullPortOptions {
  readonly partitionId?: string;
  /** Transport supplied by tests. */
  fetch?: FetchPort;
  secretStore?: SecretStore;
  content?: EvidenceContentStore;
  /** The Home served by this port. */
  home?: string;
  /** Test Git process for repository snapshots. */
  git?: SnapshotGit;
  /** Test seam for the account sources: the Home's integration registry, with providers of the test's own. Production uses the Home's. */
  integrations?: () => Promise<IntegrationRegistry>;
}

const EVIDENCE_KEY_UNAVAILABLE_CODE = "storage.evidence_content.key_unavailable";
const evidenceKeyMissing = () => sourcePullErrors.evidence_key_missing("Source pull paused because the evidence key is unavailable", { key: "workbench.source-pull.error.evidence-key-missing" });

function isEvidenceKeyUnavailable(error: unknown): boolean {
  if (error instanceof ActionError && error.code === EVIDENCE_KEY_UNAVAILABLE_CODE) return true;
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === EVIDENCE_KEY_UNAVAILABLE_CODE;
}

// Resolving a source without an account must not open the Home's secret store.
function sourceContent(home: string, secretStore = createLazyFileSecretStore(home)) {
  return runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore }));
}

function requireKey(content: EvidenceContentStore) {
  if (content.sealingStatus() === "missing") throw evidenceKeyMissing();
}

export function createConnectorSourcePort(options: ConnectorSourcePortOptions & Pick<SourcePullPortOptions, "content" | "git" | "fetch">): PluginConnectorPort {
  const content = options.content ?? sourceContent(options.home);
  function write(text: string) {
    try { content.write(text); }
    catch (error) {
      if (isEvidenceKeyUnavailable(error)) throw evidenceKeyMissing();
      throw error;
    }
  }
  const port: PluginConnectorPort = { ...accountSources(options), ...configuredSources({ ...options, requireKey: () => requireKey(content), write }) };
  const from = <T>(id: string, run: () => Promise<T>) => withDeclaringPlugins(options.home, options.partitionId ?? PERSONAL_SPACE_PROJECT_ID, one => one.integration_id === id, run);
  return { ...port,
    configure: (request, retain) => from(request.integration_id, () => port.configure(request, retain)),
    pullConfigured: (request, run) => from(request.integration_id, () => port.pullConfigured(request, run)),
    open: (serviceId, integrationId) => from(integrationId, () => port.open(serviceId, integrationId)),
    pull: (target, request, run) => from(request.integration_id, () => port.pull(target, request, run)),
    verifyDelivery: (target, request, run) => from(request.integration_id, () => port.verifyDelivery(target, request, run)),
    saveAttachment: (target, request, run, receive) => from(request.integration_id, () => port.saveAttachment(target, request, run, receive)),
    adapt: (target, integrationId, event) => from(integrationId, () => port.adapt(target, integrationId, event)) };
}

/**
 * `services.sourcePull`'s Host side (FI-4 step 4c, S-97 provisional): the transports and the evidence store of a plugin's pull.
 * Every body is announced to the plugin (`run.hold`) before it is written, so what the plugin keeps always includes every body that exists.
 */
export function createSourcePullPort(options: SourcePullPortOptions): PluginSourcePullPort {
  const home = options.home ?? resolveConfiguredHome();
  const content = options.content ?? sourceContent(home, options.secretStore);
  const registry = options.integrations ?? (() => homeIntegrationRegistry(home));
  return {
    vocabulary: { presentation: async (id, input) => (await registry()).presentSource(id, input, options.partitionId) },
    connector: createConnectorSourcePort({ home, partitionId: options.partitionId, content, git: options.git, fetch: options.fetch,
      registry: options.integrations ?? (() => homeIntegrationRegistry(home)) }),
    plan: request => ({ intent_fingerprint: webQueryFingerprint(request) }),
    async pull(request, run) {
      requireKey(content);
      try {
        return await pullWebQuery(home, request, run, { content, partitionId: options.partitionId });
      } catch (error) {
        run.current();
        if (isEvidenceKeyUnavailable(error)) throw evidenceKeyMissing();
        throw error;
      }
    },
    readEvidence(contentRef) {
      try { return content.read(contentRef); }
      catch (error) {
        if (error instanceof ActionError && error.code === "storage.evidence_content.content_missing") return null;
        if (isEvidenceKeyUnavailable(error)) {
          throw sourcePullErrors.evidence_unavailable("Evidence key unavailable", { key: "workbench.storage.error.evidence-key" });
        }
        // A refusal or cancellation must still stop the caller. Do not send filesystem details to the plugin.
        if (error instanceof ActionError && error.code !== "storage.evidence_content.content_damaged"
          && error.code !== "storage.secret_entry_invalid" && error.code !== "storage.secret_entry_decryption_failed") throw error;
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw sourcePullErrors.evidence_unavailable("Stored evidence unreadable", { key: "workbench.storage.error.saved-text-unavailable" });
      }
    },
  };
}

export function pluginSourcePullFor(definition: PluginDefinition, context: PluginStartContext, assertActive: () => void,
  library: PluginDatabaseConnection | undefined, ports: Pick<SourcePullPortOptions, "fetch" | "home" | "git" | "integrations"> & { partitionId: string; /** The folder of this instance's declared files (`pluginOwnerFilesFor`). */ filesBase?: string }): PluginSourcePullClient | undefined {
  const { manifest } = definition;
  const db = library;
  if (!db || !isSqliteDatabase(db) || !manifest.permissions.some(item => SOURCE_PULL_PERMISSIONS.includes(item.permission))) return undefined;
  return createPluginSourcePullClient(manifest, createSourcePullPort(ports), {
    install_id: context.install_id, installation_generation: context.installation_generation, project_id: ports.partitionId, assertActive, requireGrant: permission => context.requireGrant(permission),
    requireRead: permission => requirePluginReadGrant(context, permission),
    ...(manifest.owner_files && ports.filesBase ? { files: { write_permission: manifest.owner_files.write_permission,
      receive: (relative, body, commit) => receiveOwnerFile(ports.filesBase!, manifest.owner_files!, relative, body, commit) } } : {}),
  });
}

/** The project's library: the Host's connection, not the narrow view a plugin's statements go through. */
function isSqliteDatabase(db: PluginDatabaseConnection): db is SqliteDatabase {
  const candidate: Partial<Record<keyof SqliteDatabase, unknown>> = db as Partial<Record<keyof SqliteDatabase, unknown>>;
  return typeof candidate.transaction === "function" && typeof candidate.pragma === "function";
}
