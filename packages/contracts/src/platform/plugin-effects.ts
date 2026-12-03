/**
 * What a plugin package's code may use, which the person approves when installing it (113 X-2a): the install approval lists these, and the
 * release's permissions must cover them. All effects default to denied; installation grants must explicitly contain them.
 */
export interface PluginEffects {
  storage?: Array<'read' | 'write'>;
  /** Local ids of this package's configurable judgment scenes this command may run. */
  scenes?: string[];
  artifacts?: Array<'read' | 'write'>;
  capabilities?: string[];
  events?: string[];
  networkDomains?: string[];
  secretRefs?: string[];
  resources?: string[];
  /** The plugin's own tables in the project's library, which its Manifest declares (`databases.project`). */
  projectDatabase?: Array<'read' | 'write'>;
  /**
   * The plugin's own library in each partition it is enabled in, which its Manifest declares (`databases.partition`, batch 109-3): the
   * personal space's or a project's, the one the call runs in (`services.database`, S-partition-isolation). A package declares this or
   * `projectDatabase`, not both.
   */
  database?: Array<'read' | 'write'>;
  /** Whether the project ids the plugin already holds still exist; also needs its optional Manifest projects:exist grant. */
  projects?: Array<'exist'>;
  /** Slots of the Manifest's `connections.slots` the action sends requests through (`services.connections`); the plugin's package also declares `connections:use`. */
  connections?: string[];
  /**
   * `read`: the Host's document and file readers (`services.materials`); the plugin's package also declares `materials:read`.
   * `fetch`: `readSource`, a public https page the Host reads and answers as text (`materials:fetch`); the action also names the page's host in
   * `networkDomains`, because the person approves a page's host the way they approve a network request's.
   * `fetch_local`: `readLocalPage`, a page on this machine that the Host fetches and answers as extracted text (`materials:fetch_local`).
   * `original`: `claimOriginal`, `readOriginal` and `releaseOriginal`, the file the person handed the Host's entry, by the plugin's own key
   * (`materials:original`). The last two are never in a query.
   */
  materials?: Array<'read' | 'fetch' | 'fetch_local' | 'original'>;
  /**
   * `read`: `stat`, `list` and `read` of the files the plugin's Manifest declares (`owner_files`, PG-017 P2c); `write`: `write`, never in a query.
   * The package also declares `storage:private` and the Manifest's read and write permissions.
   */
  ownerFiles?: Array<'read' | 'write'>;
  /**
   * `read`: `choices` and `availability` of the Host's text model (`services.model`, PG-017 P1); `invoke`: `complete`, which spends the person's model
   * and is never in a query. The package also declares `model:read` or `model:invoke`; `complete` runs only inside one of its own concurrent
   * actions that declares `model:invoke`.
   */
  model?: Array<'read' | 'invoke'>;
  /**
   * The Home's model settings of this package alone (`services.model.settings`, PG-017 BL-491): `read` the view of the models the person has enabled and
   * the package's own selection; `save` chooses one of them, a command only. The package also declares nothing else: the Host derives the
   * `model:read` / `model:invoke` rows of the Manifest from this key.
   */
  modelSettings?: Array<'read' | 'save'>;
  /**
   * The Home's image generation of this package alone (`services.imageGeneration`, PG-017 BL-491): `read` lists the person's image connections and
   * inspects a slot; `generate` spends the person's image account and `bind` / `unbind` change which connection a slot uses, commands only. The Host
   * derives the Manifest's rows from this key. A connection is used only at the address the person pinned it to, and `bind` / `generate`
   * name an address among the action's approved `networkDomains`.
   */
  imageGeneration?: Array<'read' | 'generate' | 'bind'>;
  /**
   * The ids of this package's command actions the action may start in the background (`services.background.start`, PG-017 P3). Each is a
   * command of its own with no `background` effect, and the action that starts it is a command too. The package also declares the Manifest's
   * `background_job` metadata on the starting action.
   */
  background?: string[];
}
