import path from "node:path";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PLUGIN_EVIDENCE_READ_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION, PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_QUERY_PERMISSION, PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION,
  type PluginSourcePullClient, type PublicFeedPullLimits, type SourcePullResult,
} from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { createPluginSourcePullClient, requirePluginReadGrant, type PluginSourcePullPort } from "@molis-ai/molis-work-plugin-runtime";
import { createEvidenceContentStore, createLazyFileSecretStore, runWithMolisWorkHome, type EvidenceContentStore, type SecretStore, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";
import { createSourcePullRuntime, type SourcePullRuntime } from "./source-pull-runtime.js";
import type { PluginDatabaseConnection } from "./plugin-database-client.js";
import { builtinRepositoryReader, type ResearchGit } from "./builtin-drivers.js";
import { GIT, spawnVcsProcess, vcsEnvironment } from "./plugin-vcs-service.js";
import { forgetIntelligenceOperations, type IntelligenceCollectResult } from "./search-intelligence-client.js";
import { buildSourcePullIntent, sourcePullFingerprint } from "./source-pull-intent.js";
import { createSourceVocabulary } from "./source-vocabulary.js";
import { createConnectorSourcePort } from "./connectors/access.js";
import { pullWebQuery, webQueryFingerprint } from "./web-query-pull.js";
import { builtinPublicFeedDriver } from "./builtin-drivers.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { homeConnectorDirectory } from "./connectors/directory.js";
import type { IntegrationRegistry } from "./integration-registry.js";

type FetchPort = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Raises `SOURCE_PULL_EVIDENCE_KEY_MISSING` (the public code Feed reads); `tests/security-invariants-evidence-shared-key.test.ts` asserts the code Feed records. */
const sourcePullErrors = defineErrorCodes("host.source_pull", { evidence_key_missing: "unavailable" });

/** The Manifest permissions that make the Host build `services.sourcePull`. */
export const SOURCE_PULL_PERMISSIONS: readonly string[] = [PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_QUERY_PERMISSION, PLUGIN_EVIDENCE_READ_PERMISSION, PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION];

export interface SourcePullPortOptions {
  readonly partitionId?: string;
  /** The project's library: where the platform keeps the search records of a pull. */
  db: SqliteDatabase;
  /** The plugin's Manifest `limits.public_feed_pull`: the budget of a public-feed pull whose request leaves one out. */
  limits?: PublicFeedPullLimits;
  /** Test seams. Production never passes them: the transports are the ones `createSourcePullRuntime` makes. */
  fetch?: FetchPort;
  secretStore?: SecretStore;
  content?: EvidenceContentStore;
  /** The Home directory whose cache holds the research library clones; absent: the process's own Home. */
  home?: string;
  /** Test seam for `repository.read`: the `git` it runs. */
  git?: ResearchGit;
  /** Test seam for the account sources: the Home's integration registry, with providers of the test's own. Production uses the Home's. */
  integrations?: () => Promise<IntegrationRegistry>;
}

const EVIDENCE_KEY_UNAVAILABLE_CODE = "storage.evidence_content.key_unavailable";
const EVIDENCE_KEY_MISSING_MESSAGE = "保存正文的钥匙找不到了。已有的内容原样保留；找回原钥匙之前，同步先暂停，不会取新内容。";

function isEvidenceKeyUnavailable(error: unknown): boolean {
  if (error instanceof ActionError && error.code === EVIDENCE_KEY_UNAVAILABLE_CODE) return true;
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === EVIDENCE_KEY_UNAVAILABLE_CODE;
}

/**
 * `services.sourcePull`'s Host side (FI-4 step 4c, S-97 provisional): the transports, the search records and the evidence store of a plugin's pull.
 * Every body is announced to the plugin (`run.hold`) before it is written, so what the plugin keeps always includes every body that exists.
 */
export function createSourcePullPort(options: SourcePullPortOptions): PluginSourcePullPort {
  const home = options.home ?? resolveConfiguredHome();
  // The bodies and the key that seals them are the Home's this port serves, whichever Home the process itself resolves to.
  const secretStore = options.secretStore ?? createLazyFileSecretStore(home);
  const content = options.content ?? runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore }));
  return {
    vocabulary: createSourceVocabulary(builtinPublicFeedDriver(), options.integrations ?? (() => homeIntegrationRegistry(home))),
    connector: createConnectorSourcePort({ home, registry: options.integrations ?? (() => homeIntegrationRegistry(home)),
      titles: async () => new Map((await homeConnectorDirectory(home)).map(entry => [entry.connector_id, entry.title])) }),
    plan: request => ({ intent_fingerprint: request.kind === "web_query" ? webQueryFingerprint(request) : sourcePullFingerprint(request, options.limits) }),
    async pull(request, run) {
      // The Home's evidence key is lost while bodies sealed with it remain (BL-1065): stop before fetching what could not be kept.
      if (content.sealingStatus() === "missing") {
        throw sourcePullErrors.evidence_key_missing(EVIDENCE_KEY_MISSING_MESSAGE);
      }
      // A web query goes through the person's default web search source and the public link reader, not the search layer (113-5 ⑥).
      if (request.kind === "web_query") {
        try {
          return await pullWebQuery(home, request, run, { content, partitionId: options.partitionId });
        } catch (error) {
          run.current();
          if (isEvidenceKeyUnavailable(error)) throw sourcePullErrors.evidence_key_missing(EVIDENCE_KEY_MISSING_MESSAGE);
          throw error;
        }
      }
      const intent = buildSourcePullIntent(request, options.limits);
      // SEL turns a failed body write or caller check into a partial result; a body the plugin could not hold, or a call that went stale
      // (a revoked grant is not a cancellation: the signal stays live), fails the whole pull instead. A cancelled pull keeps its receipt.
      let refused: { readonly error: unknown } | undefined;
      let keyUnavailable = false;
      const stale = (error: unknown): never => {
        if (!run.signal.aborted) refused ??= { error };
        throw error;
      };
      const trackedContent: EvidenceContentStore = {
        ...content,
        write(markdown) {
          try {
            return content.write(markdown);
          } catch (error) {
            if (isEvidenceKeyUnavailable(error)) keyUnavailable = true;
            throw error;
          }
        },
        read(contentRef) {
          try {
            return content.read(contentRef);
          } catch (error) {
            if (isEvidenceKeyUnavailable(error)) keyUnavailable = true;
            throw error;
          }
        },
      };
      const runtime = createSourcePullRuntime({
        db: options.db, secretStore, content: trackedContent, sourceCursor: "cursor" in request ? request.cursor : undefined,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        assertCurrent: () => {
          try {
            run.current();
          } catch (error) {
            stale(error);
          }
        },
        beforeDispatch: async () => {
          try {
            await run.beforeEffect();
          } catch (error) {
            stale(error);
          }
        },
        beforeContentWrite: async contentRef => {
          try {
            await run.beforeEffect();
            await run.hold([contentRef]);
          } catch (error) {
            refused ??= { error };
            throw error;
          }
        },
      });
      try {
        const result = await runtime.intelligenceCollect.executeExact(intent, { signal: run.signal });
        if (refused) throw refused.error;
        if (keyUnavailable) {
          forgetIntelligenceOperations(options.db, [request.operation_id]);
          run.current();
          throw sourcePullErrors.evidence_key_missing(EVIDENCE_KEY_MISSING_MESSAGE);
        }
        run.current();
        return sourcePullResult(result, runtime);
      } catch (error) {
        const missingKey = keyUnavailable || isEvidenceKeyUnavailable(error);
        // A pull the plugin refused (its call went stale, its source changed, or the key vanished mid-pull) keeps no receipt.
        if (refused || missingKey) forgetIntelligenceOperations(options.db, [request.operation_id]);
        // A call that went away mid-pull is told so, not by whatever the search layer made of the write it refused.
        run.current();
        if (missingKey) {
          throw sourcePullErrors.evidence_key_missing(EVIDENCE_KEY_MISSING_MESSAGE);
        }
        throw refused?.error ?? error;
      } finally {
        await runtime.shutdown().catch(() => undefined);
      }
    },
    readEvidence(contentRef) {
      try { return content.read(contentRef); } catch { return null; }
    },
    forget: operationIds => forgetIntelligenceOperations(options.db, operationIds),
    async readRepository(request, run) {
      run.current();
      const git: ResearchGit = options.git ?? ((directory, args) => hostRepositoryGit(directory, args, run.signal));
      const result = await builtinRepositoryReader()(home, request, { signal: run.signal, git });
      run.current();
      return result;
    },
  };
}

