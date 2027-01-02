import { ActionError, asActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, type PermissionCaller, type PermissionGrantRecord, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginTrial, type PluginTrialSource } from "@molis-ai/molis-work-contracts/platform/plugin";
import { declarationsNeedingConsent } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import type { InstalledRelease } from "./installed-release.js";
import { answered, type Answers, compareAnswers, openReads, readAll, spot, type Told, unsteadyIn } from "./plugin-answers.js";
import { IN_USE, onceFree, type PluginInUse } from "./plugin-in-use.js";
import { artifactReadViews } from "./installed-stage-identity.js";
import type { PluginInstallPreviewResult } from "./plugin-install-service.js";
import type { PluginPackageStore } from "./plugin-package-store.js";

// Trying a plugin before keeping it (batch 114-2, S-plugin-trial). It is an ordinary installation of the personal space whose record says `trial`. Two
// facts let a better version take its place with nobody pressing: that record, and the person's own `plugin:renew-trial`, stored with the sheet
// that said so. Either one gone, every replacement waits for the person again.

const HOME_OF_TRIALS: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };
const SCOPE_KEY = permissionScopeKey(HOME_OF_TRIALS);

export const sameTrialSource = (one: PluginTrialSource | undefined, other: PluginTrialSource | undefined): boolean =>
  one !== undefined && other !== undefined && one.plugin_id === other.plugin_id && one.ref === other.ref;

type TrialGrants = Pick<LocalPermissionService, "listGrantsSync" | "applySync" | "endUnattended" | "revocationEpoch" | "revokedSince">;

function standingGrant(service: Pick<TrialGrants, "listGrantsSync">, pluginId: string, source?: PluginTrialSource): PermissionGrantRecord | undefined {
  const rows = service.listGrantsSync({ scopeKey: SCOPE_KEY, subjectKey: pluginSubjectKey(pluginId), capabilityPrefix: capability.renewTrial })
    .filter(row => row.capability === capability.renewTrial);
  if (rows.some(row => row.effect === "deny")) return undefined;
  const found = rows.find(row => row.effect === "allow");
  return found && (!source || sameTrialSource(found.coverage?.source as PluginTrialSource | undefined, source)) ? found : undefined;
}

export interface TrialConsent {
  /** Whether better versions from this source may take its place by themselves now. */
  stands(pluginId: string, source: PluginTrialSource): boolean;
  /** Throws once that is no longer so. Taken back and given again meanwhile is still taken back for what was under way (C-09). */
  watch(pluginId: string, source: PluginTrialSource): () => void;
  /** The person agreed to it on the install sheet that said so. */
  record(manifest: Pick<PluginManifest, "plugin_uuid">, name: string, source: PluginTrialSource, caller: PermissionCaller): void;
  /** The trial is over: kept, uninstalled or replaced by something else. */
  end(pluginId: string): Promise<void>;
}

const notAgreed = () => pluginErrors.trial_renewal_denied("The person did not agree to have this trial renewed by itself", { key: "workbench.plugin-trial.error.not-agreed" });

export function trialConsent(service: TrialGrants): TrialConsent {
  return {
    stands: (pluginId, source) => standingGrant(service, pluginId, source) !== undefined,
    watch(pluginId, source) {
      const epoch = service.revocationEpoch(), subject = pluginSubjectKey(pluginId);
      return () => {
        if (!standingGrant(service, pluginId, source) || service.revokedSince(epoch, SCOPE_KEY, subject, capability.renewTrial)) throw notAgreed();
      };
    },
    record(manifest, name, source, caller) {
      service.applySync(caller, [{ kind: "store", liftsDeny: true, input: {
        scope: HOME_OF_TRIALS, subjectKey: pluginSubjectKey(manifest.plugin_uuid), capability: capability.renewTrial,
        source: "install_consent", origin: "explicit_grant", subjectLabel: { literal: name }, coverage: { source: { plugin_id: source.plugin_id, ref: source.ref } } } }]);
    },
    async end(pluginId) {
      const grant = standingGrant(service, pluginId);
      if (grant) await service.endUnattended(grant.grantId);
    },
  };
}

/** What a package handed over as a trial means here, against what is installed. */
export type TrialPreview =
  /** Installing it starts a trial; or it is the next version of the one that stands, and `renews` says whether later ones come by themselves. */
  | { readonly state: "starts" | "goes_on"; readonly renews: boolean }
  /** Other content takes the place of what the person was trying: that trial is over. */
  | { readonly state: "ends" };

