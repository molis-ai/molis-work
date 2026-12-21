import { realpathSync } from "node:fs";
import { requireSynchronous, type ActionAudience, type ActionDefinition, type ActionExecutionContext, type ActionMetadata, type ActionProviderRegistration, type ExactActionReference, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { AgentRunControl, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { createActionDefinition, defineAction, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale, escapeHtml, say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { studioErrors, type StudioBuildMessage, type StudioBuildResult } from "./build.js";
import { StudioDrafts, type StudioDraft } from "./drafts.js";
import { effectiveStudioSettings, PLUGIN_STUDIO_ROLE_ID, studioStandardsText, StudioSettingsStore, type EffectiveStudioSettings, type PluginStudioAdvancedSettings, type StudioAgentPort } from "./settings.js";

// The Studio's capabilities, registered once in the action catalog (113 K2-a, the action chain): the Studio page, the Assistant, MCP and
// the CLI all call these, and nothing else reaches the drafts. Each is Home-wide: drafts are the person's, not a project's.

export const PLUGIN_STUDIO_PROVIDER_ID = "system.plugin-studio";

// Pillar three (spec §5.5): the Isolated Test Sandbox contract (Host implements in apps/local-host/src/plugin-studio-sandbox.ts).
export interface StudioSandboxProblem {
  readonly code: string;
  readonly text: string;
  readonly stack?: string;
}

export interface StudioSandboxReport {
  readonly ok: boolean;
  readonly problems: readonly StudioSandboxProblem[];
  readonly actions: readonly { readonly capability_id: string }[];
  readonly views: readonly string[];
}

export interface StudioSandboxCall {
  readonly ok: boolean;
  readonly output?: unknown;
  readonly error?: StudioSandboxProblem;
  readonly invalidated: readonly unknown[];
}

export interface StudioSandboxPreview {
  readonly ok: boolean;
  readonly problems: readonly StudioSandboxProblem[];
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  readonly instance_id?: string;
  readonly has_client: boolean;
  readonly preview_url?: string;
  readonly client_url?: string;
  readonly actions: readonly { readonly capability_id: string }[];
  readonly views: readonly string[];
}

type SandboxDraftRef = { readonly build_uuid: string; readonly plugin_uuid: string; readonly build: string; readonly locale: string | null };

export interface StudioSandboxPort {
  start(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxReport>;
  invoke(draft: SandboxDraftRef, call: { readonly capability_id: string; readonly input: unknown }, signal?: AbortSignal): Promise<StudioSandboxCall>;
  preview(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxPreview>;
  reset(buildUuid: string): Promise<void>;
}

export interface SandboxPreviewSrcdocOptions {
  readonly origin: string;
  readonly clientUrl: string;
  readonly challenge: string;
  readonly buildUuid: string;
  readonly pluginUuid: string;
  readonly nonce: string;
  readonly lang: string;
}

/** Escapes `</script` and `<!--` inside inline script JSON literals so authored data cannot break out of `<script>`. */
const safeJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

/**
 * Pure HTML builder for the Isolated Test Sandbox live preview iframe (C-01 / C-10):
 * mounted ONLY inside `<iframe sandbox="allow-scripts allow-forms" srcdoc="...">` (never `allow-same-origin`).
 */
export function renderStudioSandboxPreviewSrcdoc(options: SandboxPreviewSrcdocOptions): string {
  const origin = new URL(options.origin).origin;
  const fullClient = new URL(options.clientUrl, origin);
  const exactClientPath = fullClient.origin + fullClient.pathname;
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${options.nonce}' ${exactClientPath}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const lang = escapeHtml(options.lang);
  const boot = {
    origin,
    challenge: options.challenge,
    clientUrl: fullClient.href,
    buildUuid: options.buildUuid,
    pluginUuid: options.pluginUuid,
  };
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">`
    + `<meta name="color-scheme" content="light dark">`
    + `<style>:root{color-scheme:light dark}html,body{margin:0;padding:0;min-height:100%;font:13px/1.6 system-ui,-apple-system,sans-serif;background:Canvas;color:CanvasText}#studio-sandbox-root{min-height:100%;box-sizing:border-box;padding:12px}</style>`
    + `</head><body><div id="studio-sandbox-root" data-studio-sandbox-root="true"></div><script type="module" nonce="${escapeHtml(options.nonce)}">`
    + `const BOOT=${safeJson(boot)};`
    + `const root=document.getElementById("studio-sandbox-root");`
    + `document.addEventListener?.("input",(event)=>{const el=event.target;if(!(el instanceof HTMLInputElement)||el.type!=="range"||el.dataset.slot!=="slider")return;const min=Number(el.min||0),max=Number(el.max||100),span=max-min;el.style.setProperty("--slider-progress",(span===0?0:((Number(el.value)-min)/span)*100)+"%");const out=el.closest(".mw-slider-field")?.querySelector("output");if(out)out.value=el.value;});`
    + `let port=null,seq=0;`
    + `const pending=new Map(),refreshHandlers=new Set();`
    + `function callSandbox(reference,input){return new Promise((resolve,reject)=>{if(!port){reject(new Error("Sandbox preview channel is not connected."));return;}const id=++seq;pending.set(id,{resolve,reject});const capability_id=typeof reference==="string"?reference:reference?.capability_id;port.postMessage({type:"invoke",id,capability_id,input:input??{}});});}`
    + `const sandboxHost={root,pluginId:BOOT.pluginUuid,buildUuid:BOOT.buildUuid,invokeAction:callSandbox,invoke:callSandbox,onRefresh(fn){if(typeof fn!=="function")return()=>{};refreshHandlers.add(fn);return()=>refreshHandlers.delete(fn);},showToast(message,tone){port?.postMessage({type:"toast",message:String(message??""),tone:tone??"info"});}};`
    + `window.addEventListener("message",async(event)=>{if(!event.isTrusted||port||event.source!==window.parent||event.origin!==BOOT.origin)return;const data=event.data;if(!data||data.type!=="studio-sandbox-init"||data.challenge!==BOOT.challenge||!event.ports?.[0])return;port=event.ports[0];port.onmessage=(msg)=>{const d=msg.data;if(!d)return;if(d.type==="invoke-result"){const entry=pending.get(d.id);if(!entry)return;pending.delete(d.id);if(d.ok){if(Array.isArray(d.invalidated)&&d.invalidated.length){for(const fn of refreshHandlers){try{fn({invalidated:d.invalidated});}catch{}}}entry.resolve(d.output);}else{const err=new Error(d.error?.text||"Sandbox action failed");err.code=d.error?.code||"action-failed";entry.reject(err);}}else if(d.type==="refresh"){for(const fn of refreshHandlers){try{fn(d.detail??{});}catch{}}}};port.start();`
    + `try{const {default:mount}=await import(BOOT.clientUrl);const mounted=typeof mount==="function";`
    + `if(mounted){await mount(sandboxHost);}port.postMessage({type:"ready",mounted});}`
    + `catch(error){const message=error instanceof Error?error.message:String(error);const stack=error instanceof Error&&error.stack?error.stack:"";port.postMessage({type:"error",message,stack});}});`
    + `window.parent.postMessage({type:"studio-sandbox-boot",challenge:BOOT.challenge},BOOT.origin);`
    + `</script></body></html>`;
}

const idString = { type: "string", minLength: 1 } as const;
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
const buildUuid = { type: "object", properties: { build_uuid: idString }, required: ["build_uuid"] } as const;
const okOutput = { type: "object", properties: { ok: { const: true } }, required: ["ok"] } as const;

const EVERY_CALLER: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/** Deleting and Advanced Settings writes stay person-only until unified destructive confirmation lands (C-05). */
const PERSON_ONLY: readonly ActionAudience[] = ["user"];
const STARTERS: readonly ActionAudience[] = ["user", "workflow", "mcp"];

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
  build: define<StudioBuildResult<StudioBuildMessage>>(EVERY_CALLER, "concurrent")("plugin_builder.build", "local_write", "Build a plugin draft",
    "Bundle the draft with esbuild into its adjacent build directory and return outputs, errors and notices. Never execute scripts declared by the draft.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, outputs: { type: "array", items: { type: "string" } },
      errors: { type: "array", items: message }, warnings: { type: "array", items: warning },
    }, required: ["ok", "outputs", "errors", "warnings"] }),
  package: define<{ bundle: unknown; build_ok: boolean }>()("plugin_builder.package", "query", "Package a plugin draft",
    "Package the latest build as a standard installer under the draft's own plugin ID. Hand it to the installation sheet for the person's decision. If the build had errors, still package it and clearly mark the failed build. Packaging does not install or activate it.",
    buildUuid, { type: "object", properties: { bundle: { type: "object" }, build_ok: { type: "boolean" } }, required: ["bundle", "build_ok"] }),
  settingsGet: define<StudioSettingsView>()("plugin_builder.settings.get", "query", "View advanced studio settings",
    "Read the person's advanced studio settings, the development standards effective for a role and instruction sections supplied to the creation assistant.",
    { type: "object", properties: { role_id: { type: "string" } } }, settingsView),
  settingsSave: define<StudioSettingsView>(PERSON_ONLY)("plugin_builder.settings.save", "local_write", "Save advanced studio settings",
    "Replace the person's advanced studio settings, including toggles, levels, revised standards and additional rules. They guide the assistant from the next turn and never block a build or installation.",
    { type: "object", properties: { settings: { type: "object" } }, required: ["settings"] }, settingsView),
  settingsReset: define<StudioSettingsView>(PERSON_ONLY)("plugin_builder.settings.reset", "local_write", "Restore the default development standards",
    "Reset the person's advanced studio settings to the built-in development standards.", { type: "object", properties: {} }, settingsView),
  sessionSend: define<{ session_id: string; run_id: string }>(STARTERS, "concurrent")("plugin_builder.session.send", "local_write", "Send to the creation assistant",
    "Start a turn with the person's message for this draft. The first turn creates the conversation. The creation assistant writes code only in this draft's folder and checks it in an isolated sandbox.",
    { type: "object", properties: { build_uuid: idString, text: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["build_uuid", "text"] },
    { type: "object", properties: { session_id: { type: "string" }, run_id: { type: "string" } }, required: ["session_id", "run_id"] }),
  sessionGet: define<{ session: AgentSessionView | null }>()("plugin_builder.session.get", "query", "View the creation conversation",
    "Read the draft's conversation with the creation assistant, including progress, questions and pending changes by round. Return null if no conversation has started.",
    buildUuid, { type: "object", properties: { session: { type: ["object", "null"] } }, required: ["session"] }),
  sessionControl: define<{ ok: true }>(STARTERS)("plugin_builder.session.control", "local_write", "Control the creation assistant's turn",
    "Pause, resume, stop or cancel the current turn, or switch to another configured model for subsequent work. Only the person may answer a pending question.",
    { type: "object", properties: { build_uuid: idString, run_id: idString, control: { type: "object", properties: {
      kind: { enum: ["pause", "resume", "stop", "cancel", "switch-model", "answer"] }, provider_id: idString, model_id: idString,
      pending_id: idString, pending_revision: { type: "integer" }, text: { type: "string" }, answers: { type: "array" },
    }, required: ["kind"] } }, required: ["build_uuid", "run_id", "control"] }, okOutput),
  sandboxTest: define<StudioSandboxReport>(EVERY_CALLER, "concurrent")("plugin_builder.sandbox.test", "local_write", "Test a build in the sandbox",
    "Clear this draft's isolated sandbox, install its latest build there and start it. Return startup status, registered actions and views and full errors with stacks. The sandbox uses an empty database and has no access to the person's data.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, problems: { type: "array", items: problem }, actions: { type: "array", items: { type: "object" } }, views: { type: "array", items: { type: "string" } },
    }, required: ["ok", "problems", "actions", "views"] }),
  sandboxInvoke: define<StudioSandboxCall>(EVERY_CALLER, "concurrent")("plugin_builder.sandbox.invoke", "local_write", "Run a sandbox action",
    "Run one of the draft's own actions in its isolated sandbox, starting it first if needed. Return the result or error and refresh targets emitted by this call. Only the sandbox database is used.",
    { type: "object", properties: { build_uuid: idString, capability_id: idString, input: {} }, required: ["build_uuid", "capability_id"] },
    { type: "object", properties: { ok: { type: "boolean" }, output: {}, error: problem, invalidated: { type: "array" } }, required: ["ok", "invalidated"] }),
  sandboxPreview: define<StudioSandboxPreview>(EVERY_CALLER, "concurrent")("plugin_builder.sandbox.preview", "local_write", "Preview a sandbox interface",
    "Run the latest build in the draft's isolated sandbox and return the sandbox-only srcdoc preview URL and signed script URL. Route preview actions exclusively to the sandbox. Keep real data untouched.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, problems: { type: "array", items: problem }, build_uuid: { type: "string" }, plugin_uuid: { type: "string" },
      instance_id: { type: "string" }, has_client: { type: "boolean" }, preview_url: { type: "string" }, client_url: { type: "string" },
      actions: { type: "array", items: { type: "object" } }, views: { type: "array", items: { type: "string" } },
    }, required: ["ok", "problems", "build_uuid", "plugin_uuid", "has_client", "actions", "views"] }),
  sandboxReset: define<{ ok: true }>()("plugin_builder.sandbox.reset", "local_write", "Reset the sandbox",
    "Stop this draft's sandbox and clear its database and files. The next start begins empty.", buildUuid, okOutput),
} as const;

