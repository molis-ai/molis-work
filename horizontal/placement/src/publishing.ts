import { setImmediate } from "node:timers/promises";
import { ActionError, defineErrorCodes, fileContentOf, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pinActionSubject, requireSynchronous, type ActionExecutionContext, type ActionSubject, type ActionSubjectContext, type ArtifactCompareResult, type ArtifactContinueResult, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isDirectHuman, type AssetPublishingGrants } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PushPreview, PushPublication, PushPublished, PushPublishInput, PushPublishResult, PushDerivedFrom, PushPublishTargetResult, PushReference, PushReferenceVersion, PushTarget, PushTargetView, PushWithdrawResult } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PUSH_REFERENCE_KIND, type PlacedObject, type PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import type { PlacementScope } from "./index.js";
import { lineageIdOf, referenceIdOf, publishingReferences, publishingTargets, type PublishingDatabase } from "./publishing-store.js";

/** The plugin that publishes a kind, and the three of its actions that do it (`push.kinds` in its Manifest). */
export interface PublishingPlugin {
  readonly plugin_uuid: string;
  readonly preview_action: string;
  readonly continue_action: string;
  /** Whether a version still says what the object says, when its type declares it (`artifacts.produces[].compare`). */
  readonly compare_action: string | null;
}

/** A version as a project opens it: the owner's own preview, or the content as it was kept where the owner does not answer (`generic`). */
export interface OpenedPublication {
  readonly reference: PushReference;
  readonly version: PushReferenceVersion;
  readonly file: FileContent;
  readonly generic: boolean;
  readonly related?: (PushReference | null)[];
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
  /** The kinds the personal space can publish: those of the plugins that are on there. */
  kinds(): readonly string[];
  /** The projects the person can publish to, with the names they read. */
  projects(): Promise<readonly { readonly project_id: string; readonly title: string }[]>;
  version(partitionId: string, owner: string, versionUuid: string): PublishedVersionFacts | null;
  /** Marks the owner's own record withdrawn, once; the same call again does nothing. */
  withdrawVersion(partitionId: string, owner: string, versionUuid: string, at: string): void;
  /** Whether the project can take something: it is here and not archived, and whether the owner plugin is on there. */
  target(partitionId: string): { readonly archived: boolean; pluginEnabled(pluginUuid: string): boolean } | null;
  enablePlugin(partitionId: string, pluginUuid: string): Promise<void>;
  /** A published version's bytes for a project whose owner plugin does not answer there; the read is checked for this caller. */
  content(caller: ActionExecutionContext, versionUuid: string): Promise<Uint8Array>;
  /** Keeps where a saved copy came from, once per copy. */
  derived(object: PlacedObject, from: PushDerivedFrom, caller?: ActionExecutionContext): void;
  /** Tells the pages of the partitions whose publishing changed. */
  changed(partitionIds: readonly string[]): void;
  /** Keeps a record of a publishing the Assistant did and tells the person, also where it is recorded but not finished yet. */
  published(caller: ActionExecutionContext, publication: PushPublication, projects: readonly { readonly partition_id: string; readonly finished: boolean }[]): void;
  now(): Date;
}

