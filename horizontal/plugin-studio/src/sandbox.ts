// Pillar three (spec §5.5): the Isolated Test Sandbox. A draft's build runs there the way an installed plugin runs (the Home's one
// ExtensionHost, a worker of its own, the same start contract and the same library client), but on its own: an empty library in a temporary
// partition of its own, its permissions granted in memory only, and nothing of the person's (no real partition, no connection, no secret,
// no sync). What it reports is feedback for the builder and the person; nothing it reports ever stops a trial install or an install.
//
// The Host implements the port (apps/local-host/src/plugin-studio-sandbox.ts); this package keeps only the shapes and the actions.

/** Something the sandbox could not do, with the plugin's own message and stack when the plugin's code threw. */
export interface StudioSandboxProblem {
  readonly code: string;
  readonly text: string;
  readonly stack?: string;
}

/** What starting a build in the sandbox showed. */
export interface StudioSandboxReport {
  /** The build was loaded and its `start` returned. */
  readonly ok: boolean;
  readonly problems: readonly StudioSandboxProblem[];
  /** The actions its start contributed, which `sandbox.invoke` can call. */
  readonly actions: readonly { readonly capability_id: string; readonly version: number }[];
  /** The views its start registered. */
  readonly views: readonly string[];
}

/** One call into the sandboxed plugin. `invalidated` lists the refresh targets the plugin sent during the call. */
export interface StudioSandboxCall {
  readonly ok: boolean;
  readonly output?: unknown;
  readonly error?: StudioSandboxProblem;
  readonly invalidated: readonly unknown[];
}

/** What preparing a live `srcdoc` preview of the draft's latest build in the sandbox returned. */
export interface StudioSandboxPreview {
  /** The build is running in the sandbox and ready to preview. */
  readonly ok: boolean;
  readonly problems: readonly StudioSandboxProblem[];
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  /** Identifies this sandbox instance; invalidated immediately on reset or draft delete (C-09). */
  readonly instance_id?: string;
  /** Whether the build includes a `client.mjs` browser module to mount in the preview iframe. */
  readonly has_client: boolean;
  /** Dedicated sandbox-only preview page URL (C-10 `srcdoc` host; openable by a headless browser too). */
  readonly preview_url?: string;
  /** Signed `client.mjs` module URL guarded by `Origin: null` + `sec-fetch-dest: script` + HMAC (C-01). */
  readonly client_url?: string;
  /** Actions contributed by the running sandbox instance. */
  readonly actions: readonly { readonly capability_id: string; readonly version: number }[];
  /** Views registered by the running sandbox instance. */
  readonly views: readonly string[];
}

export interface StudioSandboxPort {
  /** Stops what ran before for this draft, empties its sandbox and starts the current build in it. `signal` ends the caller's wait at once. */
  start(draft: { readonly build_uuid: string; readonly plugin_uuid: string; readonly build: string; readonly locale: string | null }, signal?: AbortSignal): Promise<StudioSandboxReport>;
  /** Calls one of the running build's actions; a build not started yet is started first. `signal` ends the caller's wait at once. */
  invoke(draft: { readonly build_uuid: string; readonly plugin_uuid: string; readonly build: string; readonly locale: string | null },
    call: { readonly capability_id: string; readonly version?: number; readonly input: unknown }, signal?: AbortSignal): Promise<StudioSandboxCall>;
  /** Prepares a live isolated `srcdoc` preview for the draft's latest build (starting it in the sandbox if needed). */
  preview(draft: { readonly build_uuid: string; readonly plugin_uuid: string; readonly build: string; readonly locale: string | null }, signal?: AbortSignal): Promise<StudioSandboxPreview>;
  /**
   * Stops the draft's sandbox and removes its data and staged code; the next start begins empty. It never waits behind a start or a call
   * that does not return: those are cut off.
   */
  reset(buildUuid: string): Promise<void>;
}
