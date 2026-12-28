import { accessSync, constants } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { WebSocket } from "ws";
import { ACTION_ERROR_TEXT_KEYS, ActionError, bindActionHandler, requireSynchronous, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { VOICE_PROVIDER_ID, VOICE_SOCKET_PATH, voiceStatusAction, type VoiceAvailability, type VoiceClientMessage, type VoiceSelection, type VoiceServerMessage, type VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import { bindWebSocketAuthority, hostProcess, localizeActionErrorResponse, localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { VoiceHelperConnection, VoiceInput, type VoiceHelperPort } from "@molis-ai/molis-work-service-voice";
import { webEffectControl } from "../authorization-settings-control.js";
import { readNativePluginJsonBody } from "../native-plugin-http.js";
import { servePageSocket } from "../page-socket.js";
import type { HostActionClients, HostProjects } from "../project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "../web-entry-actions.js";
import { writeLocalJson } from "../web-http.js";
import { resolveWebLocale } from "../web-locale.js";
import type { WebCoreAttachments } from "../web-routing.js";
import { chooseVoiceService, voiceChoice, voiceServices } from "./voice-transcription.js";

/** The Host's side of voice input (120-2): its page connection, the person's choice of what turns speech into text, and its one directory entry. */

const inputs = new WeakMap<object, VoiceInput>();
const NONE: VoiceAvailability = { available: false, problem: "missing" };

/** Whether voice input can be used now, for the pages and plugins that offer it. No action starts a recording (S-voice-input). */
export function voiceInputProvider(localHost: object): ActionProviderRegistration {
  return { provider: { provider_id: VOICE_PROVIDER_ID, title: "Voice input", title_text: { owner: "workbench", key: "workbench.provider.voice" }, kind: "system" },
    definitions: [voiceStatusAction],
    handlers: [bindActionHandler(voiceStatusAction, () => {
      const now = inputs.get(localHost)?.availability() ?? NONE;
      return now.available ? { available: true, route: now.route.kind, problem: null } : { available: false, route: null, problem: now.problem };
    })] };
}

function voiceHelperApp(): string | null {
  const override = process.env.MOLIS_WORK_VOICE_HELPER;
  if (override) return override;
  if (process.platform !== "darwin") return null;
  try {
    const app = path.resolve(hostProcess().nativeDirectory(), "voice/dist/Molis Work Voice Helper.app");
    accessSync(path.join(app, "Contents/MacOS/voice-helper"), constants.X_OK);
    return app;
  } catch { return null; }
}

/** Longer than any message a page sends: the token of the first one, or a language. */
const MESSAGE_BYTES = 8 * 1024;

function serveVoiceSocket(core: WebCoreAttachments, controlToken: string, voice: VoiceInput): void {
  servePageSocket(core, { path: VOICE_SOCKET_PATH, maxPayload: MESSAGE_BYTES, connected(ws: WebSocket, request) {
    const send = (message: VoiceServerMessage) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };
    const failed = (error: ActionError, retry: boolean) => send({ type: "failed", code: error.code, retry, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)],
      message: localizeWebErrorMessage(error, "common.error.unavailable", resolveWebLocale(request.headers.cookie, request.headers["accept-language"])) });
    const dictation = voice.open(progress => progress.type === "failed" ? failed(progress.error, progress.retry) : send(progress));
    let authority: ReturnType<typeof bindWebSocketAuthority> = null;
    let offered: VoiceSelection | undefined;
    ws.on("message", (raw: Buffer) => {
      let message: VoiceClientMessage;
      try { message = JSON.parse(raw.toString("utf8")) as VoiceClientMessage; } catch { return; }
      if (!message) return;
      if (!authority) {
        authority = message.type === "auth" ? bindWebSocketAuthority(request, controlToken, message.token, ws) : null;
        if (authority?.valid()) {
          const { availability, chosen } = voice.selection();
          offered = { availability, chosen };
          send({ type: "ready", ...offered });
          return;
        }
        failed(new ActionError("actions.unauthenticated", "Voice socket authentication failed", { text_key: "common.error.forbidden" }), false);
        ws.close();
        return;
      }
      if (!authority.valid()) { ws.close(); return; }
      switch (message.type) {
        case "start": if (offered && typeof message.language === "string" && message.language) dictation.start(message.language, offered); break;
        case "finish": dictation.finish(); break;
        case "retry": dictation.retry(); break;
        case "open_settings": dictation.openSettings(); break;
      }
    });
    // The page let go, or went away and has nobody to give the words to: its recording goes with it.
    ws.on("close", () => dictation.cancel());
  } });
}

const PERSON: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };

interface VoiceSettingsEntry {
  readonly home: string;
  readonly voice: VoiceInput;
}

