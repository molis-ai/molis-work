import { assertSandboxAgentDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { InstructionPrompt } from '@molis-ai/molis-work-contracts/platform/model-prompts';
import type { PluginDefinition, PluginHostServices, PluginPrivateStorage, PluginStartContext } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxJson } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import type { SandboxBackgroundLane } from './background.js';
import type { SandboxServices } from './broker.js';
import { sandboxDatabase } from './database.js';
import { sandboxModel, sandboxModelSettings } from './model.js';
import { sandboxOwnerFiles } from './owner-files.js';
import { SandboxError } from './schema.js';

// Which of the Host's services one sandboxed activation's broker may reach (PG-017, specs/archive/repository-anti-corruption/slices/pg017-sandbox-services.md).
// Running in a sandbox is an install trust, not a second set of permissions: the services are the ones the Host built for the activation from
// its Manifest and the person's grants, forwarded one by one over the channel, and the broker still asks the operation's declared and approved
// effects before each call. What the sandbox is not given yet is a refusal with a code at the start (`assertSandboxDeclarations`), not a silent absence.

const ENTRIES = 'sandbox:entries';
const readEntries = (storage: Pick<PluginPrivateStorage, "get">) => {
  const raw = storage.get(ENTRIES);
  return { raw, working: new Map<string, SandboxJson>(raw ? JSON.parse(raw) as Array<[string, SandboxJson]> : []) };
};


/** The sandbox's storage transactions over the installation's private store: serialized and atomically committed. */
export function storageTransactions(storage: PluginPrivateStorage): NonNullable<SandboxServices['storage']> {
  if (!storage.compareAndSet) throw new SandboxError('sandbox.storage_unsupported', '插件存储不支持原子写入');
  let chain: Promise<unknown> = Promise.resolve();
  return {
    transaction(context, mutate) {
      const run = async () => {
        await context.beforeEffect?.();
        context.signal.throwIfAborted();
        const { raw, working } = readEntries(storage);
        const before = JSON.stringify([...working]);
        const result = mutate(working);
        await context.beforeEffect?.();
        context.signal.throwIfAborted();
        const after = JSON.stringify([...working]);
        if (after !== before && !storage.compareAndSet!(ENTRIES, raw, after)) throw new SandboxError('sandbox.storage_conflict', '数据被同时修改，请重试');
        return result;
      };
      const next = chain.then(run, run);
      chain = next.then(() => undefined, () => undefined);
      return next;
    },
  };
}

function sandboxArtifacts(owner: NonNullable<PluginHostServices['artifacts']>): NonNullable<SandboxServices['artifacts']> {
  return {
    async get(context, reference) {
      await context.beforeEffect?.();
      context.signal.throwIfAborted();
      const item = owner.readOwn(reference);
      return item ? { artifact_id: item.artifact_id, version: item.version, title: item.title, payload: item.payload } : null;
    },
    async put(context, value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !['artifact_id','version','artifact_type_id','schema_version','title','media_type','subject','revision','payload'].includes(key))
        || typeof value.artifact_id !== 'string' || typeof value.version !== 'number' || typeof value.artifact_type_id !== 'string'
        || typeof value.schema_version !== 'number' || typeof value.title !== 'string' || typeof value.media_type !== 'string'
        || typeof value.revision !== 'string' || !value.subject || typeof value.subject !== 'object' || Array.isArray(value.subject)
        || typeof value.subject.kind !== 'string' || typeof value.subject.id !== 'string' || !Object.hasOwn(value, 'payload')) {
        throw new SandboxError('sandbox.invalid_input', '保存成果需要声明的类型、原对象、版本和正文');
      }
      await context.beforeEffect?.();
      context.signal.throwIfAborted();
      const { artifact, replayed } = owner.publish({ artifact_id: value.artifact_id, version: value.version,
        artifact_type_id: value.artifact_type_id, schema_version: value.schema_version, title: value.title, media_type: value.media_type,
        origin: { kind: 'pinned', subject: { kind: value.subject.kind, id: value.subject.id }, revision: value.revision },
        content: { kind: 'inline', payload: value.payload! } });
      return { artifact_id: artifact.artifact_id, version: artifact.version, replayed };
    },
  };
}