export interface StudioSettingsView {
  readonly settings: PluginStudioAdvancedSettings;
  readonly updated_at: string | null;
  readonly effective: EffectiveStudioSettings;
  readonly prompt: string;
}

export interface PluginStudioPorts {
  agent?(): StudioAgentPort | undefined;
  sandbox?(): StudioSandboxPort | undefined;
}

export const STUDIO_ROUND_TOOLS: readonly ExactActionReference[] = [
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.build" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.test" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.invoke" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.preview" },
  { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.sandbox.reset" },
];

const draftMaterial = (item: StudioDraft) => ({
  material_id: "plugin-studio-draft",
  title: "This draft",
  text: `build_uuid: ${item.build_uuid}\nplugin_uuid: ${item.plugin_uuid}\ntitle: ${item.title}`,
});

function createDraftSerializer() {
  const sending = new Map<string, Promise<void>>();
  return async <T>(id: string, start: () => Promise<T>): Promise<T> => {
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
  };
}

function callGuard(caller: ActionExecutionContext) {
  return {
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    assertCurrent: () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
    },
  };
}

function localizeBuildResult(result: StudioBuildResult, locale: string | null): StudioBuildResult<StudioBuildMessage> {
  const errors = result.errors.map(item => ({
    code: item.code,
    ...(item.file !== undefined && { file: item.file }),
    ...(item.line !== undefined && { line: item.line }),
    text: activeUiLocale() === null ? item.code : say.text({
      owner: "workbench", key: item.text_key, ...(item.text_args && { args: textArgs(item.text_args) }),
    }, { locale }),
  }));
  return { ...result, errors, warnings: result.warnings.map(item => {
    if (!("message" in item) || !item.message) return item;
    try { return { ...item, text: say.text(item.message, { locale }) }; }
    catch { return item; }
  }) };
}