export function trialPreview(source: PluginTrialSource | undefined, prior: PluginInstanceRecord | null, where: { project_id: string; runtime_scope: "home" | "project"; digest: string },
  consent: TrialConsent | undefined): TrialPreview | undefined {
  if (prior) {
    if (!prior.trial) return undefined;
    assertTrialMayJoin(prior.trial, where.project_id);
    if (prior.package_digest === where.digest) return undefined;
    if (!sameTrialSource(prior.trial.source, source)) return { state: "ends" };
  } else if (!source) return undefined;
  // One that runs as one for the whole Home runs in every project, whichever version of it does.
  if (where.project_id !== PERSONAL_SPACE_PROJECT_ID || where.runtime_scope !== "project") {
    throw pluginErrors.trial_only("A plugin is tried in the personal space only", { key: "workbench.plugin-trial.error.personal-only" });
  }
  return prior?.trial ? { state: "goes_on", renews: consent?.stands(prior.plugin_id, prior.trial.source) === true } : { state: "starts", renews: true };
}

/** One thing a version asks for that the installed one did not. */
export interface TrialAddition {
  readonly kind: "permission" | "address" | "this_computer" | "background_job" | "memory" | "saved_content" | "skill_code" | "agreement" | "needs" | "turns_on" | "earlier_data" | "scope";
  readonly id: string;
}

const askedBy = (manifest: PluginManifest): TrialAddition[] => [
  ...manifest.permissions.map(({ permission }) => ({ kind: "permission" as const, id: permission })),
  ...(["files", "network"] as const).flatMap(item => manifest.local_access?.[item] ? [{ kind: "this_computer" as const, id: item }] : []),
  // The same job with one more permission is another job to the person; its own words are not.
  ...(manifest.background?.jobs ?? []).map(job => ({ kind: "background_job" as const, id: [job.job_id, ...[...job.permissions].sort()].join(" ") })),
  ...(manifest.memory?.reads ?? []).map(read => ({ kind: "memory" as const, id: `${read.provider_id}/${read.category_id}` })),
  // The person's own ways of doing things that a prompt goes by: the sheet names each card.
  ...(manifest.prompts ?? []).flatMap(({ memory_cards = [] }) => memory_cards).map(card => ({ kind: "memory" as const, id: `${card.provider_id}/${card.category_id}/${card.card_id}` })),
  ...artifactReadViews(manifest).map(read => ({ kind: "saved_content" as const, id: `${read.kind}:${read.artifact_type_id}@${read.schema_version}` })),
  ...declarationsNeedingConsent(manifest).map(({ kind, subject }) => ({ kind: "agreement" as const, id: `${kind}:${subject}` })),
  ...(manifest.requires ?? []).map(({ capability_id }) => ({ kind: "needs" as const, id: capability_id })),
  ...(manifest.supersedes ? [{ kind: "earlier_data" as const, id: manifest.supersedes }] : []),
  ...(manifest.runtime?.scope === "home" ? [{ kind: "scope" as const, id: "home" }] : []),
];

/** What the next version asks for beyond the installed one, read from the two verified Manifests and the preview the person would see. */
export function trialAdditions(installed: PluginManifest, next: PluginManifest, view: PluginInstallPreviewResult): TrialAddition[] {
  const key = (one: TrialAddition) => `${one.kind}\0${one.id}`, had = new Set(askedBy(installed).map(key));
  return [
    ...askedBy(next).filter(one => !had.has(key(one))),
    ...[...view.origins?.flatMap(row => row.added ?? []) ?? [], ...view.auth_pins?.flatMap(row => row.added ?? []) ?? []].map(id => ({ kind: "address" as const, id })),
    ...(view.skills ?? []).filter(skill => skill.runs_scripts && skill.change !== undefined && skill.change !== "removed").map(skill => ({ kind: "skill_code" as const, id: skill.skill_id })),
    ...(view.turns_on_ids ?? []).map(id => ({ kind: "turns_on" as const, id })),
  ];
}

