import type { ProjectReplicaRows } from './sync-transport.js';

/** A relation is data, never a caller-provided SQL predicate. Both tables belong to this installation. */
export interface SyncSectionTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly keys: readonly string[];
  readonly keepRoot?: boolean;
  readonly projectColumn?: string;
  readonly parent?: { readonly table: string; readonly column: string; readonly key: string; readonly projectColumn?: string };
}
export interface SyncSectionDeclaration {
  readonly id: string;
  readonly tables: readonly SyncSectionTable[];
  readonly journalTypes: readonly string[];
  readonly receiptOperations: readonly string[];
  readonly sequenceFields: readonly string[];
}
export interface SyncSectionDefinition extends SyncSectionDeclaration {
  validate(rows: ProjectReplicaRows, projectId: string): void;
  project?(rows: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  beforeClear?(local: ProjectReplicaRows, projectId: string): void;
  restore?(rows: ProjectReplicaRows, local: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  /** Read on the copy as it came, before `validate`: a row may lack a column (see `ProjectReplicaDefinition.contentRefs`). */
  contentRefs?(rows: ProjectReplicaRows, projectId: string): readonly string[];
}
export interface SyncSectionsDeclaration {
  readonly kind: string;
  readonly business: readonly SyncSectionDeclaration[];
  /** Narrow platform projections, admitted only with their corresponding service permissions. */
  readonly platform: readonly 'relation-edges'[];
  readonly journal: boolean;
  /** Owner bootstrap events remain in snapshots but do not create an upload by themselves. */
  readonly journalIgnoredTypes?: readonly string[];
}
export interface PortableSections {
  facts: Record<string, ProjectReplicaRows>;
  journal?: ProjectReplicaRows;
}
export interface SyncSectionsDefinition extends Omit<SyncSectionsDeclaration, 'business'> {
  readonly business: readonly SyncSectionDefinition[];
  /** Explicit local project fork, independent from automatic cloud consent. */
  readonly copy?: {
    kind:string;
    ids(value:PortableSections):readonly string[];
    references(value:PortableSections,projectId:string):readonly import('../services/placement.js').ProjectCopyReference[];
    fork(value:PortableSections,identity:import('../services/placement.js').ProjectCopyIdentity):PortableSections;
  };
  validate?(facts: Readonly<Record<string, ProjectReplicaRows>>): void;
}
