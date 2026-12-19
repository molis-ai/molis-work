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

export { createArtifactReplication, createProcessItemReplication, mergeFixedVersionExtras, splitFixedVersionBundle, validateArtifactReplication, validateProcessItemReplication, type ArtifactReplicationContext, type FixedVersionExtras, type PortableArtifact, type PortableProcessItem } from './replication.js';
export { installArtifactReplicationJournal, installProcessItemReplicationJournal, artifactReplicationJournalSql, processItemReplicationJournalSql } from './replication-journal.js';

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
 * its writers share (the Host's actions, the plugin platform, the installed plugins), and a caller that opens a library of its own
 * for a read or a restore opens one beside it. The `declared` check the caller passes decides which producers may write (S-81).
 */
export function projectVersionStores(options: ArtifactsModuleOptions): ProjectVersionStores {
  const { homeOwner: _homeOwner, ...rest } = options;
  // A process item is never kept by its owner, so one that is missing is simply missing.
  return { artifacts: new ArtifactsModule(options), processItems: new ProcessItemsModule({ ...rest, versionMissed: () => false }) };
}

export { createPluginArtifactClient } from "./plugin-client.js";
export { assertOwnerVersionListable, contentAssetOf, isOwnerKeptVersion, ownerLineId, ownerVersionRegistration, type OwnerVersionIndexInput } from "./owner-versions.js";
export { isLibraryBodyMediaType, isLibraryKeptVersion, keptOriginalOf, LIBRARY_BODY_MEDIA_TYPE, libraryBodyAsset, libraryBodyOf, libraryBodyUuid, libraryBytesBodyOf, libraryOriginalAsset, libraryOriginalUuid, withLibraryLine, withLibraryLines, type KeptOriginal, type LibraryAsset } from "./library-bodies.js";
export { createPluginArtifactOperations, type PluginArtifactOperationsInput } from "./plugin-operations.js";
export { libraryVersionUuid } from "./registration.js";
export { pluginArtifactErrors } from "./plugin-errors.js";

export {
  artifactContentDigest,
  artifactContentSize,
  canonicalArtifactJson,
  normalizeArtifactMetadata,
  normalizeArtifactPayload,
} from "./content.js";
export {
  ARTIFACT_TABLES,
  ARTIFACTS_SCHEMA_SQL,
  createArtifactsSchema,
  PROCESS_ITEM_TABLES,
  type ArtifactVisibility,
  type VersionStoreTables,
  mapArtifactIdentity,
  mapArtifactVersion,
  mapFixedVersion,
  type ArtifactsSqliteDatabase,
  type ArtifactsSqliteStatement,
} from "./repository.js";
export { afterTransaction, onVersionStoreWrite } from "./committed.js";
export {
  ArtifactsService,
  type ArtifactEventInput,
  type ArtifactsServiceOptions,
  type VersionStoreKind,
} from "./service.js";
export {createArtifactSyncContent,type LibraryBodyStore} from './sync-content.js';

export { ARTIFACTS_HOST_PRODUCER } from "./artifact-host-producer.js";
export { ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_PRODUCER } from "./artifact-provider.js";
export { artifactsActions, ARTIFACT_ACTIONS, ARTIFACT_ACTION_PERMISSIONS, createArtifactActionHandlers } from "./artifact-actions.js";
export type { ArtifactActionPorts, ArtifactReadView, KeptContent, ArtifactDocumentSourceOffer, ArtifactLinkSubjectView, ArtifactReferences, ArtifactFileImport, ArtifactExternalImport, ArtifactImportResult, ArtifactPluginInput } from "./artifact-actions.js";
export { artifactsErrors } from "./artifact-errors.js";
export { openArtifactProjectReference } from "./artifact-project-reference.js";
export type { ArtifactProjectReferencePorts } from "./artifact-project-reference.js";
export { readArtifactBrowser, matchArtifactBrowserRoute, exportArtifactVersion, artifactVersionPath, importedFileOf, requireArtifactAnalysisRecord, artifactAnalysisContext } from "./artifact-browser.js";
export type { ArtifactBrowserView, ArtifactBrowserRoute } from "./artifact-browser.js";
export { importArtifactDocument, documentErrors, DOCUMENT_ARTIFACT_TYPE } from "./artifact-document-import.js";
export type { ArtifactDocumentImportPorts, ArtifactOriginalFile, ImportedArtifactDocument, LibraryAssetWriter, OfferedOriginal } from "./artifact-document-import.js";
export { readSubjectArtifactEmbeds, type SubjectArtifactEmbed } from "./artifact-subject-context.js";
export { artifactLinkKindKey, linkKindOf, type ArtifactLinkKind, type ArtifactLinkKinds } from "./artifact-link-kinds.js";