/** One `git show` of a file in the snapshot may be this large: what the driver read with before the Host started its Git. */
const REPOSITORY_OUTPUT_LIMIT = 16 * 1024 * 1024;

/**
 * The Git program a repository driver runs, started by the Host the way version control starts it (C-06): no shell, found on the absolute entries
 * of `PATH`, the platform's environment (`vcsEnvironment`: the Host's own variables and the start-up code group gone, the person's
 * `GIT_CONFIG_GLOBAL`/`SYSTEM` kept, no prompts), and discovery stopped at the cache folder. A driver never starts a program itself.
 */
const hostRepositoryGit = async (directory: string, args: readonly string[], signal?: AbortSignal): Promise<string> => {
  const result = await spawnVcsProcess({ program: GIT, argv: ["-C", directory, ...args], cwd: directory, purpose: "probe",
    env: vcsEnvironment(process.env, { ceiling: path.dirname(directory), configuration: [] }),
    ...(signal ? { signal } : {}), output_limit: REPOSITORY_OUTPUT_LIMIT });
  if (result.exit_code !== 0) throw new Error(`git ${args[0] ?? ""} failed (${result.exit_code}): ${result.stderr.trim()}`);
  return result.stdout;
};

function sourcePullResult(result: IntelligenceCollectResult, runtime: SourcePullRuntime): SourcePullResult {
  return {
    operation_id: result.operationId,
    intent_fingerprint: result.intentFingerprint,
    outcome: result.outcome,
    requirement_met: result.requirementMet,
    materials: result.materials.map(material => ({
      id: material.id, candidate_id: material.candidateId, canonical_url: material.canonicalUrl, title: material.title, source_name: material.sourceName,
      ...(material.publishedAt === undefined ? {} : { published_at: material.publishedAt }),
      preview: material.preview, content_ref: material.contentRef, content_hash: material.contentHash, content_type: material.contentType,
      character_count: material.characterCount, captured_at: material.capturedAt, provenance: Object.fromEntries(Object.entries(material.provenance)),
      content_available: runtime.content.has(material.contentRef),
    })),
    receipts: structuredClone(result.receipts),
    budget: structuredClone(result.budget),
    warnings: [...result.warnings],
    http_receipt: runtime.publicFeedReceipt?.() ?? null,
  };
}

