import { requireSynchronous, type ActionAudience, type ActionDefinition, type ActionExecutionContext, type ActionMetadata, type ActionProviderRegistration, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { createActionDefinition, defineAction, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale, say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioBuildMessage, StudioBuildResult } from "./build.js";
import { realpathSync } from "node:fs";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunControl, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { PLUGIN_STUDIO_ROLE_ID, type StudioAgentPort } from "./agent.js";
import { StudioDrafts, type StudioDraft } from "./drafts.js";
import { studioErrors } from "./errors.js";
import type { StudioSandboxCall, StudioSandboxPort, StudioSandboxPreview, StudioSandboxReport } from "./sandbox.js";
import { effectiveStudioSettings, studioStandardsText, StudioSettingsStore, type EffectiveStudioSettings, type PluginStudioAdvancedSettings } from "./settings.js";

// The Studio's capabilities, registered once in the action catalog (113 K2-a, the action chain): the Studio page, the Assistant, MCP and
// the CLI all call these, and nothing else reaches the drafts. Each is Home-wide: drafts are the person's, not a project's.

export const PLUGIN_STUDIO_PROVIDER_ID = "system.plugin-studio";

const draft = {
  type: "object",
  properties: {
    build_uuid: { type: "string" }, plugin_uuid: { type: "string" }, title: { type: "string" },
    created_at: { type: "string" }, updated_at: { type: "string" },
  },
  required: ["build_uuid", "plugin_uuid", "title", "created_at", "updated_at"],
} as const;
const message = {
  type: "object", properties: { code: { type: "string" }, file: { type: "string" }, line: { type: "number" }, text: { type: "string" } }, required: ["code", "text"],
} as const;
const warning = {
  anyOf: [message, {
    type: "object", properties: { ...message.properties, path: { type: "string" }, message: OWNED_TEXT_REF_SCHEMA }, required: ["code", "file", "path", "message"],
  }],
} as const;
const problem = { type: "object", properties: { code: { type: "string" }, text: { type: "string" }, stack: { type: "string" } }, required: ["code", "text"] } as const;
const settingsView = {
  type: "object",
  properties: { settings: { type: "object" }, updated_at: { type: ["string", "null"] }, effective: { type: "object" }, prompt: { type: "string" } },
  required: ["settings", "updated_at", "effective", "prompt"],
} as const;
const buildUuid = { type: "object", properties: { build_uuid: { type: "string", minLength: 1 } }, required: ["build_uuid"] } as const;

const EVERY_CALLER: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/**
 * The user decided (12-03) that the Assistant, workflows and external AI tools may delete a draft, asking the person first each time. Today
 * only the Assistant's own round asks before a destructive action: a workflow step runs it at once, and an MCP or gateway client (an
 * `agent:` one too) holds every permission-free system action without any grant and runs it at once. So deleting stays the person's until
 * the unified ask before destructive actions lands (113-3 P3, `check()` step 5); then it opens to every caller and this list goes.
 */
const PERSON_ONLY: readonly ActionAudience[] = ["user"];
/** Who may start or steer a builder round: everyone but an Agent round itself. */
const STARTERS: readonly ActionAudience[] = ["user", "workflow", "mcp"];

/**
 * A Home-wide action whose input type is read from its schema; only the output is written by hand. Its shape says what calling it does
 * (113-3 W1-d): reading the drafts is a query; creating a draft and building it write this Home's own files (the build only replaces the
 * draft's own build folder, nothing leaves the Home); deleting a draft removes the person's work with no way to get it back.
 */
// Drafts belong to the person, in the personal space: a plugin enabled there reaches them by that space's default, a plugin of any other space never (C-11).
const define = <Output>(audiences = EVERY_CALLER, scheduling?: ActionMetadata["scheduling"]) => <const Input extends Record<string, unknown>>(id: string, shape: ActionShape, title: string,
  description: string, input: Input, output: Record<string, unknown>): ActionDefinition<InferActionInput<Input>, Output> =>
  createActionDefinition<InferActionInput<Input>, Output>(id, shape, {
    title, description, scope: "home", space: "personal", audiences, permissions: [], subject_kinds: [],
    input_schema: input, output_schema: output, ...(scheduling ? { scheduling } : {}),
  });

export const pluginStudioActions = {
  create: define<{ draft: StudioDraft }>()("plugin_builder.drafts.create", "local_write", "Create a plugin draft",
    "Create a plugin draft in the person's own space outside any project. Assign its unique plugin ID at creation.",
    { type: "object", properties: { title: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["title"] },
    { type: "object", properties: { draft }, required: ["draft"] }),
  list: define<{ drafts: StudioDraft[] }>()("plugin_builder.drafts.list", "query", "List plugin drafts",
    "List the person's plugin drafts with the most recently changed first.",
    { type: "object", properties: {} }, { type: "object", properties: { drafts: { type: "array", items: draft } }, required: ["drafts"] }),
  get: define<{ draft: StudioDraft }>()("plugin_builder.drafts.get", "query", "Read a plugin draft",
    "Read the specified plugin draft by its draft ID.", buildUuid, { type: "object", properties: { draft }, required: ["draft"] }),
  delete: define<{ removed: boolean }>(PERSON_ONLY)("plugin_builder.drafts.delete", "destructive", "Delete a plugin draft",
    "Permanently delete one of the person's plugin drafts. Return removed: false if it no longer exists.",
    buildUuid, { type: "object", properties: { removed: { type: "boolean" } }, required: ["removed"] }),
  // Building waits on esbuild; it runs beside other calls and commits its output only after `beforeEffect` (cancel, revoke: nothing is swapped in).
  build: define<StudioBuildResult<StudioBuildMessage>>(EVERY_CALLER, "concurrent")("plugin_builder.build", "local_write", "Build a plugin draft",
    "Bundle the draft with esbuild into its adjacent build directory and return outputs, errors and notices. Never execute scripts declared by the draft.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, outputs: { type: "array", items: { type: "string" } },
      errors: { type: "array", items: message }, warnings: { type: "array", items: warning },
    }, required: ["ok", "outputs", "errors", "warnings"] }),
  // One-click install (3b): the latest build as the same package any other plugin installs from; the page hands it to the shell's install
  // sheet, where the person decides. Packaging writes nothing and installs nothing.
  package: define<{ bundle: unknown; build_ok: boolean }>()("plugin_builder.package", "query", "Package a plugin draft",
    "Package the latest build as a standard installer under the draft's own plugin ID. Hand it to the installation sheet for the person's decision. If the build had errors, still package it and clearly mark the failed build. Packaging does not install or activate it.",
    buildUuid, { type: "object", properties: { bundle: { type: "object" }, build_ok: { type: "boolean" } }, required: ["bundle", "build_ok"] }),
  // Advanced Settings (pillar two): read with what they come to for a role and the prompt section they give, so nothing about the
  // guidance the Agent works by is hidden; saving takes any shape and takes effect on the next round, nothing is refused.
  settingsGet: define<StudioSettingsView>()("plugin_builder.settings.get", "query", "View advanced studio settings",
    "Read the person's advanced studio settings, the development standards effective for a role and instruction sections supplied to the creation assistant.",
    { type: "object", properties: { role_id: { type: "string" } } }, settingsView),
  // Saving and resetting are the person's alone: what they hold is a prompt section every builder round follows, and the person's own rules
  // in it come after the standards (C-05). An Agent, a workflow or an external tool could otherwise leave lasting instructions there.
  settingsSave: define<StudioSettingsView>(PERSON_ONLY)("plugin_builder.settings.save", "local_write", "Save advanced studio settings",
    "Replace the person's advanced studio settings, including toggles, levels, revised standards and additional rules. They guide the assistant from the next turn and never block a build or installation.",
    { type: "object", properties: { settings: { type: "object" } }, required: ["settings"] }, settingsView),
  settingsReset: define<StudioSettingsView>(PERSON_ONLY)("plugin_builder.settings.reset", "local_write", "Restore the default development standards",
    "Reset the person's advanced studio settings to the built-in development standards.", { type: "object", properties: {} }, settingsView),
  // The draft's conversation with the Studio's builder (pillar one). Sending starts a round on the Home's Agent Host and returns at once;
  // the round's progress, questions and reviews are read from the conversation. The Assistant does not start Studio rounds from inside its
  // own (an Agent round starting another): the person, a workflow or an external tool does.
  sessionSend: define<{ session_id: string; run_id: string }>(STARTERS, "concurrent")("plugin_builder.session.send", "local_write", "Send to the creation assistant",
    "Start a turn with the person's message for this draft. The first turn creates the conversation. The creation assistant writes code only in this draft's folder and checks it in an isolated sandbox.",
    { type: "object", properties: { build_uuid: { type: "string", minLength: 1 }, text: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["build_uuid", "text"] },
    { type: "object", properties: { session_id: { type: "string" }, run_id: { type: "string" } }, required: ["session_id", "run_id"] }),
  sessionGet: define<{ session: AgentSessionView | null }>()("plugin_builder.session.get", "query", "View the creation conversation",
    "Read the draft's conversation with the creation assistant, including progress, questions and pending changes by round. Return null if no conversation has started.",
    buildUuid, { type: "object", properties: { session: { type: ["object", "null"] } }, required: ["session"] }),
  sessionControl: define<{ ok: true }>(STARTERS)("plugin_builder.session.control", "local_write", "Control the creation assistant's turn",
    "Pause, resume, stop or cancel the current turn, or switch to another configured model for subsequent work. Only the person may answer a pending question.",
    { type: "object", properties: { build_uuid: { type: "string", minLength: 1 }, run_id: { type: "string", minLength: 1 }, control: { type: "object", properties: {
      kind: { enum: ["pause", "resume", "stop", "cancel", "switch-model", "answer"] }, provider_id: { type: "string", minLength: 1 }, model_id: { type: "string", minLength: 1 },
      pending_id: { type: "string", minLength: 1 }, pending_revision: { type: "integer" }, text: { type: "string" }, answers: { type: "array" },
    }, required: ["kind"] } }, required: ["build_uuid", "run_id", "control"] },
    { type: "object", properties: { ok: { const: true } }, required: ["ok"] }),
  // The Isolated Test Sandbox (pillar three): the builder's checks, and the person's too. The sandbox is the Studio's own temporary space:
  // nothing in it is the person's, and what it reports never stops a trial install or an install.
  sandboxTest: define<StudioSandboxReport>(EVERY_CALLER, "concurrent")("plugin_builder.sandbox.test", "local_write", "Test a build in the sandbox",
    "Clear this draft's isolated sandbox, install its latest build there and start it. Return startup status, registered actions and views and full errors with stacks. The sandbox uses an empty database and has no access to the person's data.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, problems: { type: "array", items: problem }, actions: { type: "array", items: { type: "object" } }, views: { type: "array", items: { type: "string" } },
    }, required: ["ok", "problems", "actions", "views"] }),
  sandboxInvoke: define<StudioSandboxCall>(EVERY_CALLER, "concurrent")("plugin_builder.sandbox.invoke", "local_write", "Run a sandbox action",
    "Run one of the draft's own actions in its isolated sandbox, starting it first if needed. Return the result or error and refresh targets emitted by this call. Only the sandbox database is used.",
    { type: "object", properties: { build_uuid: { type: "string", minLength: 1 }, capability_id: { type: "string", minLength: 1 }, input: {} },
      required: ["build_uuid", "capability_id"] },
    { type: "object", properties: { ok: { type: "boolean" }, output: {}, error: problem, invalidated: { type: "array" } }, required: ["ok", "invalidated"] }),
  sandboxPreview: define<StudioSandboxPreview>(EVERY_CALLER, "concurrent")("plugin_builder.sandbox.preview", "local_write", "Preview a sandbox interface",
    "Run the latest build in the draft's isolated sandbox and return the sandbox-only srcdoc preview URL and signed script URL. Route preview actions exclusively to the sandbox. Keep real data untouched.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, problems: { type: "array", items: problem }, build_uuid: { type: "string" }, plugin_uuid: { type: "string" },
      instance_id: { type: "string" }, has_client: { type: "boolean" }, preview_url: { type: "string" }, client_url: { type: "string" },
      actions: { type: "array", items: { type: "object" } }, views: { type: "array", items: { type: "string" } },
    }, required: ["ok", "problems", "build_uuid", "plugin_uuid", "has_client", "actions", "views"] }),
  sandboxReset: define<{ ok: true }>()("plugin_builder.sandbox.reset", "local_write", "Reset the sandbox",
    "Stop this draft's sandbox and clear its database and files. The next start begins empty.", buildUuid,
    { type: "object", properties: { ok: { const: true } }, required: ["ok"] }),
} as const;

