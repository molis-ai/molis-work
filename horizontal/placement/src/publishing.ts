import { ActionError, defineErrorCodes, fileContentOf, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pinActionSubject, type ActionExecutionContext, type ActionSubjectContext, type ArtifactContinueResult, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isDirectHuman, type AssetPublishingGrants } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PushPublication, PushPublishInput, PushPublishResult, PushDerivedFrom, PushPublishTargetResult, PushReference, PushReferenceVersion, PushTarget } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PUSH_REFERENCE_KIND, type PlacedObject, type PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import type { PlacementScope } from "./index.js";
import { publishingReferences, publishingTargets, type PublishingDatabase } from "./publishing-store.js";

/** The plugin that publishes a kind, and the three of its actions that do it (`push.kinds` in its Manifest). */
export interface PublishingPlugin {
  readonly plugin_uuid: string;
  readonly preview_action: string;
  readonly continue_action: string;
}

/** A version as a project opens it: the owner's own preview, or the content as it was kept where the owner does not answer (`generic`). */
export interface OpenedPublication {
  readonly reference: PushReference;
  readonly version: PushReferenceVersion;
  readonly file: FileContent;
  readonly generic: boolean;
}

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
  publisher(kind: string): PublishingPlugin | null;
  version(partitionId: string, owner: string, versionUuid: string): PublishedVersionFacts | null;
  /** Marks the owner's own record withdrawn, once; the same call again does nothing. */
  withdrawVersion(partitionId: string, owner: string, versionUuid: string, at: string): void;
  /** Whether the project can take something: it is here and not archived, and whether the owner plugin is on there. */
  target(partitionId: string): { readonly archived: boolean; pluginEnabled(pluginUuid: string): boolean } | null;
  enablePlugin(partitionId: string, pluginUuid: string): Promise<void>;
  /** A published version's bytes for a project whose owner plugin does not answer there; the read is checked for this caller. */
  content(caller: ActionExecutionContext, versionUuid: string): Promise<Uint8Array>;
  /** Keeps where a saved copy came from, once per copy. */
  derived(object: PlacedObject, from: PushDerivedFrom): void;
  /** Tells the pages of the partitions whose publishing changed. */
  changed(partitionIds: readonly string[]): void;
  /** Keeps a record of a publishing the Assistant did and tells the person. */
  published(caller: ActionExecutionContext, publication: PushPublication, partitionIds: readonly string[]): void;
  now(): Date;
}