export interface VoiceHttpOptions {
  readonly host?: Pick<HostActionClients, "actionClient" | "homeActionClient"> & Pick<HostProjects, "lifecycle">;
  readonly assertAccountCurrent?: () => void;
}

const voiceDoor = webEntryDoor<VoiceSettingsEntry>("voice");

function readVoiceSettings(entry: VoiceSettingsEntry): VoiceSettings {
  return {
    ...entry.voice.selection(),
    device: entry.voice.device,
    services: voiceServices(entry.home),
  };
}

export const voiceSettingsActions = {
  read: voiceDoor.define({
    capability_id: "voice.settings.read",
    scope: "home",
    effect: "read",
    title: "Read voice input settings",
    description: "Read local voice input availability, device status, and configured transcription service choices.",
    input_schema: { type: "object", properties: {} },
  }, (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return readVoiceSettings(entry);
  }),
  write: voiceDoor.define({
    capability_id: "voice.settings.write",
    scope: "home",
    effect: "local_write",
    title: "Choose voice transcription service",
    description: "Choose a configured transcription service or reset voice transcription back to this device.",
    input_schema: {
      type: "object",
      properties: {
        service: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              properties: {
                provider_id: { type: "string" },
                model_id: { type: "string" },
                origin: { type: "string" },
              },
              required: ["provider_id", "model_id", "origin"],
            },
          ],
        },
      },
      required: ["service"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    chooseVoiceService(entry.home, caller, input.service);
    return readVoiceSettings(entry);
  }),
};

/**
 * Page-only voice settings provider (`audiences: ["user"]`). Kept separate from `system.voice` so `S-voice-input`
 * (`system.voice` exposing solely `voice.status.read`) stays intact while settings writes flow through `ActionService`.
 */
export const voiceSettingsProvider = (): ActionProviderRegistration =>
  webEntryProvider("system.voice.settings", "语音输入设置", Object.values(voiceSettingsActions), { owner: "workbench", key: "workbench.provider.voice" });

export async function handleVoiceHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string, voice: VoiceInput, options?: VoiceHttpOptions): Promise<boolean> {
  if (url.pathname !== "/api/voice/settings" || (request.method !== "GET" && request.method !== "POST")) return false;
  const control = webEffectControl(request, response, options?.host, options?.assertAccountCurrent);
  const assertWorkbench = () => {
    control.assertCurrent();
    if (request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
      throw new ActionError("actions.forbidden", "Voice settings belong to the person's own page", { text_key: "common.error.forbidden" });
    }
  };
  const entry: VoiceSettingsEntry = { home, voice };
  const call = options?.host ? { host: options.host, request, entry, signal: responseAbortSignal(response), assertCurrent: assertWorkbench } : undefined;
  try {
    assertWorkbench();
    let settings: VoiceSettings;
    if (request.method === "POST") {
      const { service } = await readNativePluginJsonBody(request, 4_000);
      assertWorkbench();
      const { provider_id, model_id, origin } = (service ?? {}) as Record<string, unknown>;
      if (service !== null && (typeof provider_id !== "string" || typeof model_id !== "string" || typeof origin !== "string")) {
        throw new ActionError("actions.input_invalid", "Expected a transcription service or null", { text_key: "common.error.invalid" });
      }
      const selected = service === null ? null : { provider_id: provider_id as string, model_id: model_id as string, origin: origin as string };
      if (call) {
        settings = await voiceDoor.invoke(call, voiceSettingsActions.write.definition, { service: selected });
      } else {
        chooseVoiceService(home, PERSON, selected);
        settings = readVoiceSettings(entry);
      }
    } else {
      settings = call
        ? await voiceDoor.invoke(call, voiceSettingsActions.read.definition, {})
        : readVoiceSettings(entry);
    }
    assertWorkbench();
    writeLocalJson(response, 200, settings);
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    writeLocalJson(response, failure.status, failure.body);
  } finally {
    control.dispose();
  }
  return true;
}

export interface InstalledVoiceInput {
  close(): Promise<void>;
  handleHttp(request: IncomingMessage, response: ServerResponse, url: URL, options?: VoiceHttpOptions): Promise<boolean>;
  attach(core: WebCoreAttachments, controlToken: string): void;
}

export function installVoiceInput(localHost: object, home: string, given?: VoiceHelperPort): InstalledVoiceInput {
  const own = given ? undefined : new VoiceHelperConnection({ appPath: voiceHelperApp() }), helper = given ?? own!;
  const voice = new VoiceInput({ helper, choice: () => voiceChoice(home) });
  inputs.set(localHost, voice);
  return {
    close: async () => { if (inputs.get(localHost) === voice) inputs.delete(localHost); voice.close(); await own?.close(); },
    handleHttp: (request, response, url, options) => handleVoiceHttp(request, response, url, home, voice, options),
    attach: (core, controlToken) => serveVoiceSocket(core, controlToken, voice),
  };
}