type SessionControlInput = (typeof pluginStudioActions.sessionControl) extends ActionDefinition<infer Input extends { control: unknown }, { ok: true }> ? Input["control"] : never;

function parseSessionControl(caller: ActionExecutionContext, given: SessionControlInput): AgentRunControl {
  if (given.kind === "answer" && !isDirectPerson(caller)) {
    throw studioErrors.answer_person_only("Builder question requires a direct user answer", { key: "workbench.plugin-studio.error.person-only" });
  }
  if (given.kind === "switch-model") {
    if (!given.provider_id || !given.model_id) {
      throw studioErrors.control_invalid("Model switch requires a provider and model", { key: "workbench.plugin-studio.error.select-model" });
    }
    return { kind: "switch-model", provider_id: given.provider_id, model_id: given.model_id };
  }
  if (given.kind === "answer") {
    if (!given.pending_id) {
      throw studioErrors.control_invalid("Missing question reference", { key: "workbench.plugin-studio.error.question-required" });
    }
    return {
      kind: "answer", pending_id: given.pending_id,
      ...(given.pending_revision === undefined ? {} : { pending_revision: given.pending_revision }),
      ...(given.text === undefined ? {} : { text: given.text }),
      ...(given.answers === undefined ? {} : { answers: given.answers as AgentAnswerControl["answers"] }),
    };
  }
  return { kind: given.kind };
}

