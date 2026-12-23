import type {
  ArtifactsApplicationApi,
  ArtifactsCommandApi,
  ArtifactsQueryApi,
  ProcessItemRecord,
  ProcessItemsApplicationApi,
  RecordProcessItemInput,
} from "@molis-ai/molis-work-contracts/modules/artifacts";

import {
  ArtifactsRepository,
  PROCESS_ITEM_TABLES,
  type ArtifactsSqliteDatabase,
} from "./repository.js";
import {
  ArtifactsService,
  type ArtifactsServiceOptions,
} from "./service.js";

export {
  artifactReplicationJournalSql,
  createArtifactReplication,
  createProcessItemReplication,
  installArtifactReplicationJournal,
  installProcessItemReplicationJournal,
  mergeFixedVersionExtras,
  processItemReplicationJournalSql,
  splitFixedVersionBundle,
  validateArtifactReplication,
  validateProcessItemReplication,
  type ArtifactReplicationContext,
  type FixedVersionExtras,
  type PortableArtifact,
  type PortableProcessItem,
} from "./replication.js";

export interface ArtifactsModuleOptions extends ArtifactsServiceOptions {
  db: ArtifactsSqliteDatabase;
  /**
   * The person this Home belongs to. Every personal 成果 in it belongs to them, whoever produced it (the producer stays in
   * `created_by`); without it a version belongs to the actor that registered it.
   */
  homeOwner?: string;
}

export class ArtifactsModule implements ArtifactsApplicationApi {
  readonly service: ArtifactsService;
  readonly query: ArtifactsQueryApi;
  readonly commands: ArtifactsCommandApi;

  constructor(options: ArtifactsModuleOptions) {
    const repository = new ArtifactsRepository(options.db, undefined, options.homeOwner);
    this.service = new ArtifactsService(repository, options);
    this.query = this.service;
    this.commands = this.service;
  }
}

/**
 * Process items: the exchange data plugins pass to each other (a file snapshot, a change set, a run's receipt). Same
 * immutable versions as the 成果库 but its own tables and events, so none of it shows up where people look for 成果.
 * Each item belongs to the plugin that produced it (specs/artifact-positioning A2).
 */
export class ProcessItemsModule implements ProcessItemsApplicationApi {
  readonly service: ArtifactsService<ProcessItemRecord, RecordProcessItemInput>;
  readonly query: ProcessItemsApplicationApi["query"];
  readonly commands: ProcessItemsApplicationApi["commands"];

  constructor(options: Omit<ArtifactsModuleOptions, "kind" | "homeOwner">) {
    const repository = new ArtifactsRepository<ProcessItemRecord>(options.db, PROCESS_ITEM_TABLES);
    this.service = new ArtifactsService<ProcessItemRecord, RecordProcessItemInput>(repository, { ...options, kind: "process_item" });
    this.query = this.service;
    this.commands = this.service;
  }
}

/** The 成果库 and the process items of one project library. */
export interface ProjectVersionStores {
  readonly artifacts: ArtifactsModule;
  readonly processItems: ProcessItemsModule;
}

/**
 * The pair of stores on one project library. Whoever opens the library opens its pair with it: the project runtime opens the one
 * its writers share, and a caller that opens a library of its own for a read or a restore opens one beside it.
 */
export function projectVersionStores(options: ArtifactsModuleOptions): ProjectVersionStores {
  const { homeOwner: _homeOwner, ...rest } = options;
  return { artifacts: new ArtifactsModule(options), processItems: new ProcessItemsModule({ ...rest, versionMissed: () => false }) };
}

export { createPluginArtifactClient, createPluginArtifactOperations, type PluginArtifactOperationsInput } from "./plugin-client.js";
export {
  assertOwnerVersionListable,
  contentAssetOf,
  isOwnerKeptVersion,
  libraryVersionUuid,
  ownerLineId,
  ownerVersionRegistration,
  type OwnerVersionIndexInput,
} from "./registration.js";
export {
  artifactContentDigest,
  artifactContentSize,
  canonicalArtifactJson,
  isLibraryBodyMediaType,
  isLibraryKeptVersion,
  keptOriginalOf,
  LIBRARY_BODY_MEDIA_TYPE,
  libraryBodyAsset,
  libraryBodyOf,
  libraryBodyUuid,
  libraryBytesBodyOf,
  libraryOriginalAsset,
  libraryOriginalUuid,
  normalizeArtifactMetadata,
  normalizeArtifactPayload,
  withLibraryLine,
  withLibraryLines,
  type KeptOriginal,
  type LibraryAsset,
} from "./library-bodies.js";
export { artifactsErrors, pluginArtifactErrors } from "./errors.js";
export {
  afterTransaction,
  ARTIFACT_TABLES,
  ARTIFACTS_SCHEMA_SQL,
  createArtifactsSchema,
  mapArtifactIdentity,
  mapArtifactVersion,
  mapFixedVersion,
  onVersionStoreWrite,
  PROCESS_ITEM_TABLES,
  type ArtifactsSqliteDatabase,
  type ArtifactsSqliteStatement,
  type ArtifactVisibility,
  type VersionStoreTables,
} from "./repository.js";
export {
  ArtifactsService,
  type ArtifactEventInput,
  type ArtifactsServiceOptions,
  type VersionStoreKind,
} from "./service.js";
export { createArtifactSyncContent, type LibraryBodyStore } from "./sync-content.js";
export {
  artifactLinkKindKey,
  ARTIFACTS_PLUGIN_ID,
  ARTIFACTS_PROVIDER_ID,
  ARTIFACTS_PROVIDER_TITLE,
  ARTIFACT_PRODUCER,
  DOCUMENT_ARTIFACT_TYPE,
  linkKindOf,
  type ArtifactLinkKind,
  type ArtifactLinkKinds,
} from "./artifact-provider.js";
export {
  ARTIFACT_ACTION_PERMISSIONS,
  ARTIFACT_ACTIONS,
  artifactsActions,
  ARTIFACTS_HOST_PRODUCER,
  createArtifactActionHandlers,
  openArtifactProjectReference,
  type ArtifactActionPorts,
  type ArtifactDocumentSourceOffer,
  type ArtifactExternalImport,
  type ArtifactFileImport,
  type ArtifactImportResult,
  type ArtifactLinkSubjectView,
  type ArtifactPluginInput,
  type ArtifactProjectReferencePorts,
  type ArtifactReadView,
  type ArtifactReferences,
  type KeptContent,
} from "./artifact-actions.js";
export {
  artifactAnalysisContext,
  artifactVersionPath,
  exportArtifactVersion,
  importedFileOf,
  matchArtifactBrowserRoute,
  readArtifactBrowser,
  readSubjectArtifactEmbeds,
  requireArtifactAnalysisRecord,
  type ArtifactBrowserRoute,
  type ArtifactBrowserView,
  type SubjectArtifactEmbed,
} from "./artifact-browser.js";
export {
  documentErrors,
  importArtifactDocument,
  type ArtifactDocumentImportPorts,
  type ArtifactOriginalFile,
  type ImportedArtifactDocument,
  type LibraryAssetWriter,
  type OfferedOriginal,
} from "./artifact-document-import.js";