/** What the settings actions return. */
export interface StudioSettingsView {
  readonly settings: PluginStudioAdvancedSettings;
  readonly updated_at: string | null;
  readonly effective: EffectiveStudioSettings;
  readonly prompt: string;
}

/** What the Host lends the Studio: its Agent service, absent where this Host runs none. */
export interface PluginStudioPorts {
  agent?(): StudioAgentPort | undefined;
  /** The Home's Isolated Test Sandbox, absent where this Host runs no ExtensionHost. */
  sandbox?(): StudioSandboxPort | undefined;
}

/** The Studio's own actions a builder round may call: building, and the sandbox's. */
export const STUDIO_ROUND_TOOLS: readonly ExactActionReference[] = [
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.build" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.test" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.invoke" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.preview" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.reset" },
];

/** The draft a round works on, for the model: the ids its tools take. Data, not instructions. */
const draftMaterial = (draft: StudioDraft) => ({ material_id: "plugin-studio-draft", title: "This draft",
  text: `build_uuid: ${draft.build_uuid}\nplugin_uuid: ${draft.plugin_uuid}\ntitle: ${draft.title}` });

/** The Studio's provider for one Home. */
export function pluginStudioActionProvider(home: string, personalPartitionRoot: () => string, ports: PluginStudioPorts = {}): ActionProviderRegistration {
  const drafts = new StudioDrafts(home, personalPartitionRoot);
  // Serialize only the hand-off to the Agent Host for one draft, never the round itself or another draft.
  const sending = new Map<string, Promise<void>>();
  async function sendForDraft<T>(id: string, start: () => Promise<T>): Promise<T> {
    const previous = sending.get(id);
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    sending.set(id, turn);
    try {
      await previous;
      return await start();
    } finally {
      release();
      if (sending.get(id) === turn) sending.delete(id);
    }
  }
  const sandbox = () => {
    const port = ports.sandbox?.();
    if (!port) throw studioErrors.sandbox_unavailable("Studio sandbox service unavailable", { key: "common.error.unavailable" });
    return port;
  };
  const sandboxed = (buildUuid: string, locale: string | null) => {
    const draft = drafts.get(buildUuid);
    return { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: drafts.folders(draft.build_uuid).build, locale };
  };
  const agent = () => {
    const port = ports.agent?.();
    if (!port) throw studioErrors.agent_unavailable("Studio agent service unavailable", { key: "common.error.unavailable" });
    return port;
  };
  const settings = new StudioSettingsStore(home);
  const view = (saved: { settings: PluginStudioAdvancedSettings; updated_at: string | null }, roleId?: string): StudioSettingsView => {
    const effective = effectiveStudioSettings(saved.settings, roleId);
    return { ...saved, effective, prompt: studioStandardsText(effective) };
  };
  const callGuard = (caller: ActionExecutionContext) => ({
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    assertCurrent: () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
    },
  });
  const bound = [
    defineAction(pluginStudioActions.create, async (caller, input) => {
      const guard = callGuard(caller);
      guard.assertCurrent();
      return { draft: await drafts.create(input.title, guard) };
    }),
    defineAction(pluginStudioActions.list, () => ({ drafts: drafts.list() })),
    defineAction(pluginStudioActions.get, (_caller, input) => ({ draft: drafts.get(input.build_uuid) })),
    defineAction(pluginStudioActions.delete, async (caller, input) => {
      const guard = callGuard(caller);
      guard.assertCurrent();
      await guard.beforeEffect();
      // Everything of the draft goes with it: its builder round is stopped and its conversation archived, and its sandbox is stopped and
      // emptied, so nothing of a deleted draft keeps running or keeps data. Neither waits on a round or a call that does not return.
      const sessionId = isUuid(input.build_uuid) ? drafts.session(input.build_uuid) : null;
      if (sessionId) await ports.agent?.()?.end(sessionId).catch(() => undefined);
      await ports.sandbox?.()?.reset(input.build_uuid).catch(() => undefined);
      guard.assertCurrent();
      await guard.beforeEffect();
      return drafts.remove(input.build_uuid, guard);
    }),
    defineAction(pluginStudioActions.build, async (caller, input) => {
      caller.signal?.throwIfAborted();
      const result = await drafts.build(input.build_uuid, { signal: caller.signal, beforeEffect: caller.beforeEffect });
      // Keep the reference in build-result.json; resolve it for the person reading this action's response.
      const errors = result.errors.map(item => ({
        code: item.code,
        ...(item.file !== undefined && { file: item.file }),
        ...(item.line !== undefined && { line: item.line }),
        text: activeUiLocale() === null ? item.code : say.text({
          owner: "workbench", key: item.text_key, ...(item.text_args && { args: textArgs(item.text_args) }),
        }, { locale: caller.locale ?? null }),
      }));
      return { ...result, errors, warnings: result.warnings.map(item => {
        if (!("message" in item) || !item.message) return item;
        try { return { ...item, text: say.text(item.message, { locale: caller.locale ?? null }) }; }
        catch { return item; } // Headless authors can resolve the same reference with their own language pack.
      }) };
    }),
    defineAction(pluginStudioActions.sessionSend, (caller, input) => sendForDraft(input.build_uuid, async () => {
      caller.signal?.throwIfAborted();
      const draft = drafts.get(input.build_uuid), port = agent();
      const effective = effectiveStudioSettings(settings.read().settings, PLUGIN_STUDIO_ROLE_ID);
      // Cancelled or revoked before the round is handed over: no round starts and nothing is recorded. The Agent Host checks again
      // right before it hands the round to the runtime (`beforeEffect` below).
      await caller.beforeEffect();
      const started = await port.send({
        build_uuid: draft.build_uuid, title: draft.title, session_id: drafts.session(draft.build_uuid),
        // The draft's real folder: the only place the round may write (C-03; storage checked the owner folder, `folders` the rest).
        directory: realpathSync(drafts.folders(draft.build_uuid).draft), task: input.text, actor_id: caller.actor_id, locale: caller.locale ?? null,
        ...(caller.call_id ? { call_id: caller.call_id } : {}), settings: effective,
        action_tools: STUDIO_ROUND_TOOLS, materials: [draftMaterial(draft)], beforeEffect: caller.beforeEffect, ...(caller.signal ? { signal: caller.signal } : {}),
      });
      try { await caller.beforeEffect(); }
      catch (error) {
        // Cancelled once the round had started: it is cancelled too, and the conversation is not recorded for the draft.
        await port.control(started, { kind: "cancel" }).catch(() => undefined);
        throw error;
      }
      drafts.rememberSession(draft.build_uuid, started.session_id);
      return started;
    })),
    defineAction(pluginStudioActions.sessionGet, async (_caller, input) => {
      const sessionId = drafts.session(drafts.get(input.build_uuid).build_uuid);
      return { session: sessionId ? await agent().read(sessionId) : null };
    }),
    defineAction(pluginStudioActions.sessionControl, async (caller, input) => {
      caller.signal?.throwIfAborted();
      const sessionId = drafts.session(drafts.get(input.build_uuid).build_uuid);
      if (!sessionId) throw studioErrors.draft_missing("Draft has no builder session", { key: "workbench.plugin-studio.error.no-conversation" }, { build_uuid: input.build_uuid });
      const given = input.control;
      // An answer is the person's word to the builder's question; no workflow or external tool answers for them.
      if (given.kind === "answer" && !isDirectPerson(caller)) throw studioErrors.answer_person_only("Builder question requires a direct user answer", { key: "workbench.plugin-studio.error.person-only" });
      let control: AgentRunControl;
      if (given.kind === "switch-model") {
        if (!given.provider_id || !given.model_id) throw studioErrors.control_invalid("Model switch requires a provider and model", { key: "workbench.plugin-studio.error.select-model" });
        control = { kind: "switch-model", provider_id: given.provider_id, model_id: given.model_id };
      } else if (given.kind === "answer") {
        if (!given.pending_id) throw studioErrors.control_invalid("Missing question reference", { key: "workbench.plugin-studio.error.question-required" });
        // Each answer is checked by the runtime against the question it saved (`agent.answer_invalid`), not here.
        control = { kind: "answer", pending_id: given.pending_id, ...(given.pending_revision === undefined ? {} : { pending_revision: given.pending_revision }),
          ...(given.text === undefined ? {} : { text: given.text }), ...(given.answers === undefined ? {} : { answers: given.answers as AgentAnswerControl["answers"] }) };
      } else control = { kind: given.kind };
      const port = agent();
      await caller.beforeEffect();
      await port.control({ session_id: sessionId, run_id: input.run_id }, control, { beforeEffect: caller.beforeEffect, ...(caller.signal ? { signal: caller.signal } : {}) });
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.sandboxTest, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().start(sandboxed(input.build_uuid, caller.locale ?? null), caller.signal);
    }),
    defineAction(pluginStudioActions.sandboxInvoke, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().invoke(sandboxed(input.build_uuid, caller.locale ?? null),
        { capability_id: input.capability_id, input: input.input ?? {} }, caller.signal);
    }),
    defineAction(pluginStudioActions.sandboxPreview, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().preview(sandboxed(input.build_uuid, caller.locale ?? null), caller.signal);
    }),
    defineAction(pluginStudioActions.sandboxReset, async (caller, input) => {
      caller.signal?.throwIfAborted();
      await sandbox().reset(drafts.get(input.build_uuid).build_uuid);
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.package, (_caller, input) => drafts.package(input.build_uuid)),
    defineAction(pluginStudioActions.settingsGet, (_caller, input) => view(settings.read(), input.role_id)),
    defineAction(pluginStudioActions.settingsSave, (caller, input) => {
      caller.signal?.throwIfAborted();
      return view(settings.save(input.settings as PluginStudioAdvancedSettings));
    }),
    defineAction(pluginStudioActions.settingsReset, caller => {
      caller.signal?.throwIfAborted();
      settings.reset();
      return view(settings.read());
    }),
  ];
  return {
    provider: { provider_id: PLUGIN_STUDIO_PROVIDER_ID, title: "Plugin Studio", title_text: { owner: "workbench", key: "workbench.provider.plugin-studio" }, kind: "system" },
    definitions: bound.map(item => item.definition as ActionDefinition),
    handlers: bound.map(item => item.handler),
  };
}