/** The Studio's provider for one Home. */
export function pluginStudioActionProvider(home: string, personalPartitionRoot: () => string, ports: PluginStudioPorts = {}): ActionProviderRegistration {
  const drafts = new StudioDrafts(home, personalPartitionRoot);
  const settings = new StudioSettingsStore(home);
  const sendForDraft = createDraftSerializer();
  const requirePort = <T>(getter: (() => T | undefined) | undefined, unavailable: () => Error): T => {
    const port = getter?.();
    if (!port) throw unavailable();
    return port;
  };
  const sandbox = () => requirePort(ports.sandbox, () => studioErrors.sandbox_unavailable("Studio sandbox service unavailable", { key: "common.error.unavailable" }));
  const agent = () => requirePort(ports.agent, () => studioErrors.agent_unavailable("Studio agent service unavailable", { key: "common.error.unavailable" }));
  const sandboxed = (caller: ActionExecutionContext, buildId: string) => {
    const item = drafts.get(buildId);
    return { build_uuid: item.build_uuid, plugin_uuid: item.plugin_uuid, build: drafts.folders(item.build_uuid).build, locale: caller.locale ?? null };
  };
  const view = (saved: { settings: PluginStudioAdvancedSettings; updated_at: string | null }, roleId?: string): StudioSettingsView => {
    const effective = effectiveStudioSettings(saved.settings, roleId);
    return { ...saved, effective, prompt: studioStandardsText(effective) };
  };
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
      return localizeBuildResult(result, caller.locale ?? null);
    }),
    defineAction(pluginStudioActions.sessionSend, (caller, input) => sendForDraft(input.build_uuid, async () => {
      caller.signal?.throwIfAborted();
      const item = drafts.get(input.build_uuid), port = agent();
      const effective = effectiveStudioSettings(settings.read().settings, PLUGIN_STUDIO_ROLE_ID);
      await caller.beforeEffect();
      const started = await port.send({
        build_uuid: item.build_uuid, title: item.title, session_id: drafts.session(item.build_uuid),
        directory: realpathSync(drafts.folders(item.build_uuid).draft), task: input.text, actor_id: caller.actor_id, locale: caller.locale ?? null,
        ...(caller.call_id ? { call_id: caller.call_id } : {}), settings: effective,
        action_tools: STUDIO_ROUND_TOOLS, materials: [draftMaterial(item)], beforeEffect: caller.beforeEffect, ...(caller.signal ? { signal: caller.signal } : {}),
      });
      try { await caller.beforeEffect(); }
      catch (error) {
        await port.control(started, { kind: "cancel" }).catch(() => undefined);
        throw error;
      }
      drafts.rememberSession(item.build_uuid, started.session_id);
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
      const control = parseSessionControl(caller, input.control);
      const port = agent();
      await caller.beforeEffect();
      await port.control({ session_id: sessionId, run_id: input.run_id }, control, { beforeEffect: caller.beforeEffect, ...(caller.signal ? { signal: caller.signal } : {}) });
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.sandboxTest, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().start(sandboxed(caller, input.build_uuid), caller.signal);
    }),
    defineAction(pluginStudioActions.sandboxInvoke, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().invoke(sandboxed(caller, input.build_uuid), { capability_id: input.capability_id, input: input.input ?? {} }, caller.signal);
    }),
    defineAction(pluginStudioActions.sandboxPreview, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().preview(sandboxed(caller, input.build_uuid), caller.signal);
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