/** A better version of what the person is trying, handed over by the Host part of the plugin that made it; never an action, so nothing else can reach it. */
export interface TrialRenewal {
  readonly plugin_id: string;
  readonly source: PluginTrialSource;
  readonly bundle: unknown;
  /** The installation this version was compared with. */
  readonly expected: Pick<PluginInstanceRecord, "installation_generation" | "package_digest">;
  /** What the installed version was found on a copy to say otherwise from one time to the next (`plugin-answers.ts`, `spot`). */
  readonly otherwise?: ReadonlySet<string>;
  /** Whether the work that made it still stands: its draft is there, and what the person said was not stopped. */
  assertCurrent(): void;
}

export type TrialRenewalResult =
  | { readonly status: "replaced"; readonly package_digest: string }
  /** It asks for more than the person agreed to: nothing was replaced, and the install sheet is theirs to answer. */
  | { readonly status: "asks_more"; readonly added: readonly TrialAddition[] }
  /** It is no package that can be installed, it did not start, something it needs is missing, or it does not show what was there. What the person was trying is back as it was, with its data. */
  | { readonly status: "kept"; readonly error: ActionError };

interface Previewed { readonly view: PluginInstallPreviewResult; readonly digest: string; readonly pkg: { readonly manifest: PluginManifest } }

export interface TrialRenewalPorts<Held> {
  readonly consent: TrialConsent;
  readonly packages: Pick<PluginPackageStore, "withInstallation" | "record" | "installed">;
  /** What the plugin keeps in the personal space: the ids of its rows, whether it is as it was, and a table of an earlier version that it left rows in which its steps copy. */
  readonly kept: { ids(pluginId: string): ReadonlySet<unknown>; /** Other than it was once something was written. */ stamp(pluginId: string): string; left(manifest: PluginManifest): string | undefined };
  /** Its row as the personal space has it now: one switched off there is not running, whatever other spaces do. */
  installedHere(pluginId: string): Promise<PluginInstanceRecord | undefined>;
  preview(bundle: unknown, source: PluginTrialSource): Promise<Held & Previewed>;
  /** `settled` is asked once the version runs, before the one it replaced is let go. */
  install(held: Held, assertOpen: () => void, settled: () => Promise<void>): Promise<unknown>;
  /** Installs again what was there, with its record as it was. */
  installRelease(release: InstalledRelease, was: PluginInstanceRecord): Promise<void>;
  /** What `read` asks for is not among them. */
  underWay(pluginId: string): Promise<PluginInUse | undefined>;
  /** One read of the plugin as the person makes it, in the personal space. */
  read(pluginId: string, capabilityId: string, input: object, signal: AbortSignal): Promise<unknown>;
}

/** What the person was trying is not as it was, whatever else became of the renewal: it did not come back, or it is back without what was in it. */
export const TRIAL_NOT_BACK = "workbench.plugin-trial.error.not-back", TRIAL_CHANGED_DATA = "workbench.plugin-trial.error.data-changed";
const changedMeanwhile = () => new ActionError("actions.provider_changed", "The plugin on trial changed", { text_key: "workbench.installed.error.changed" });

const failedVersion = (failure: unknown): ActionError => failure instanceof ActionError ? failure
  : new ActionError("actions.execution_failed", "The new version did not start", { text_key: "workbench.installed.error.upgrade-failed" });

const WORKING: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["running", "crashed"]);

/** How long the reads of a version may take: the new one's and those of the one before, once it is back, are made while the installation is held, and the person may want to switch it off. */
const LOOK_MS = 20_000, LOOK_AGAIN_MS = 10_000;
/** Between the two times the version in use is asked: what it tells to the second is then told apart by itself. */
const TOLD_BY_THE_SECOND_MS = 1_100;

/** So many times what is there is looked at before the change, where something is written to it each time. */
const LOOKS = 4;

/** What the reads of a version answer. `late`: one was given up while it went on. */
interface Look { readonly answers: Answers; readonly late: boolean }
/** What the version in use says, with what it says otherwise each time it is asked, and the rows it says it of. */
interface Seen extends Look { readonly told: Told; readonly stamp: string }

const answeredIn = ({ answers }: Look): ReadonlySet<string> => new Set([...answers].flatMap(([id, answer]) => answered(answer) ? [id] : []));
const NOTHING: Omit<Seen, "stamp"> = { answers: new Map(), late: false, told: { answers: new Map(), unsteady: new Set(), ids: new Set(), reminders: [], restless: new Set() } };

