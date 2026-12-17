import { LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import type { ProjectRecord } from '@molis-ai/molis-work-contracts/modules/projects';
import { isPrefixedUuid } from '@molis-ai/molis-work-contracts/platform/uuid';
import type { ProjectsModule } from '@molis-ai/molis-work-module-projects';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';
import type { ManagedProjectFiles } from './managed-project-files.js';
import type { CreateMolisWorkProjectInput } from './project-catalog-contract.js';
import { PERSONAL_SPACE_PROJECT_ID, PERSONAL_SPACE_TITLE } from './personal-space.js';
import { catalogErrors } from './project-catalog-contract.js';

/** Provisions managed partitions; account ownership and remote paths never come from a sync payload. */
export class PersonalProjectProvisioner {
  constructor(private readonly home: string, private readonly files: ManagedProjectFiles, private readonly projects: ProjectsModule) {}

  async ensurePersonalSpace(actorId = LOCAL_PERSON_ACTOR_ID, beforeEffect: () => void = () => {}): Promise<ProjectRecord> {
    beforeEffect();
    const existing = this.projects.query.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID);
    if (existing) return existing;
    try {
      const record = await this.files.provisionCreatedProject({ displayName: PERSONAL_SPACE_TITLE, actorId, projectId: PERSONAL_SPACE_PROJECT_ID, reserved: true }, record => {
        beforeEffect();
        this.projects.lifecycle.register(record, 'project.created', actorId);
        return record;
      });
      beforeEffect();
      return record;
    } catch (error) {
      beforeEffect();
      const made = this.projects.query.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID);
      if (made) return made;
      throw error;
    }
  }

  /** Prepare missing original files while the existing tombstone continues hiding the project. No lifecycle state change. */
  async prepareSyncedProjectRestore(input: CreateMolisWorkProjectInput, beforeEffect: () => void, teamSpaceId?:string): Promise<ProjectRecord> {
    beforeEffect();
    if (!this.acceptsReplica(teamSpaceId) || !input.project_id || !this.projects.recycle.isRecycled(input.project_id)
      || this.projects.query.listProjectDeletions().some(row => row.project_id === input.project_id)) throw new Error('Project ineligible for staged sync restore');
    try { this.projects.recycle.inspect(input.project_id); throw new Error('Project originals already exist'); }
    catch(error) { if(!error || typeof error!=='object' || !('code' in error) || error.code!=='catalog.recycle_missing')throw error; }
    const record=await this.files.createProject(input,true,beforeEffect);beforeEffect();return record;
  }

  async ensureSyncedProject(input: CreateMolisWorkProjectInput, beforeEffect: () => void, teamSpaceId?:string): Promise<ProjectRecord> {
    beforeEffect();
    if (!this.acceptsReplica(teamSpaceId)) throw new Error('SPACE_OWNERSHIP_MISMATCH');
    if (this.projects.recycle.isRecycled(input.project_id ?? '') || this.projects.query.listProjectDeletions().some(row => row.project_id === input.project_id)) throw new Error('Sync cannot automatically restore a deleted project');
    // Sync never makes or takes the personal space (S-personal-partition-reserved): Home initialization already made it.
    if (typeof input.project_id === 'string' && input.project_id.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space('Sync cannot provision the reserved personal space', { key: 'common.error.invalid' });
    return this.files.createProject(input, true, beforeEffect);
  }

  private acceptsReplica(teamSpaceId:string|undefined):boolean {
    const space=ensureStorageSpace(this.home);
    return teamSpaceId===undefined ? space.kind==='personal' : space.kind==='team'&&space.spaceId===teamSpaceId;
  }

  /**
   * Atomically provision a copied personal project in hidden (recycled) state and synchronize its exact
   * plugin membership in one catalog transaction so partial copies are never visible (S-122) and retries
   * reconcile missing or excess plugins idempotently.
   */
  async stageHiddenProject(
    input: CreateMolisWorkProjectInput & { plugins: readonly string[] },
    beforeEffect: () => void,
  ): Promise<ProjectRecord> {
    beforeEffect();
    if (ensureStorageSpace(this.home).kind !== 'personal') {
      throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
    }
    const projectId = input.project_id?.trim();
    if (!projectId || !(isPrefixedUuid(projectId, 'project-') || isPrefixedUuid(projectId, 'project-onboarding-'))) {
      throw catalogErrors.project_storage_invalid('Invalid staged project identifier', { key: 'common.error.invalid' });
    }
    if (this.projects.query.listProjectDeletions().some(row => row.project_id === projectId)) {
      throw new Error('Deleted project cannot be staged again');
    }
    return this.files.provisionCreatedProject(
      { displayName: input.display_name, actorId: input.actor_id, projectId },
      record => this.projects.lifecycle.transaction(() => {
        beforeEffect();
        const visible = this.projects.query.listPartitions().find(item => item.project_id === record.project_id);
        if (visible) return visible;
        if (!this.projects.recycle.isRecycled(record.project_id)) {
          this.projects.lifecycle.register(record, 'project.copy_staged', input.actor_id);
          this.projects.recycle.stageHidden(record.project_id);
        }
        this.projects.lifecycle.syncStagedPlugins(record.project_id, input.plugins, input.actor_id);
        return record;
      }),
      beforeEffect,
    );
  }
}
