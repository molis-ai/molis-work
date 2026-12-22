import { accessSync, constants } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { WebSocket } from "ws";
import { ACTION_ERROR_TEXT_KEYS, ActionError, bindActionHandler, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { VOICE_PROVIDER_ID, VOICE_SOCKET_PATH, voiceStatusAction, type VoiceAvailability, type VoiceClientMessage, type VoiceServerMessage, type VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import { bindWebSocketAuthority, hostProcess, localizeActionErrorResponse, localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { VoiceHelperConnection, VoiceInput, type VoiceHelperPort } from "@molis-ai/molis-work-service-voice";
import { readNativePluginJsonBody } from "../native-plugin-http.js";
import { servePageSocket } from "../page-socket.js";
import { writeLocalJson } from "../web-http.js";
import { resolveWebLocale } from "../web-locale.js";
import type { WebCoreAttachments } from "../web-routing.js";
import { chooseVoiceService, chosenVoiceService, voiceChoice, voiceServices } from "./voice-transcription.js";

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
    const app = path.resolve(hostProcess().nativeDirectory(), "voice/bin/Molis Work Voice Helper.app");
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
      message: localizeWebErrorMessage(error, "common.error.unavailable", resolveWebLocale(request.headers.cookie, request.headers["accept-language"])),
      ...(error.code === "voice.microphone_denied" ? { permission: "microphone" as const } : {}) });
    const dictation = voice.open(progress => progress.type === "failed" ? failed(progress.error, progress.retry) : send(progress));
    let authority: ReturnType<typeof bindWebSocketAuthority> = null;
    ws.on("message", (raw: Buffer) => {
      let message: VoiceClientMessage;
      try { message = JSON.parse(raw.toString("utf8")) as VoiceClientMessage; } catch { return; }
      if (!authority) {
        authority = message.type === "auth" ? bindWebSocketAuthority(request, controlToken, message.token, ws) : null;
        if (authority?.valid()) { send({ type: "ready", availability: voice.availability() }); return; }
        failed(new ActionError("actions.unauthenticated", "Voice socket authentication failed", { text_key: "common.error.forbidden" }), false);
        ws.close();
        return;
      }
      if (!authority.valid()) { ws.close(); return; }
      switch (message.type) {
        case "start": if (typeof message.language === "string" && message.language) dictation.start(message.language); break;
        case "finish": dictation.finish(); break;
        case "retry": dictation.retry(); break;
        case "cancel": dictation.cancel(); break;
        case "open_settings": dictation.openSettings(message.permission); break;
      }
    });
    // A page that went away has nobody to give the words to: its recording goes with it.
    ws.on("close", () => dictation.cancel());
  } });
}

const PERSON: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };

async function handleVoiceHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string, voice: VoiceInput): Promise<boolean> {
  if (url.pathname !== "/api/voice/settings" || (request.method !== "GET" && request.method !== "POST")) return false;
  try {
    if (request.method === "POST") {
      const { service } = await readNativePluginJsonBody(request, 4_000);
      const { provider_id, model_id, origin } = (service ?? {}) as Record<string, unknown>;
      if (service !== null && (typeof provider_id !== "string" || typeof model_id !== "string" || typeof origin !== "string")) {
        throw new ActionError("actions.input_invalid", "Expected a transcription service or null", { text_key: "common.error.invalid" });
      }
      chooseVoiceService(home, PERSON, service === null ? null : { provider_id: provider_id as string, model_id: model_id as string, origin: origin as string });
    }
    const settings: VoiceSettings = { availability: voice.availability(), device: voice.device, services: voiceServices(home), chosen: chosenVoiceService(home) };
    writeLocalJson(response, 200, settings);
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    writeLocalJson(response, failure.status, failure.body);
  }
  return true;
}

export interface InstalledVoiceInput {
  close(): Promise<void>;
  handleHttp(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean>;
  attach(core: WebCoreAttachments, controlToken: string): void;
}

export function installVoiceInput(localHost: object, home: string, given?: VoiceHelperPort): InstalledVoiceInput {
  const own = given ? undefined : new VoiceHelperConnection({ appPath: voiceHelperApp() }), helper = given ?? own!;
  const voice = new VoiceInput({ helper, choice: () => voiceChoice(home) });
  inputs.set(localHost, voice);
  return {
    close: async () => { if (inputs.get(localHost) === voice) inputs.delete(localHost); voice.close(); await own?.close(); },
    handleHttp: (request, response, url) => handleVoiceHttp(request, response, url, home, voice),
    attach: (core, controlToken) => serveVoiceSocket(core, controlToken, voice),
  };
}