export const publishingErrors = defineErrorCodes("placement", {
  publish_not_supported: "invalid", publish_not_allowed: "forbidden", publish_target_archived: "conflict", publish_target_invalid: "invalid",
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
    if (!partitions.length || partitions.includes(PERSONAL_SPACE_PROJECT_ID)) throw publishingErrors.publish_target_invalid("Publication requires a target project", { key: "workbench.placement.error.publish-target" });
    if (partitions.some(partition => !this.ports.grants.mayPublish(caller, partition))) throw publishingErrors.publish_not_allowed("Caller cannot publish from personal space", { key: "workbench.placement.error.publish-not-allowed" });
    const publisher = this.publisherOf(subject.kind);
    const ready: string[] = [], results = new Map<string, PushPublishTargetResult>();
    for (const partition of partitions) {
      const error = await this.unready(caller, partition, publisher.plugin_uuid, input.enable_plugin === true).catch(failed);
      if (error) results.set(partition, { partition_id: partition, reference_id: null, error_code: error }); else ready.push(partition);
    }
    if (!ready.length) throw new ActionError([...results.values()][0]!.error_code!, "No selected project can receive the publication", { text_key: "workbench.placement.error.publish-unavailable" });
    const personal = await this.ports.scope(PERSONAL_SPACE_PROJECT_ID);
    const pinned = await pinActionSubject(personal.client, { ...personal.caller, beforeEffect: caller.beforeEffect }, subject);
    const publication = this.publicationOf(publisher.plugin_uuid, subject, pinned.artifact.version_uuid);
    await caller.beforeEffect();
    // Asked again: the switch may have been turned off while the plugin was fixing the version (C-09).
    if (ready.some(partition => !this.ports.grants.mayPublish(caller, partition))) throw publishingErrors.publish_not_allowed("Publication permission revoked before publishing", { key: "workbench.placement.error.publish-revoked" });
    const targets = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => {
      this.assertNotWithdrawn(db, publication.version.asset_uuid);
      return ready.map(partition => publishingTargets(db).publish(partition, publication, caller.audit_actor_id ?? caller.actor_id));
    });
    for (const target of targets) {
      const error_code = await this.carryOut(target, caller).then(() => null, failed);
      results.set(target.partition_id, { partition_id: target.partition_id, reference_id: target.reference_id, error_code });
    }
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...ready]);
    if (!isDirectHuman(caller)) this.ports.published(caller, publication, ready.map(partition => ({ partition_id: partition, finished: results.get(partition)!.error_code === null })));
    return { publication, targets: partitions.map(partition => results.get(partition)!) };
  }

  /** What publishing these objects would meet, for the person to decide on. It reads only: no version is fixed and no plugin turned on. */
  async preview(subjects: readonly ActionSubject[]): Promise<PushPreview> {
    const items = await Promise.all(subjects.map(async subject => {
      const publisher = this.publisherOf(subject.kind), { targets, changed } = await this.sent(subject, publisher);
      const newest = targets.find(target => target.state === "published")?.publication ?? null;
      return { publisher, lineage_id: lineageIdOf(this.ports.spaceId(), { owner: publisher.plugin_uuid, ...subject }), view: { subject, newest, changed,
        newest_in: this.reached(targets.filter(target => target.publication.version.asset_uuid === newest?.version.asset_uuid)) } };
    }));
    const projects = (await this.ports.projects()).map(({ project_id, title }) => {
      const target = this.ports.target(project_id), plugins = [...new Set(items.map(item => item.publisher.plugin_uuid))] as PluginUuid[];
      return { project_id, title, turns_on: plugins.filter(plugin => target && !target.pluginEnabled(plugin)), references: this.referencesIn(project_id, references =>
        items.map(item => references.get(referenceIdOf(item.lineage_id, project_id)))) };
    });
    return { kinds: [...this.ports.kinds()], items: items.map(item => item.view), projects };
  }

  /**
   * Every version of this object that went somewhere, newest first, with which project uses it, and whether the object now says something
   * else than the newest one still published (`changed`, as its owner compares them; null when there is none, or the owner cannot say).
   */
  async targets(object: ActionSubject): Promise<{ targets: PushTargetView[]; changed: boolean | null }> {
    const publisher = this.ports.publisher(object.kind);
    if (!publisher) return { targets: [], changed: null };
    const { targets, changed } = await this.sent(object, publisher);
    const using = new Map([...new Set(targets.map(target => target.partition_id))].map(partition =>
      [partition, this.ports.target(partition) && this.referencesIn(partition, references => new Map(references.list().map(reference => [reference.reference_id, reference.version.asset_uuid])))]));
    return { targets: targets.map(target => {
      const project = using.get(target.partition_id);
      return { ...target, in_use: project ? project.get(target.reference_id) === target.publication.version.asset_uuid : null };
    }), changed };
  }

  /** Everything published from the personal space, the latest first: one line for each original. */
  list(): PushPublished[] {
    const waiting = new Set(this.waiting().map(target => target.publication.lineage_id)), byLineage = new Map<string, PushTarget[]>(), open = new Map<string, boolean>();
    for (const target of this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).all())) {
      const { lineage_id } = target.publication, same = byLineage.get(lineage_id);
      if (same) same.push(target); else byLineage.set(lineage_id, [target]);
    }
    return [...byLineage.values()].map(targets => {
      const latest = targets[0]!.publication;
      return { subject: this.ports.version(PERSONAL_SPACE_PROJECT_ID, latest.version.owner, latest.version.asset_uuid)?.object ?? null, latest,
        projects: this.reached(targets, open), unfinished: waiting.has(latest.lineage_id) };
    });
  }

  /** Finishes a publishing cut short: what is recorded for this version and nothing else, so an edit made since is never sent along. */
  async resume(caller: ActionExecutionContext, versionUuid: string): Promise<PushPublishTargetResult[]> {
    if (!isDirectHuman(caller)) throw publishingErrors.publish_not_allowed("Finishing a publication requires a direct human caller", { key: "workbench.placement.error.publish-not-allowed" });
    await caller.beforeEffect();
    const targets = this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => {
      if (publishingTargets(db).isWithdrawn(versionUuid)) throw publishingErrors.publish_withdrawn("Version was withdrawn", { key: "workbench.placement.error.version-withdrawn" });
      return publishingTargets(db).ofVersion(versionUuid);
    });
    if (!targets.length) throw publishingErrors.reference_missing("Version has no publication targets", { key: "workbench.placement.error.not-published" });
    const results: PushPublishTargetResult[] = [];
    for (const target of targets) {
      const error_code = target.settled ? null : this.closed(target.partition_id) ?? await this.carryOut(target, caller).then(() => null, failed);
      results.push({ partition_id: target.partition_id, reference_id: target.reference_id, error_code });
    }
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...targets.map(target => target.partition_id)]);
    return results;
  }

  private async sent(object: ActionSubject, publisher: PublishingPlugin): Promise<{ targets: PushTarget[]; changed: boolean | null }> {
    const targets = this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).ofLineage(lineageIdOf(this.ports.spaceId(), { owner: publisher.plugin_uuid, ...object })));
    const newest = targets.find(target => target.state === "published")?.publication;
    const compare = newest && publisher.compare_action && await this.ownerAction(PERSONAL_SPACE_PROJECT_ID, publisher, publisher.compare_action);
    if (!compare) return { targets, changed: null };
    const artifact = versionRecord(newest, { artifact_id: newest.lineage_id, partition_id: PERSONAL_SPACE_PROJECT_ID, subject: object });
    // An owner that cannot compare this one says nothing about it; the others, and where it went, still stand.
    const { state } = await (compare.client.invoke(compare.caller, compare.action, { artifact }) as Promise<ArtifactCompareResult>).catch((error: unknown) => {
      if (compare.caller.signal?.aborted) throw error;
      return { state: null };
    });
    return { targets, changed: state === "changed" ? true : state === "same" ? false : null };
  }

  /** The projects these really reached: given the read and the reference, and still among the person's projects. */
  private reached(targets: readonly PushTarget[], open = new Map<string, boolean>()): string[] {
    return [...new Set(targets.filter(target => target.state === "published" && target.settled).map(target => target.partition_id))].filter(partition => {
      if (!open.has(partition)) open.set(partition, !this.closed(partition));
      return open.get(partition)!;
    });
  }

  /** A project's references; null when its library cannot be read now, so one project does not take the others with it. */
  private referencesIn<T>(partitionId: string, work: (references: ReturnType<typeof publishingReferences>) => T): T | null {
    try { return this.ports.read(partitionId, db => work(publishingReferences(db, partitionId))); } catch { return null; }
  }

  /** Why nothing can be put into this project, as an error code; null when it is open. */
  private closed(partitionId: string): string | null {
    const target = this.ports.target(partitionId);
    return !target ? "placement.project_missing" : target.archived ? "placement.publish_target_archived" : null;
  }

  /** Who publishes this kind; refused where nothing does. */
  private publisherOf(kind: string): PublishingPlugin {
    const publisher = this.ports.publisher(kind);
    if (!publisher) throw publishingErrors.publish_not_supported("No publisher for this subject kind", { key: "workbench.placement.error.publish-unsupported" });
    return publisher;
  }

  /** Takes one version back from every project it went to. Copies already saved there are their own objects and stay. */
  async withdraw(caller: ActionExecutionContext, versionUuid: string): Promise<PushWithdrawResult> {
    if (!isDirectHuman(caller)) throw publishingErrors.publish_not_allowed("Withdrawal requires a direct human caller", { key: "workbench.placement.error.withdraw-person-only" });
    await caller.beforeEffect();
    const targets = this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).withdraw(versionUuid, this.ports.now().toISOString()));
    if (!targets.length) throw publishingErrors.reference_missing("Version has no publication targets", { key: "workbench.placement.error.not-published" });
    // Every project loses the read before anything else is tidied, so one that fails does not leave another reading.
    const readable = new Set<string>(), unfinished = new Set<string>();
    for (const { partition_id } of targets) await this.ports.grants.withdraw(partition_id, versionUuid, caller).catch(() => { readable.add(partition_id); });
    for (const target of targets) await this.carryOut(target).then(() => { readable.delete(target.partition_id); }, () => { unfinished.add(target.partition_id); });
    const partitions = targets.map(target => target.partition_id);
    this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...partitions]);
    return { withdrawn: partitions.filter(partition => !unfinished.has(partition)), unfinished: [...unfinished].map(partition_id => ({ partition_id, readable: readable.has(partition_id) })) };
  }

  references(partitionId: string): PushReference[] { return this.ports.read(partitionId, db => publishingReferences(db, partitionId).list()); }

  reference(partitionId: string, referenceId: string): { reference: PushReference; versions: PushReferenceVersion[] } {
    return this.ports.read(partitionId, db => {
      const references = publishingReferences(db, partitionId), reference = references.get(referenceId);
      if (!reference) throw publishingErrors.reference_missing("Project reference not found", { key: "workbench.placement.error.reference-missing" });
      return { reference, versions: references.versions(referenceId) };
    });
  }

  /** The same reference points at another version published here; everything in the project related to it stays related. */
  choose(partitionId: string, referenceId: string, versionUuid: string): PushReference {
    const reference = this.ports.write(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      if (!references.get(referenceId)) throw publishingErrors.reference_missing("Project reference not found", { key: "workbench.placement.error.reference-missing" });
      if (!references.choose(referenceId, versionUuid, this.ports.now().toISOString())) throw publishingErrors.publish_withdrawn("Version is not published to this project or was withdrawn", { key: "workbench.placement.error.version-unavailable" });
      // A project can still list what it may not read: a version withdrawn before the project heard of it, or one nobody published to it.
      this.assertReadable(partitionId, versionUuid);
      return references.get(referenceId)!;
    });
    this.ports.changed([partitionId]);
    return reference;
  }

  /** Opens the version the reference points at, or another one published here, read-only through its owner. */
  async open(caller: ActionExecutionContext, partitionId: string, referenceId: string, versionUuid?: string): Promise<OpenedPublication> {
    const { reference, version, publisher, artifact } = this.ports.read(partitionId, db =>
      this.offered(publishingReferences(db, partitionId), referenceId, versionUuid));
    const owner = publisher && await this.ownerAction(partitionId, publisher, publisher.preview_action);
    const { title, media_type = "application/octet-stream" } = version.version.snapshot;
    const file = owner ? await owner.client.invoke(owner.caller, owner.action, { artifact }) as FileContent
      : await this.ports.content(caller, version.version.asset_uuid).then(bytes => fileContentOf({ subject: { kind: PUSH_REFERENCE_KIND, id: referenceId }, revision: version.version.asset_uuid, title, media_type,
        ...(/^text\/|[/+]json$/u.test(media_type) ? { text: new TextDecoder().decode(bytes) } : { bytes }) }));
    // It may have been withdrawn while the owner was reading it.
    this.assertReadable(partitionId, version.version.asset_uuid);
    const lineages = version.version.snapshot.related_lineages;
    const related = lineages?.length ? this.ports.read(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      return lineages.map(lineage => {
        const peer = lineage && references.get(referenceIdOf(lineage, partitionId));
        return peer && peer.state !== "withdrawn" && this.ports.grants.readable(partitionId, peer.version.asset_uuid) ? peer : null;
      });
    }) : undefined;
    return { reference, version, generic: !owner, file, ...(related ? { related } : {}) };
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
    await caller.beforeEffect();
    // Bind the request before asking the plugin to write. Even a lost reply cannot retarget a retry.
    const { reference, version, publisher, artifact } = this.ports.write(partitionId, db => {
      const references = publishingReferences(db, partitionId);
      const bound = references.copyVersion(referenceId, requestId);
      if (bound && versionUuid && bound !== versionUuid) throw new ActionError("actions.input_invalid", "Save request is bound to another version", { text_key: "workbench.placement.error.save-version-changed" });
      const offered = this.offered(references, referenceId, bound ?? versionUuid);
      if (!bound) references.rememberCopy(referenceId, requestId, offered.version.version.asset_uuid);
      return offered;
    });
    const owner = publisher && await this.ownerAction(partitionId, publisher, publisher.continue_action);
    if (!owner) throw publishingErrors.publish_plugin_off("No enabled provider can save this content in the project", { key: "workbench.placement.error.save-plugin-required" });
    const { open } = await owner.client.invoke(owner.caller, owner.action, { artifact, request_id: requestId }) as ArtifactContinueResult;
    // Re-check after crossing IPC (C-09): a cancelled, revoked, or expired call writes nothing to the ledger.
    await caller.beforeEffect();
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous");
    const object = { kind: reference.kind, id: open.id, project_id: partitionId };
    this.ports.derived(object, { reference_id: referenceId, version_uuid: version.version.asset_uuid }, caller);
    this.ports.changed([partitionId]);
    return { object, title: open.title, open: { project_id: partitionId, surface: open.surface, id: open.id } };
  }

  private assertReadable(partitionId: string, versionUuid: string): void {
    if (!this.ports.grants.readable(partitionId, versionUuid)) throw publishingErrors.reference_unreadable("Version is not published here or not synced yet", { key: "workbench.placement.error.version-unreadable" });
  }

  /** A version this reference offers and this project may read; the reference alone, which anyone in the project could have written, is not enough. */
  private offered(references: ReturnType<typeof publishingReferences>, referenceId: string, versionUuid?: string) {
    const reference = references.get(referenceId);
    if (!reference) throw publishingErrors.reference_missing("Project reference not found", { key: "workbench.placement.error.reference-missing" });
    const partitionId = reference.partition_id;
    const version = references.versions(referenceId).find(item => item.version.asset_uuid === (versionUuid ?? reference.version.asset_uuid));
    if (!version) throw publishingErrors.reference_missing("Version not found in reference", { key: "workbench.placement.error.version-missing" });
    if (version.withdrawn_at !== null) throw publishingErrors.publish_withdrawn("Publisher withdrew this version", { key: "workbench.placement.error.version-withdrawn" });
    this.assertReadable(partitionId, version.version.asset_uuid);
    const publisher = this.ports.publisher(reference.kind);
    return { reference, version, publisher: publisher?.plugin_uuid === reference.version.owner ? publisher : null,
      // The project's plugin is told of the original by its lineage only.
      artifact: versionRecord(version, { artifact_id: referenceId, partition_id: partitionId, subject: { kind: reference.kind, id: reference.lineage_id } }) };
  }

  private async ownerAction(partitionId: string, publisher: PublishingPlugin, capabilityId: string) {
    const { client, caller } = await this.ports.scope(partitionId);
    const view = (await client.discover(caller)).find(item => item.capability_id === capabilityId && item.provider.plugin_id === publisher.plugin_uuid && item.availability.available);
    return view ? { client, caller, action: { capability_id: view.capability_id, provider_id: view.provider.provider_id } } : null;
  }

  /**
   * Carries out what the personal space records and this device has not done: a publishing or withdrawal cut short here, or one made on
   * another of the person's devices. Each on its own; one that cannot be done now stays for the next pass. Returns how many stay.
   */
  async settle(): Promise<number> {
    const waiting = this.waiting(), done: PushTarget[] = [];
    for (const target of waiting) {
      // Each opens libraries: the Host answers others in between, also when a new device receives everything at once.
      await setImmediate();
      await this.reach(target).then(() => { done.push(target); }, () => undefined);
    }
    if (done.length) {
      this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).settled(done));
      this.ports.changed([PERSONAL_SPACE_PROJECT_ID, ...new Set(done.map(target => target.partition_id))]);
    }
    return waiting.length - done.length;
  }

  /** What `settle` would carry out, as it is recorded now: a new publishing or withdrawal reads differently. */
  unsettled(): string[] {
    return this.waiting().map(({ partition_id, publication, state }) => JSON.stringify([partition_id, publication.version.asset_uuid, state]));
  }

  /** What is recorded and not done here. A publishing to a project this device does not have waits for the project, not for another try. */
  private waiting(): PushTarget[] {
    const here = new Map<string, boolean>(), has = (partition: string) => {
      if (!here.has(partition)) here.set(partition, this.ports.target(partition) !== null);
      return here.get(partition)!;
    };
    return this.ports.read(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).unsettled()).filter(target => target.state === "withdrawn" || has(target.partition_id));
  }

  private async carryOut(target: PushTarget, caller?: ActionExecutionContext): Promise<void> {
    await this.reach(target, caller);
    this.ports.write(PERSONAL_SPACE_PROJECT_ID, db => publishingTargets(db).settled([target]));
  }

  /** Gives the project what is recorded, or takes it back. Every step can be asked again. */
  private async reach(target: PushTarget, caller?: ActionExecutionContext): Promise<void> {
    const { partition_id, reference_id, publication: { version } } = target, now = () => this.ports.now().toISOString();
    const references = (work: (references: ReturnType<typeof publishingReferences>) => void) =>
      this.ports.write(partition_id, db => work(publishingReferences(db, partition_id)));
    if (target.state === "published") {
      this.ports.grants.allow(partition_id, version.asset_uuid, caller);
      references(project => project.register(target));
    } else {
      await this.ports.grants.withdraw(partition_id, version.asset_uuid);
      this.ports.withdrawVersion(PERSONAL_SPACE_PROJECT_ID, version.owner, version.asset_uuid, now());
      // A project deleted for good, or never here, has no reference to mark; the read is gone all the same.
      if (this.ports.target(partition_id)) references(project => project.withdraw(reference_id, version.asset_uuid, now()));
    }
  }

  private assertNotWithdrawn(db: PublishingDatabase, versionUuid: string): void {
    // The owner's record may still have to be marked, so the same content can come back as this version for a moment.
    if (publishingTargets(db).isWithdrawn(versionUuid)) throw publishingErrors.publish_withdrawn("Version withdrawal is pending", { key: "workbench.placement.error.withdrawal-pending" });
  }

  /** Why this project cannot take it, as an error code; null once it can. */
  private async unready(caller: ActionExecutionContext, partitionId: string, pluginUuid: string, enable: boolean): Promise<string | null> {
    const closed = this.closed(partitionId);
    if (closed) return closed;
    if (this.ports.target(partitionId)!.pluginEnabled(pluginUuid)) return null;
    // Turning a plugin on in a project stays the person's own decision, also when the Assistant publishes (§4).
    if (!enable || !isDirectHuman(caller)) return "placement.publish_plugin_off";
    await caller.beforeEffect();
    await this.ports.enablePlugin(partitionId, pluginUuid);
    return null;
  }

  private publicationOf(owner: string, subject: PushPublishInput["subject"], versionUuid: string): PushPublication {
    const facts = this.ports.version(PERSONAL_SPACE_PROJECT_ID, owner, versionUuid);
    if (!facts || facts.ref.owner !== owner || facts.object.kind !== subject.kind || facts.object.id !== subject.id || facts.withdrawn_at !== null) {
      throw publishingErrors.publish_version_mismatch("Pinned version does not match the publication subject", { key: "workbench.placement.error.publish-version-mismatch" });
    }
    return { lineage_id: lineageIdOf(this.ports.spaceId(), { owner, ...facts.object }), kind: subject.kind, version: facts.ref, published_at: this.ports.now().toISOString() };
  }
}