export const publishingErrors = defineErrorCodes("placement", {
  publish_not_supported: "invalid", publish_from_personal_only: "invalid", publish_not_allowed: "forbidden", publish_target_archived: "conflict", publish_target_invalid: "invalid",
  publish_plugin_off: "conflict", publish_version_mismatch: "internal", publish_withdrawn: "conflict", reference_missing: "not_found", reference_unreadable: "forbidden",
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

  /** Opens the version the reference points at, or another one published here, read-only through its owner. */
  async open(caller: ActionExecutionContext, partitionId: string, referenceId: string, versionUuid?: string): Promise<OpenedPublication> {
    const { reference, version } = this.offered(partitionId, referenceId, versionUuid);
    const owner = await this.ownerAction(partitionId, reference, "preview_action");
    const artifact = versionRecord(reference, version);
    if (owner) return { reference, version, generic: false, file: await owner.client.invoke(this.during(owner.caller, caller), owner.action, { artifact }) as FileContent };
    const bytes = await this.ports.content(caller, version.version.asset_uuid), { title, media_type = "application/octet-stream" } = version.version.snapshot;
    return { reference, version, generic: true, file: fileContentOf({ subject: { kind: PUSH_REFERENCE_KIND, id: referenceId }, revision: version.version.asset_uuid, title, media_type,
      ...(/^text\/|[/+]json$/u.test(media_type) ? { text: new TextDecoder().decode(bytes) } : { bytes }) }) };
  }

  /** A reference read as an object of its project: the text of the version it points at now, or only its title once that was withdrawn. */
  async subject(caller: ActionExecutionContext, partitionId: string, referenceId: string): Promise<Pick<ActionSubjectContext, "subject" | "revision" | "title" | "content">> {
    const { reference } = this.reference(partitionId, referenceId), { version, state } = reference;
    const said = { subject: { kind: PUSH_REFERENCE_KIND, id: referenceId }, revision: `${version.asset_uuid}:${state}`, title: version.snapshot.title };
    if (state === "withdrawn") return { ...said, content: "" };
    const { file } = await this.open(caller, partitionId, referenceId);
    return { ...said, content: file.encoding === "utf8" ? file.data : "" };
  }

  /** The project's own object made from a version; from here on the two have nothing to do with each other. The same request makes one. */
  async saveCopy(caller: ActionExecutionContext, partitionId: string, referenceId: string, requestId: string, versionUuid?: string): Promise<{ object: PlacedObject; title: string; open: PlacementOpen }> {
    const { reference, version } = this.offered(partitionId, referenceId, versionUuid);
    const owner = await this.ownerAction(partitionId, reference, "continue_action");
    if (!owner) throw publishingErrors.publish_plugin_off("这个项目没有启用能另存这类内容的插件");
    await caller.beforeEffect();
    const { open } = await owner.client.invoke(this.during(owner.caller, caller), owner.action, { artifact: versionRecord(reference, version), request_id: requestId }) as ArtifactContinueResult;
    const object = { kind: reference.kind, id: open.id, project_id: partitionId };
    this.ports.derived(object, { reference_id: referenceId, version_uuid: version.version.asset_uuid });
    this.ports.changed([partitionId]);
    return { object, title: open.title, open: { project_id: partitionId, surface: open.surface, id: open.id } };
  }

  /** A version this reference offers and this project may read; the reference alone, which anyone in the project could have written, is not enough. */
  private offered(partitionId: string, referenceId: string, versionUuid?: string) {
    const { reference, versions } = this.reference(partitionId, referenceId);
    const version = versions.find(item => item.version.asset_uuid === (versionUuid ?? reference.version.asset_uuid));
    if (!version) throw publishingErrors.reference_missing("这条引用没有这一版");
    if (version.withdrawn_at !== null) throw publishingErrors.publish_withdrawn("发布人已撤回这一版");
    if (!this.ports.grants.readable(partitionId, version.version.asset_uuid)) throw publishingErrors.reference_unreadable("这一版没有发布到这个项目，或还没同步到这台电脑");
    return { reference, version };
  }

  private async ownerAction(partitionId: string, reference: PushReference, role: "preview_action" | "continue_action") {
    const publisher = this.ports.publisher(reference.kind);
    if (publisher?.plugin_uuid !== reference.version.owner) return null;
    const { client, caller } = await this.ports.scope(partitionId);
    const view = (await client.discover(caller)).find(item => item.capability_id === publisher[role] && item.provider.plugin_id === publisher.plugin_uuid && item.availability.available);
    return view ? { client, caller, action: { capability_id: view.capability_id, provider_id: view.provider.provider_id } } : null;
  }

  private during(owner: PlacementScope["caller"], caller: ActionExecutionContext) { return { ...owner, beforeEffect: caller.beforeEffect }; }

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

  /** What `settle` would carry out, as it is recorded now: a new publishing or withdrawal reads differently. */
  unsettled(): string[] {
    return this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).unsettled())
      .map(({ partition_id, publication, state }) => JSON.stringify([partition_id, publication.version.asset_uuid, state]));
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

/** A published version in the shape a plugin's preview and continue actions take: its original is named only by its lineage. */
function versionRecord(reference: PushReference, { version, published_at }: PushReferenceVersion): ArtifactVersionRecord {
  const { snapshot, asset_uuid, owner } = version, sha256 = snapshot.sha256 ?? "";
  return {
    version_uuid: asset_uuid, artifact_id: reference.reference_id, version: snapshot.ordinal ?? 1, project_id: reference.partition_id,
    artifact_type_id: snapshot.type, schema_version: snapshot.schema_version ?? 1, producer_plugin_id: owner, producer_binding_signature: owner, owner_actor_id: LOCAL_PERSON_ACTOR_ID,
    content_kind: "reference", payload: null, content_ref: asset_uuid, content_digest: `sha256:${sha256}`, size_bytes: snapshot.size ?? 0, metadata: {}, scope: "personal",
    availability: "available", unavailable_reason: null, lifecycle_state: "active", supersedes_version: null, created_by: LOCAL_PERSON_ACTOR_ID, created_at: published_at,
    archived_at: null, archived_by: null, origin: { kind: "pinned", subject: { kind: reference.kind, id: reference.lineage_id }, revision: sha256 },
    title: snapshot.title, media_type: snapshot.media_type ?? "application/json", trace: [],
  };
}
