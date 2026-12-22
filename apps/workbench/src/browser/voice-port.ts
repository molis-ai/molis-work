import { VOICE_SOCKET_PATH, type VoiceClientMessage, type VoiceServerMessage, type VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import type { UiRequestCall } from "@molis-ai/molis-work-contracts/platform/ui";
import type { VoicePort } from "@molis-ai/molis-work-design-system/voice-port";

/** Voice input as the Workbench's own page reaches it (120-2). Plugin frames have no such port and no session to open the connection with. */
const request = () => (globalThis as unknown as { molisWorkRequest: UiRequestCall }).molisWorkRequest;
const route = (path: string) => (document.body.dataset.routePrefix || "") + path;

const port: VoicePort = {
  settings: () => request()<VoiceSettings>(route("/api/voice/settings"), { method: "GET" }),
  choose: service => request()<VoiceSettings>(route("/api/voice/settings"), { body: { service } }),
  open(tell, gone) {
    const socket = new WebSocket(location.origin.replace(/^http/u, "ws") + VOICE_SOCKET_PATH);
    let over = false;
    const send = (message: VoiceClientMessage) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
    socket.addEventListener("open", () => send({ type: "auth", token: document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content || "" }));
    socket.addEventListener("message", event => { if (!over) tell(JSON.parse(String(event.data)) as VoiceServerMessage); });
    socket.addEventListener("close", () => { if (!over) { over = true; gone(); } });
    return { send, close() { over = true; socket.close(); } };
  },
  openModelSettings: () => location.assign(route("/settings/models")),
};
export function installVoicePort(): void { (globalThis as { molisVoicePort?: VoicePort }).molisVoicePort = port; }