/** Same data shape as the normal broker; validation gets no writer or other service. */
export function readOnlySandboxStorage(storage: Pick<PluginPrivateStorage, "get">): NonNullable<SandboxServices["storage"]> {
  return { async transaction(context, query) {
    await context.beforeEffect?.();
    context.signal.throwIfAborted();
    return query(readEntries(storage).working);
  } };
}

type HostServices = NonNullable<PluginStartContext['services']>;
/** What the Host built for the activation that the sandbox can be given. */
export type SandboxHostServices = Pick<HostServices, 'storage' | 'project_statements' | 'database_statements' | 'projects' | 'interaction' | 'connections' | 'materials' | 'ownerFiles' | 'model' | 'imageGeneration' | 'artifacts' | 'background'>;
/** Services the caller builds itself (the platform capabilities the person approved, the network adapter): the broker still checks each call against the grants. */
export type SandboxHostExtras = Pick<SandboxServices, 'capability' | 'network' | 'scenes'> & {
  /** The instructions the package registered (`PluginDefinition.instructions`): the only prompts a model request may name (V-20). */
  instructions?: readonly InstructionPrompt[];
  /** The lane the activation's background runs go to (a second process of the same package, owned by whoever started the first), PG-017 P3. Without it `background.start` is unavailable. */
  backgroundLane?: SandboxBackgroundLane;
};

/**
 * The `SandboxServices` of one activation: its private storage, and each of its other services the Host built. A service the Host did
 * not build for this activation (its Manifest declared no tables in the project's library, for one) is absent here and the broker answers
 * a call for it with `sandbox.service_unavailable`.
 */
export function sandboxServicesFor(host: SandboxHostServices | undefined, extras: SandboxHostExtras = {}): SandboxServices {
  const storage = host?.storage;
  if (!storage) throw new SandboxError('sandbox.storage_unavailable', '插件存储尚未装配');
  return {
    storage: storageTransactions(storage),
    ...(extras.scenes ? { scenes: extras.scenes } : {}),
    ...(host.artifacts ? { artifacts: sandboxArtifacts(host.artifacts) } : {}),
    ...(host.project_statements ? { projectDatabase: sandboxDatabase(host.project_statements) } : {}),
    // The plugin's own library in the partition it runs in (`databases.partition`), the same file a built-in gets as `services.database`.
    ...(host.database_statements ? { database: sandboxDatabase(host.database_statements) } : {}),
    ...(extras.capability ? { capability: extras.capability } : {}),
    ...(extras.network ? { network: extras.network } : {}),
    // The activation's drawing of questions, cards and next steps, reached through the broker like every other service.
    ...(host.interaction ? { interaction: host.interaction } : {}),
    // Requests through the person's bound account: the Host's client, which checks the slot, the grant and the call's action itself.
    ...(host.connections ? { connections: host.connections } : {}),
    // The readers the Host built for the activation from its Manifest's `materials:*` permissions; the broker has methods for bytes, public pages (held to approved domains) and the person's own machine and saved originals.
    ...(host.materials ? { materials: host.materials } : {}),
    ...(host.projects ? { projects: host.projects } : {}),
    // The plugin's own declared files: the Host's client reduced to the four members the channel can carry (no location, no writer callback).
    ...(host.ownerFiles ? { ownerFiles: sandboxOwnerFiles(host.ownerFiles) } : {}),
    // The Host's text model for the package, which names the instructions it registered and never carries a prompt of its own (S-66).
    ...(host.model ? { model: sandboxModel(host.model, extras.instructions ?? []) } : {}),
    // The package's own model settings: the Host puts `configuration` on the model it gives a Home package (BL-491); the Manifest has no block for it.
    ...(host.model?.configuration ? { modelSettings: sandboxModelSettings(host.model.configuration) } : {}),
    // The person's image generation, the Host's client for the activation (it holds the pinning rule); the broker checks effects, address and size around it.
    ...(host.imageGeneration ? { imageGeneration: host.imageGeneration } : {}),
    // The Host's background client for accepting a run, reduced to `start`, and the lane the run happens in (S-67).
    ...(host.background && extras.backgroundLane ? { background: { client: { start: (work, options) => host.background!.start(work, options) }, lane: extras.backgroundLane } } : {}),
  };
}

