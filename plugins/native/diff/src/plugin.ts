import { isUsableVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { bindActionHandler, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContribution, PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CODING_CHANGESET_TYPE, DIFF_CHANGESET_SCHEMA_VERSION, DIFF_CHANGESET_TYPE, parseCodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindTitleDirectoryHandler, bindPluginActionRoute, compareTexts, defineErrorCodes, isActionError } from "@molis-ai/molis-work-plugin-sdk";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import { SOURCE_KEY, chooseSnapshots, compareChangeSet, compareRunChangeSet, compareSnapshots, emptyDiff, type DiffInputGroup, type DiffSource, type DiffView } from "./comparison.js";
import { diffActions, diffManifest, diffUiContribution, type DiffStateInput } from "./manifest.js";

/** What Diff refuses because the request does not fit the current state: the person reads the message and corrects the request (400). */
const diffErrors = defineErrorCodes("diff", { invalid: "invalid" });
const GROUP_PORTS: Readonly<Record<DiffInputGroup, readonly string[]>> = { snapshots: ["before", "after"], "change-set": ["changeset"], "git-change-set": ["git-changeset"] };

/**
 * Diff as Plugin Runtime starts it.
 *
 * The selected input group arrives on the start context and is not something
 * the Plugin chooses: the Host validated it against the bindings before
 * activation, so Diff renders the group it was given rather than guessing from
 * whichever port happens to hold a value.
 */
export interface DiffPluginPorts {
  onGroupSelected?(group: string | undefined): void | Promise<void>;
  onStop?(context: PluginStartContext): void | Promise<void>;
}

export function createDiffPlugin(ports: DiffPluginPorts = {}): PluginDefinition {
  return {
    manifest: diffManifest,
    async start(context: PluginStartContext): Promise<PluginContribution> {
      // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
      await ports.onGroupSelected?.(context.input_group);
      return {
        views: [diffUiContribution],
        actions: diffActionHandlers(context),
        routes: [bindPluginActionRoute(context, diffActions.state, request => ({
          ...(request.query.version_uuid === undefined ? {} : { reference: { version_uuid: request.query.version_uuid } }),
          ...(request.query.group === undefined ? {} : { group: request.query.group }),
          ...(request.query.change_index === undefined ? {} : { change_index: Number(request.query.change_index) }),
        }))],
        onUpstreamReady: (_inputs, delivery) => {
          delivery.beforeEffect();
          context.services?.ui.invalidate();
        },
        onUpstreamUnavailable: () => {
          context.services?.ui.invalidate();
        },
      };
    },
    async stop(context: PluginStartContext): Promise<void> {
      await ports.onStop?.(context);
    },
  };
}

function diffActionHandlers(context: PluginStartContext): ActionHandlerBinding[] {
  return [
    bindTitleDirectoryHandler(diffActions.directoryList, () => [{
      rows: sourcesOf(context).filter(source => source.ready).map(({ group }) => ({
        id: group, title: t.text(SOURCE_KEY[group]), opens: "collection" as const,
      })),
    }]),
    bindActionHandler(diffActions.state, async (input, caller) => ({ view: viewFor(caller, await readState(context, input)), ...(input.reference ? {} : { sources: sourcesOf(context) }) })),
    bindActionHandler(diffActions.compare, ({ before, after }) => compareTexts(before, after)),
  ];
}
function viewFor(caller: ActionCallContext, view: DiffView): DiffView {
  if (caller.audience === "user" || caller.audience === "plugin") return view;
  const { display: _display, ...facts } = view;
  return facts;
}
/** The fixed version a port holds, whichever group is selected: the platform checks the reference and the right to read it either way. */
function pinnedOn(context: PluginStartContext, port: string): FixedVersionRecord | null {
  const reference = context.services?.inputs?.reference(port);
  return reference ? context.services?.artifacts?.read(reference) ?? null : null;
}
/** What a port offers this caller: a version kept to the person (a credential file's snapshot, C-03) is no source for an AI. */
function offeredOn(context: PluginStartContext, port: string): FixedVersionRecord | null {
  try { return pinnedOn(context, port); } catch (error) {
    if (isActionError(error) && error.details?.floor === "C-03") return null;
    throw error;
  }
}
/** Whether a group can show this version: the same condition `readState` puts on it. */
const shows = (group: DiffInputGroup, record: FixedVersionRecord | null): record is FixedVersionRecord =>
  record?.availability === "available" && (group !== "git-change-set" || record.lifecycle_state === "active");
function sourcesOf(context: PluginStartContext): DiffSource[] {
  return (Object.keys(GROUP_PORTS) as DiffInputGroup[]).map(group => {
    const held = GROUP_PORTS[group].flatMap(port => { const record = offeredOn(context, port); return shows(group, record) ? [{ port, at: record.created_at }] : []; });
    return { group, ready: held.length === GROUP_PORTS[group].length, pinned: held.map(({ port }) => port),
      ...(held.length ? { pinned_at: held.map(({ at }) => at).sort().at(-1)! } : {}) };
  });
}
/**
 * A fixed version's content: a process item carries it in its record; a 成果's record holds none (its owner keeps the body, or the 成果库 does,
 * batch 111-3b), so it is read for this call through `services.artifacts.content`, under the same checks as the record.
 */
async function contentOf(context: PluginStartContext, record: FixedVersionRecord): Promise<unknown> {
  if (!("origin" in record)) return record.payload;
  const artifacts = context.services?.artifacts;
  if (!artifacts) throw diffErrors.invalid("Artifact content is unavailable", { key: "diff.error.choose-change" });
  return await artifacts.content({ version_uuid: record.version_uuid });
}
async function compareRecord(context: PluginStartContext, record: FixedVersionRecord, coding: boolean, changeIndex?: number): Promise<DiffView> {
  const content = await contentOf(context, record);
  const base = { source_plugin_id: record.producer_plugin_id, content_version: record.version };
  return coding
    ? compareRunChangeSet({ ...base, content: parseCodingChangeSet(content) }, undefined, changeIndex ?? 0)
    : compareChangeSet({ ...base, content });
}
async function readGuarded(onError: () => unknown, task: () => Promise<DiffView>): Promise<DiffView> {
  try { return await task(); } catch (error) {
    if (isAbortError(error)) throw error;
    if (isActionError(error) && error.kind && error.kind !== "invalid") throw error;
    throw onError();
  }
}

async function readState(context: PluginStartContext, input: DiffStateInput): Promise<DiffView> {
  if (input.reference) {
    const reference = input.reference;
    return readGuarded(() => diffErrors.invalid("Cannot read the pinned diff", { key: "diff.error.choose-change" }), async () => {
      const record = context.services?.artifacts?.read(reference);
      if (!record || ![DIFF_CHANGESET_TYPE, CODING_CHANGESET_TYPE].includes(record.artifact_type_id) || record.schema_version !== (record.artifact_type_id === DIFF_CHANGESET_TYPE ? DIFF_CHANGESET_SCHEMA_VERSION : 1)
        || !isUsableVersion(record)) throw diffErrors.invalid("Pinned diff is unavailable or incompatible", { key: "diff.error.choose-change" });
      return compareRecord(context, record, record.artifact_type_id === CODING_CHANGESET_TYPE, input.change_index);
    });
  }
  const inputs = context.services?.inputs, selected = inputs?.selectedGroup(), group = input.group ?? selected;
  if (!inputs || !group) return chooseSnapshots();
  const read = (port: string) => group === selected ? inputs.read(port) : pinnedOn(context, port);
  if (group === "change-set" || group === "git-change-set") {
    const isRun = group === "change-set";
    return readGuarded(
      () => isRun
        ? diffErrors.invalid("Cannot read the pinned run changes", { key: "diff.error.keep-conversation" })
        : diffErrors.invalid("Cannot read the pinned Git changes", { key: "diff.error.choose-change" }),
      async () => {
        const record = read(GROUP_PORTS[group][0]!);
        return shows(group, record) ? compareRecord(context, record, isRun, isRun ? input.change_index : undefined) : emptyDiff(group);
      },
    );
  }
  if (group !== "snapshots") return chooseSnapshots();
  const records = [read("before"), read("after")].filter(record => record?.availability === "available");
  return compareSnapshots(await Promise.all(records.map(async record => ({
    content: await contentOf(context, record!), source_plugin_id: record!.producer_plugin_id, content_version: record!.version,
  }))));
}