async function look<Held>(ports: TrialRenewalPorts<Held>, manifest: PluginManifest, only?: ReadonlySet<string>, ms = LOOK_MS): Promise<Look> {
  const limit = new AbortController(), timer = setTimeout(() => { limit.abort(); }, ms);
  const over = new Promise<never>((_resolve, reject) => { limit.signal.addEventListener("abort", () => { reject(limit.signal.reason); }, { once: true }); });
  over.catch(() => { /* Heard where a read is waited for. */ });
  try {
    const answers = await readAll(manifest, async (capability_id, input) => {
      if (limit.signal.aborted) return { refused: "timeout" };
      try { return { output: await Promise.race([ports.read(manifest.plugin_uuid, capability_id, input, limit.signal), over]) }; }
      catch (error) { return { refused: limit.signal.aborted ? "timeout" : actionErrorKind(error) }; }
    }, only);
    return { answers, late: limit.signal.aborted };
  } finally { clearTimeout(timer); }
}

async function seenNow<Held>(ports: TrialRenewalPorts<Held>, pluginId: string, otherwise: ReadonlySet<string> = new Set()): Promise<Seen> {
  const stamp = ports.kept.stamp(pluginId), record = await ports.installedHere(pluginId);
  if (!record?.package_digest || !WORKING.has(record.state)) return { ...NOTHING, stamp };
  const { manifest } = ports.packages.installed(record).packaged, first = await look(ports, manifest), ids = ports.kept.ids(pluginId);
  const told = { answers: first.answers, ids, reminders: [], restless: new Set<string>() };
  if (first.late || !first.answers.size) return { ...first, stamp, told: { ...told, unsteady: otherwise } };
  await new Promise(resolve => { setTimeout(resolve, TOLD_BY_THE_SECOND_MS); });
  const second = await look(ports, manifest);
  return { ...first, stamp, late: second.late, told: { ...told, unsteady: new Set([...otherwise, ...unsteadyIn(first.answers, second.answers, ids)]) } };
}

/** What the version before said and this one does not, or says otherwise. What came besides is no loss, and what it no longer offers was taken away on purpose. */
function unseen(seen: Seen, now: Answers, manifest: PluginManifest, { allowUnanswered = false } = {}): string | undefined {
  const offered = new Set(openReads(manifest));
  for (const [id, before] of seen.answers) {
    if (!offered.has(id) || !answered(before)) continue;
    const said = now.get(id);
    if (!answered(said)) { if (allowUnanswered) continue; return id; }
    // Of a list that is another one each time no more can be told than that it is there.
    if ([...before.lists].some(([at, entries]) => entries.length && seen.told.unsteady.has(spot(id, at)) && !said.lists.get(at)?.length)
      || compareAnswers(id, before, said, seen.told, new Set()).some(({ code }) => code === "entries-gone" || code === "entries-changed" || code === "figures-changed")) return id;
  }
  return undefined;
}

/** The new version runs on the person's own data: all that was there is there to see and came along, or it does not stay. */
async function assertStillThere<Held>(ports: TrialRenewalPorts<Held>, next: PluginManifest, seen: Seen): Promise<void> {
  const left = ports.kept.left(next);
  if (left) throw new ActionError("actions.execution_failed", `The new version left rows behind in ${left}`, { text_key: "workbench.plugin-trial.error.data-unseen" });
  const had = answeredIn(seen), id = had.size ? unseen(seen, (await look(ports, next, had)).answers, next) : undefined;
  if (id !== undefined) throw new ActionError("actions.execution_failed", `The new version does not show what was there: ${id}`, { text_key: "workbench.plugin-trial.error.data-unseen" });
}

export async function renewTrial<Held>(ports: TrialRenewalPorts<Held>, input: TrialRenewal): Promise<TrialRenewalResult> {
  const { plugin_id, source, expected } = input, consented = ports.consent.watch(plugin_id, source);
  /** Asked before the change and again at every step of it: the trial, the agreement and the work behind it all still stand. */
  const stands = () => {
    input.assertCurrent();
    const now = ports.packages.record(plugin_id);
    if (!now || now.state === "uninstalled" || now.installation_generation !== expected.installation_generation || !sameTrialSource(now.trial?.source, source)) throw changedMeanwhile();
    consented();
  };
  let seen: Seen | undefined, looks = 0;
  return onceFree({ underWay: () => ports.underWay(plugin_id), stands }, async () => {
    // Read with the installation let go as well: what it shows may take it a while. One that did not come to an answer is not asked again.
    if (!seen?.late) { seen = await seenNow(ports, plugin_id, input.otherwise); looks += 1; }
    return attempt(ports, input, stands, seen, looks >= LOOKS);
  });
}

