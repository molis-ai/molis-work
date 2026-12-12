import { ActionError, defineErrorCodes, PERSONAL_SPACE_PROJECT_ID, pinActionSubject, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isDirectHuman, type AssetPublishingGrants } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PushPublication, PushPublishInput, PushPublishResult, PushPublishTargetResult, PushReference, PushReferenceVersion, PushTarget } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { PlacementScope } from "./index.js";
import { publishingReferences, publishingTargets, type PublishingDatabase } from "./publishing-store.js";

export interface PublishedVersionFacts {
  readonly ref: AssetRef;
  readonly object: { readonly kind: string; readonly id: string };
  readonly withdrawn_at: string | null;
}

/** What publishing asks of the Host. Synchronous where a transaction runs, so nothing waits while a library is held. */
export interface PublishingPorts {
  readonly grants: AssetPublishingGrants;
  /** One transaction on a partition's main library. Throws `placement.project_missing` when this device has no such partition. */
  write<T>(partitionId: string, work: (db: PublishingDatabase) => T): T;
  /** The same, reading only. */
  read<T>(partitionId: string, work: (db: PublishingDatabase) => T): T;
  /** What names the personal space itself, the same on each of the person's devices. */
  spaceId(): string;
  scope(partitionId: string): Promise<PlacementScope>;
  /**
   * The plugin that publishes this kind in the personal space (`push.kinds`), by its Manifest. The Host reads the version it fixed from
   * that plugin's own library: what a plugin says about a version is never taken as the fact.
   */
  publisher(kind: string): { readonly plugin_uuid: string } | null;
  version(partitionId: string, owner: string, versionUuid: string): PublishedVersionFacts | null;
  /** Marks the owner's own record withdrawn, once; the same call again does nothing. */
  withdrawVersion(partitionId: string, owner: string, versionUuid: string, at: string): void;
  /** Whether the project can take something: it is here and not archived, and whether the owner plugin is on there. */
  target(partitionId: string): { readonly archived: boolean; pluginEnabled(pluginUuid: string): boolean } | null;
  enablePlugin(partitionId: string, pluginUuid: string): Promise<void>;
  /** Tells the pages of the partitions whose publishing changed. */
  changed(partitionIds: readonly string[]): void;
  /** Keeps a record of a publishing the Assistant did and tells the person. */
  published(caller: ActionExecutionContext, publication: PushPublication, partitionIds: readonly string[]): void;
  now(): Date;
}

export const publishingErrors = defineErrorCodes("placement", {
  publish_not_supported: "invalid", publish_from_personal_only: "invalid", publish_not_allowed: "forbidden", publish_target_archived: "conflict", publish_target_invalid: "invalid",
  publish_plugin_off: "conflict", publish_version_mismatch: "internal", publish_withdrawn: "conflict", reference_missing: "not_found",
});

/**
 * Publishing from the personal space into projects (batch 111-1, publish-and-reference §3). Its order is its recovery: the version is fixed,
 * the personal space records where it goes, and only then is each project given the read and the reference. Whatever stops in between is
 * carried out again from the record (`settle`), each step the same when repeated. A withdrawal is recorded first too, so a publishing still
 * being carried out can no longer give back what was withdrawn.
 */
export class PublishingService {
  constructor(private readonly ports: PublishingPorts) {}