/** What a definition says it needs of the Host: its Manifest, and the bodies that ride on the definition rather than the Manifest. */
export type SandboxDeclarations = Pick<PluginDefinition, 'manifest' | 'instructions' | 'methods' | 'agent_prompts' | 'agent_prompt_names' | 'agent_skills'>;

/**
 * What the sandbox does with each member of the Host's services (`PluginHostServices`), so none is left without a decision: `given` is forwarded
 * by `sandboxServicesFor` (as itself, or through the caller's own adapter for `capabilities`); `refused` has a row in `NOT_GIVEN`, and a package
 * that declares what the Host builds it from does not start; `entry` is built only for a Host entry (a start-list declaration), which a sandboxed
 * package does not have (PG-022, PG-102, PG-103, PG-104 move those declarations into the Manifest, and each then becomes `given` or `refused`);
 * `replaced` is another service in its place; `drawn` is something the Host does for the package and needs no service for.
 * The type makes a member added to the contract without a line here fail to compile.
 */
export type SandboxServiceFate = 'given' | 'refused' | 'entry' | 'replaced' | 'drawn';
export const SANDBOX_SERVICE_FATE: { readonly [Service in keyof PluginHostServices]-?: SandboxServiceFate } = Object.freeze({
  storage: 'given', project_statements: 'given', database_statements: 'given', interaction: 'given', capabilities: 'given', connections: 'given', materials: 'given', ownerFiles: 'given',
  project_database: 'replaced', ui: 'drawn', sync: 'refused', savedHistory: 'refused',
  database: 'entry', files: 'entry', imageGeneration: 'given',
  model: 'given', background: 'given', agents: 'refused', scheduler: 'refused', directory: 'refused',
  notifications: 'refused', sourcePull: 'refused', evidence: 'refused', localTools: 'refused', terminal: 'refused', vcs: 'refused', reviews: 'refused', attention: 'refused', contextLedger: 'refused', installations: 'refused', projects: 'given', personSettings: 'refused', due: 'refused', overview: 'refused', actions: 'refused', scenes: 'given', judgments: 'refused', artifacts: 'given', processItems: 'refused', events: 'refused', inputs: 'refused', outputs: 'refused',
});

export interface NotGiven {
  /** What the person who installs the package reads in the refusal. */
  readonly service: string;
  /** The Host services (`PluginHostServices`) this row stands for; none for a body that rides on the definition. */
  readonly services: ReadonlyArray<keyof PluginHostServices>;
  /** Why it is not given, in the words the person who installs the package reads. */
  readonly reason: string;
  declared(definition: SandboxDeclarations, held: readonly string[]): boolean;
}

/** Only declared, previewable producer types may use the sandbox artifact service. */
function declaresCoordination(definition: SandboxDeclarations, held: readonly string[]): boolean {
  const { artifacts, process_items, ports, events } = definition.manifest;
  return !!(artifacts.produces.some(type => !type.preview) || artifacts.consumes.length || process_items?.produces.length || process_items?.consumes.length
    || ports?.inputs.length || ports?.outputs.length || events?.publishes.length || events?.subscribes.length)
    || !artifacts.produces.length && asksFor(definition, held, ['artifact:read', 'artifact:write']);
}

/** A declared permission counts when the package cannot work without it, or when the person approved it. */
function asksFor(definition: SandboxDeclarations, held: readonly string[], permissions: readonly string[]): boolean {
  return definition.manifest.permissions.some(item => permissions.includes(item.permission) && (item.required || held.includes(item.permission)));
}

/**
 * Services a sandboxed plugin can declare and the sandbox does not give, with the slice of PG-017 that gives it. A row is deleted from
 * here in the same change that gives its service, so what stays in the list is exactly what a package asking for it is refused for.
 */