async function attempt<Held>(ports: TrialRenewalPorts<Held>, input: TrialRenewal, stands: () => void, seen: Seen, last: boolean): Promise<TrialRenewalResult | typeof IN_USE> {
  const { plugin_id, source, expected } = input, { packages } = ports;
  return packages.withInstallation(plugin_id, async () => {
    stands();
    const prior = await ports.installedHere(plugin_id);
    if (!prior?.package_digest || prior.package_digest !== expected.package_digest) throw changedMeanwhile();
    if (!WORKING.has(prior.state)) throw pluginErrors.state_invalid("A plugin that is switched off is not renewed", { key: "workbench.home-plugin-page.plugin-disabled" });
    const before = packages.installed(prior);
    let held: Held & Previewed;
    try { held = await ports.preview(input.bundle, source); }
    catch (failure) { return { status: "kept", error: failedVersion(failure) }; }
    if (held.pkg.manifest.plugin_uuid !== plugin_id) throw pluginErrors.definition_conflict("Another plugin's package cannot renew this trial", { key: "common.error.invalid" });
    if (held.digest === prior.package_digest) return { status: "replaced", package_digest: held.digest };
    const added = trialAdditions(before.packaged.manifest, held.pkg.manifest, held.view);
    if (added.length) return { status: "asks_more", added };
    // What was written since it was looked at is no work of the new version's: it is looked at once more.
    if (await ports.underWay(plugin_id) || !seen.late && !last && ports.kept.stamp(plugin_id) !== seen.stamp) return IN_USE;
    stands();
    try {
      await ports.install(held, stands, async () => { await assertStillThere(ports, held.pkg.manifest, seen); stands(); });
      return { status: "replaced", package_digest: held.digest };
    } catch (failure) {
      await putBack(ports, plugin_id, prior, before, failure, seen);
      // Taken back or stopped is not a version that failed: the caller hears which.
      stands();
      return { status: "kept", error: failedVersion(failure) };
    }
  });
}

/**
 * The new version is in place and does not run, or not with what was there: the one the person was trying is installed again over it, from the package still kept. This is
 * an explicit replacement on the one path where nobody is there to see the failure and choose (decision 70 stands everywhere else).
 */
async function putBack<Held>(ports: TrialRenewalPorts<Held>, pluginId: string, prior: PluginInstanceRecord, before: InstalledRelease, failure: unknown, seen: Seen): Promise<void> {
  const { packages } = ports;
  try {
    if (packages.record(pluginId)?.package_digest !== prior.package_digest) await ports.installRelease(before, prior);
    const now = await ports.installedHere(pluginId);
    if (now?.package_digest !== prior.package_digest || (prior.state === "running" && now?.state !== "running")) throw new Error("The version on trial is not back");
  } catch (error) {
    throw asActionError(Object.assign(new AggregateError([failure, error], "Trial renewal failed and the version before it did not come back", { cause: failure }),
      { code: "actions.execution_failed", text_key: TRIAL_NOT_BACK, recovery: "check_result" as const }));
  }
  // It ran, and may have moved or changed what was there: that the one before is back does not say that it is as it was.
  // Only a read that answers and disagrees proves data changed: a transient read failure after rollback must not claim data was altered.
  const { manifest } = before.packaged, had = answeredIn(seen), id = prior.state === "running" && had.size ? unseen(seen, (await look(ports, manifest, had, LOOK_AGAIN_MS)).answers, manifest, { allowUnanswered: true }) : undefined;
  if (id !== undefined) throw new ActionError("actions.execution_failed", `The version before is back and does not show what was there: ${id}`, { text_key: TRIAL_CHANGED_DATA, recovery: "check_result", cause: failure });
}

/** A plugin on trial joins no other space than the one it is tried in (`ProjectPluginRegistry.assertMayJoin`), whoever adds it and however. */
export function assertTrialMayJoin(trial: PluginTrial | undefined, partitionId: string): void {
  if (trial && partitionId !== PERSONAL_SPACE_PROJECT_ID) {
    throw pluginErrors.trial_only("A plugin on trial joins no project", { key: "workbench.plugin-trial.error.keep-first" });
  }
}