  async publish(caller: ActionExecutionContext, input: PushPublishInput): Promise<PushPublishResult> {
    const { subject } = input, partitions = [...new Set(input.to_partition_ids)];
    if (!partitions.length || partitions.includes(PERSONAL_SPACE_PROJECT_ID)) throw publishingErrors.publish_target_invalid("请选择要发布到的项目");
    if (partitions.some(partition => !this.ports.grants.mayPublish(caller, partition))) throw publishingErrors.publish_not_allowed("只有本人，或本人允许的助理，可以把个人空间的内容发布到项目");
    const publisher = this.ports.publisher(subject.kind);
    if (!publisher) throw publishingErrors.publish_not_supported("这类内容还不能发布到项目");
    const ready: string[] = [], results = new Map<string, PushPublishTargetResult>();
    for (const partition of partitions) {
      const error = await this.unready(caller, partition, publisher.plugin_uuid, input.enable_plugin === true);
      if (error) results.set(partition, { partition_id: partition, reference_id: null, error_code: error }); else ready.push(partition);
    }
    if (!ready.length) throw new ActionError([...results.values()][0]!.error_code!, "选中的项目现在都不能接收这份内容");
    const personal = await this.ports.scope(PERSONAL_SPACE_PROJECT_ID);
    const pinned = await pinActionSubject(personal.client, { ...personal.caller, beforeEffect: caller.beforeEffect }, subject);
    const publication = this.publicationOf(publisher.plugin_uuid, subject, pinned.artifact.version_uuid);
    await caller.beforeEffect();
    // Asked again: the switch may have been turned off while the plugin was fixing the version (C-09).
    if (ready.some(partition => !this.ports.grants.mayPublish(caller, partition))) throw publishingErrors.publish_not_allowed("发布权限已收回，内容没有发布");
    const targets = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => ready.map(partition => publishingTargets(db).publish(partition, publication, caller.audit_actor_id ?? caller.actor_id)));
    for (const target of targets) {
      let error_code: string | null = null;
      try { await this.carryOut(target, caller); }
      catch (error) { error_code = error instanceof ActionError ? error.code : "placement.publish_unfinished"; }
      results.set(target.partition_id, { partition_id: target.partition_id, reference_id: target.reference_id, error_code });
    }
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...ready]);
    if (!isDirectHuman(caller)) this.ports.published(caller, publication, ready);
    return { publication, targets: partitions.map(partition => results.get(partition)!) };
  }

  /** Every version of this object that went somewhere, newest first: what 「发布新版」 starts from and what the original shows. */
  targets(object: { readonly kind: string; readonly id: string }): PushTarget[] {
    const publisher = this.ports.publisher(object.kind);
    return !publisher ? [] : this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => {
      const targets = publishingTargets(db), lineage = targets.lineageOf({ owner: publisher.plugin_uuid, ...object });
      return lineage === null ? [] : targets.ofLineage(lineage);
    });
  }

  /** Takes one version back from every project it went to. Copies already saved there are their own objects and stay. */
  async withdraw(caller: ActionExecutionContext, versionUuid: string): Promise<{ withdrawn: string[]; unfinished: string[] }> {
    if (!isDirectHuman(caller)) throw publishingErrors.publish_not_allowed("只有本人可以撤回发布");
    await caller.beforeEffect();
    const targets = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).withdraw(versionUuid, this.ports.now().toISOString()));
    if (!targets.length) throw publishingErrors.reference_missing("这一版没有发布到任何项目");
    // Every project loses the read before anything else is tidied, so one that fails does not leave another reading.
    const unfinished = new Set<string>(), finish = async (partition: string, step: Promise<void>) => {
      try { await step; } catch { unfinished.add(partition); }
    };
    for (const target of targets) await finish(target.partition_id, this.ports.grants.withdraw(target.partition_id, versionUuid, caller));
    for (const target of targets) await finish(target.partition_id, this.carryOut(target));
    const partitions = targets.map(target => target.partition_id);
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...partitions]);
    return { withdrawn: partitions.filter(partition => !unfinished.has(partition)), unfinished: [...unfinished] };
  }

  references(partitionId: string): PushReference[] { return this.ports.read(partitionId, db => publishingReferences(db, partitionId).list()); }

  reference(partitionId: string, referenceId: string): { reference: PushReference; versions: PushReferenceVersion[] } {
    return this.ports.read(partitionId, db => {
      const references = publishingReferences(db, partitionId), reference = references.get(referenceId);
      if (!reference) throw publishingErrors.reference_missing("这个项目里没有这条引用");
      return { reference, versions: references.versions(referenceId) };
    });
  }

  /** The same reference points at another version published here; everything in the project related to it stays related. */
  choose(partitionId: string, referenceId: string, versionUuid: string): PushReference {
    const reference = this.ports.write(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      if (!references.get(referenceId)) throw publishingErrors.reference_missing("这个项目里没有这条引用");
      if (!references.choose(referenceId, versionUuid, this.ports.now().toISOString())) throw publishingErrors.publish_withdrawn("这一版没有发布到这个项目，或已被撤回");
      return references.get(referenceId)!;
    });
    this.ports.changed([partitionId]);
    return reference;
  }

  /**
   * Carries out what the personal space records and this device has not done: a publishing or withdrawal cut short here, or one made on
   * another of the person's devices. Each on its own; one that cannot be done now stays for the next pass. Returns how many stay.
   */
  async settle(): Promise<number> {
    const waiting = this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).unsettled()), touched = new Set<string>();
    let left = 0;
    for (const target of waiting) {
      try { await this.carryOut(target); touched.add(target.partition_id); } catch { left += 1; }
    }
    if (touched.size) this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...touched]);
    return left;
  }

  private async carryOut(target: PushTarget, caller?: ActionExecutionContext): Promise<void> {
    const { partition_id, reference_id, publication: { version } } = target, now = () => this.ports.now().toISOString();
    const references = (work: (references: ReturnType<typeof publishingReferences>) => void) =>
      this.ports.write(partition_id, db => work(publishingReferences(db, partition_id)));
    if (target.state === "published") {
      this.ports.grants.allow(partition_id, version.asset_uuid, caller);
      references(project => project.register(target, now()));
    } else {
      await this.ports.grants.withdraw(partition_id, version.asset_uuid);
      this.ports.withdrawVersion(PERSONAL_SPACE_PROJECT_ID, version.owner, version.asset_uuid, now());
      references(project => project.withdraw(reference_id, version.asset_uuid, now()));
    }
    this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).settled(target));
  }

  /** Why this project cannot take it, as an error code; null once it can. */
  private async unready(caller: ActionExecutionContext, partitionId: string, pluginUuid: string, enable: boolean): Promise<string | null> {
    const target = this.ports.target(partitionId);
    if (!target) return "placement.project_missing";
    if (target.archived) return "placement.publish_target_archived";
    if (target.pluginEnabled(pluginUuid)) return null;
    // Turning a plugin on in a project stays the person's own decision, also when the Assistant publishes (§4).
    if (!enable || !isDirectHuman(caller)) return "placement.publish_plugin_off";
    await caller.beforeEffect();
    await this.ports.enablePlugin(partitionId, pluginUuid);
    return null;
  }

  private publicationOf(owner: string, subject: PushPublishInput["subject"], versionUuid: string): PushPublication {
    const facts = this.ports.version(PERSONAL_SPACE_PROJECT_ID, owner, versionUuid);
    if (!facts || facts.ref.owner !== owner || facts.object.kind !== subject.kind || facts.object.id !== subject.id || facts.withdrawn_at !== null) {
      throw publishingErrors.publish_version_mismatch("插件给出的固定版本与要发布的内容不符，没有发布");
    }
    const lineage_id = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => {
      const targets = publishingTargets(db);
      // Withdrawn, with the owner's record still to be marked: the same content would come back as this version.
      if (targets.isWithdrawn(versionUuid)) throw publishingErrors.publish_withdrawn("这一版刚撤回，还在处理，请稍后再发布");
      return targets.lineage(this.ports.spaceId(), { owner, ...facts.object });
    });
    return { lineage_id, kind: subject.kind, version: facts.ref, published_at: this.ports.now().toISOString() };
  }
}