export const SANDBOX_NOT_GIVEN: readonly NotGiven[] = [
  { service: 'sync', services: ['sync'], reason: 'Portable synchronization callbacks require the Runtime library service; sandbox operations do not yet provide this protocol.', declared: definition => definition.manifest.sync !== undefined },
  { service: 'savedHistory', services: ['savedHistory'], reason: 'Passive execution-history export requires the Runtime agent-history service, which sandbox operations do not yet provide.', declared: (definition, held) => asksFor(definition, held, ['agent-history:read']) },
  { service: 'image_generation', services: [], reason: 'A sandboxed package does not write image_generation in its Manifest: it asks for image generation with effects.imageGeneration in contract.json and the Host derives the rest (PG-017 BL-491).',
    declared: definition => definition.manifest.image_generation !== undefined },
  { service: 'background', services: [], reason: 'Background jobs kept for as long as the plugin runs (background.jobs in the Manifest) are not given to sandboxed plugins until the definition can bind them to operations of the package (PG-017 BL-377); a run a command starts (background_job on an action) is.',
    declared: definition => !!definition.manifest.background?.jobs.length },
  { service: 'directory', services: ['directory'], reason: 'A person-authorized directory (directory:read) is not given to sandboxed plugins: it hands the plugin a folder of the person\'s, and has no form without paths yet (PG-017 BL-494).',
    declared: (definition, held) => asksFor(definition, held, ['directory:read']) },
  { service: 'localTools', services: ['localTools'], reason: 'Looking for command-line tools on this machine (local_tools in the Manifest, local-tools:read) is only given to plugins the Host runs itself: it answers with the paths of files outside the sandbox (PG-112, S-79).',
    declared: (definition, held) => definition.manifest.local_tools !== undefined || asksFor(definition, held, ['local-tools:read']) },
  { service: 'terminal', services: ['terminal'], reason: 'Starting an interactive terminal (terminal:run) is only given to plugins the Host runs itself: the program runs outside the sandbox with all of the person\'s rights (S-103, BL-910).',
    declared: (definition, held) => asksFor(definition, held, ['terminal:run']) },
  { service: 'vcs', services: ['vcs'], reason: 'Running version control (vcs:run) is only given to plugins the Host runs itself: the programs run outside the sandbox on the person\'s repositories (S-git-plugin-command-scope, batch 109-2).',
    declared: (definition, held) => !!definition.manifest.vcs || asksFor(definition, held, ['vcs:run']) },
  { service: 'reviews', services: ['reviews'], reason: 'Person-reviewed operations (Manifest reviews.kinds) are only given to plugins the Host runs itself: an approved execution acts on the person\'s files outside the sandbox (batch 109-2).',
    declared: (definition) => !!definition.manifest.reviews?.kinds.length },
  { service: 'sourcePull', services: ['sourcePull'], reason: 'Pulling public feeds and web queries, and reading the evidence bodies they leave (sources:pull_public_feed, sources:pull_query, evidence:read, sources:pull_connector, sources:read_repository), is not given to sandboxed plugins: it fetches through the Host\'s own transports and writes into the Home\'s evidence store, which the sandbox has no form for yet (FI-4 step 4c).',
    declared: (definition, held) => asksFor(definition, held, ['sources:pull_public_feed', 'sources:pull_query', 'evidence:read', 'sources:read_repository', 'sources:pull_connector']) },
  { service: 'evidence', services: ['evidence'], reason: 'Holding evidence bodies and deleting the ones nobody holds (evidence:collect) is only given to plugins the Host runs itself: it removes files of the Home\'s evidence store, outside a sandbox.',
    declared: (definition, held) => asksFor(definition, held, ['evidence:collect']) },
  { service: 'personSettings', services: ['personSettings', 'due'], reason: 'The person\'s own settings (person_settings in the Manifest) and per-partition due entries are only given to plugins the Host runs itself in a partition (batch 108): the settings live in the Home, outside a sandboxed package\'s data, and a due entry wakes the plugin through the Host.',
    declared: definition => definition.manifest.person_settings !== undefined },
  { service: 'overview', services: ['overview'], reason: 'Overview rows in the partition\'s main database (overview_projection with databases.project, V17 batch 108) are written inside the plugin\'s transaction on the Host\'s own connection, which a sandboxed package does not hold; a package with its own partition library writes molis_overview_rows there instead.',
    declared: definition => Boolean(definition.manifest.overview_projection?.kinds.length && definition.manifest.databases?.project && !definition.manifest.databases?.partition) },
  { service: 'scheduler', services: ['scheduler'], reason: 'Wakeups (schedule:read, schedule:write) are not given to sandboxed plugins yet (PG-017 BL-494).',
    declared: (definition, held) => asksFor(definition, held, ['schedule:read', 'schedule:write']) },
  { service: 'agents', services: ['agents'], reason: 'Running an Agent (agent:run) is not given to sandboxed plugins yet (PG-017 BL-494).',
    declared: (definition, held) => asksFor(definition, held, ['agent:run']) },
  { service: 'notifications', services: ['notifications'], reason: 'Delivering notifications (notifications:write) is not given to sandboxed plugins yet (PG-017 BL-494).',
    declared: (definition, held) => asksFor(definition, held, ['notifications:write']) },
  { service: 'attention', services: ['attention'], reason: 'Reading and writing the project\'s Inbox entries (attention:read, attention:write) is not given to sandboxed plugins yet (BL-505).',
    declared: (definition, held) => asksFor(definition, held, ['attention:read', 'attention:write']) },
  { service: 'contextLedger', services: ['contextLedger'], reason: 'Reading and writing the project\'s reference edges (context-ledger:read, context-ledger:write) is not given to sandboxed plugins yet (BL-505).',
    declared: (definition, held) => asksFor(definition, held, ['context-ledger:read', 'context-ledger:write']) },
  { service: 'installations', services: ['installations'], reason: 'Reading the installed plugins (plugins:read) is not given to sandboxed plugins yet (PG-017 BL-494).',
    declared: (definition, held) => asksFor(definition, held, ['plugins:read']) },
  { service: 'actions', services: ['actions'], reason: 'Calling the actions of others (actions:delegate) is not given to sandboxed plugins: a sandboxed package is reached as the actions it declares and calls nothing back (PG-017 BL-494).',
    declared: (definition, held) => asksFor(definition, held, ['actions:delegate']) },
  { service: 'scenes', services: [], reason: 'Running a judgment requires a signed configurable scene and a command that names it (scenes:use).',
    declared: (definition, held) => !definition.manifest.action_scenes?.length && asksFor(definition, held, ['scenes:use']) },
  { service: 'judgments', services: ['judgments'], reason: 'Reading and recording the judgment ledger of the plugin\'s own scenes (judgments:read, judgments:write) is not given to sandboxed plugins: the ledger is the Home\'s Functions library, outside a sandboxed package\'s project data (PG-032 P2).',
    declared: (definition, held) => asksFor(definition, held, ['judgments:read', 'judgments:write']) },
  { service: 'artifacts', services: ['processItems', 'events', 'inputs', 'outputs'], reason: 'Sandbox apps publish and read their own declared artifact types. Consuming other types, process items, ports and events are not available (PG-017 BL-494).',
    declared: declaresCoordination },
];

/**
 * Refuses, with `sandbox.service_not_given`, a sandboxed definition whose Manifest or bodies ask for a service the sandbox is not given,
 * before anything is built for it. Package authors then learn it when the installation starts, instead of from a call that fails
 * the first time the plugin reaches for the service.
 */
export function assertSandboxDeclarations(definition: SandboxDeclarations, held: readonly string[]): void {
  try { assertSandboxAgentDefinition(definition); }
  catch (error) { throw new SandboxError('sandbox.service_not_given', `Sandboxed plugin ${definition.manifest.plugin_id} asks for agent: ${error instanceof Error ? error.message : 'invalid sandbox text declaration'}`); }
  for (const row of SANDBOX_NOT_GIVEN) {
    if (row.declared(definition, held)) {
      throw new SandboxError('sandbox.service_not_given', `Sandboxed plugin ${definition.manifest.plugin_id} asks for ${row.service}: ${row.reason}`);
    }
  }
}