const failed = (error: unknown): string => (error instanceof ActionError ? error.code : "placement.publish_unfinished");

/** A published version in the shape a plugin's preview, compare and continue actions take; `subject` is what that reader may know of the original. */
function versionRecord({ version, published_at }: Pick<PushPublication, "version" | "published_at">,
  at: { readonly artifact_id: string; readonly partition_id: string; readonly subject: { readonly kind: string; readonly id: string } }): ArtifactVersionRecord {
  const { snapshot, asset_uuid, owner } = version, sha256 = snapshot.sha256 ?? "";
  return {
    version_uuid: asset_uuid, artifact_id: at.artifact_id, version: snapshot.ordinal ?? 1, project_id: at.partition_id,
    artifact_type_id: snapshot.type, schema_version: snapshot.schema_version ?? 1, producer_plugin_id: owner, producer_binding_signature: owner, owner_actor_id: LOCAL_PERSON_ACTOR_ID,
    content_kind: "reference", payload: null, content_ref: asset_uuid, content_digest: `sha256:${sha256}`, size_bytes: snapshot.size ?? 0, metadata: {}, scope: "personal",
    availability: "available", unavailable_reason: null, lifecycle_state: "active", supersedes_version: null, created_by: LOCAL_PERSON_ACTOR_ID, created_at: published_at,
    archived_at: null, archived_by: null, origin: { kind: "pinned", subject: { ...at.subject }, revision: sha256 },
    title: snapshot.title, media_type: snapshot.media_type ?? "application/json", trace: [],
  };
}