/**
 * `services.sourcePull`: only when the Manifest declares one of its permissions, in a project whose library the Host holds (the search records
 * are the project's). A sandboxed plugin is refused it at install (S-60). The grant is read again on every call (`context.requireGrant`).
 */
export function pluginSourcePullFor(definition: PluginDefinition, context: PluginStartContext, assertActive: () => void,
  library: PluginDatabaseConnection | undefined, seams: Pick<SourcePullPortOptions, "fetch" | "home" | "git" | "integrations"> = {}): PluginSourcePullClient | undefined {
  const { manifest } = definition;
  const db = library;
  if (!db || !isSqliteDatabase(db) || !manifest.permissions.some(item => SOURCE_PULL_PERMISSIONS.includes(item.permission))) return undefined;
  // The Manifest's own defaults, read the same way for every plugin: built in, made in the studio or installed.
  const limits = manifest.limits?.public_feed_pull;
  return createPluginSourcePullClient(manifest, createSourcePullPort({ db, partitionId: context.project_id ?? undefined, ...(limits ? { limits } : {}), ...seams }), {
    install_id: context.install_id, installation_generation: context.installation_generation, ...(context.project_id ? { project_id: context.project_id } : {}), assertActive, requireGrant: permission => context.requireGrant(permission),
    requireRead: permission => requirePluginReadGrant(context, permission),
  });
}

/** The project's library as the search records need it: the Host's connection, not the narrow view a plugin's statements go through. */
function isSqliteDatabase(db: PluginDatabaseConnection): db is SqliteDatabase {
  const candidate: Partial<Record<keyof SqliteDatabase, unknown>> = db as Partial<Record<keyof SqliteDatabase, unknown>>;
  return typeof candidate.transaction === "function" && typeof candidate.pragma === "function";
}
