import { TRANSCRIPTION_MAX_BYTES } from "@molis-ai/molis-work-service-agent-host";
import { voiceErrors, type VoiceChoice } from "@molis-ai/molis-work-service-voice";
import { modelEndpointUrl } from "@molis-ai/molis-work-contracts/services/models";
import { capability, subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { VoiceServiceChoice } from "@molis-ai/molis-work-contracts/services/voice";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { configuredTranscriptionModels, modelSendBinding, recordingModelUsage, resolvePrologueInference } from "@molis-ai/molis-work-service-models";
import { homePermissionServiceFor, onHomePermissionRevoked } from "../permission-host.js";

/**
 * The transcription service the person chose for their dictation (S-voice-input). The choice is one lasting allow of the permission
 * service and is kept nowhere else: what it covers is the service, its model and the address the person saw, so withdrawing it on the
 * permission page and choosing this computer again are the same thing. A service moved to another address, switched off or without its
 * key is not the one the person agreed to: nothing is sent, and nothing else is used in its place.
 */

const HOME = { kind: "home" } as const;
const PERSON = subjectKeyOf({ kind: "human" });
const query = { scopeKey: "home", subjectKey: PERSON, capabilityPrefix: capability.voiceTranscription } as const;

type Agreed = Pick<VoiceServiceChoice, "provider_id" | "model_id" | "origin"> & { readonly grant_id: string };

function agreed(home: string): Agreed | null {
  const rows = homePermissionServiceFor(home).listGrantsSync(query).filter(row => row.capability === capability.voiceTranscription);
  const allow = rows.find(row => row.effect === "allow");
  if (!allow || rows.some(row => row.effect === "deny")) return null;
  const { provider_id, model_id, origin } = allow.coverage ?? {};
  return typeof provider_id === "string" && typeof model_id === "string" && typeof origin === "string" ? { provider_id, model_id, origin, grant_id: allow.grantId } : null;
}

type Usable = ReturnType<typeof configuredTranscriptionModels>[number];
const asChoice = ({ provider, model }: Usable): VoiceServiceChoice => ({
  provider_id: provider.provider_id, model_id: model.model_id, origin: new URL(provider.base_url).origin,
  title: `${provider.display_name} · ${model.display_name ?? model.model_id}`,
});
const matches = (choice: VoiceServiceChoice, wanted: Pick<VoiceServiceChoice, "provider_id" | "model_id" | "origin">) =>
  choice.provider_id === wanted.provider_id && choice.model_id === wanted.model_id && choice.origin === wanted.origin;

export const voiceServices = (home: string): readonly VoiceServiceChoice[] => configuredTranscriptionModels(home).map(asChoice);

export function chosenVoiceService(home: string): VoiceServiceChoice | null {
  const choice = agreed(home);
  return choice && (voiceServices(home).find(row => matches(row, choice)) ?? null);
}

/** The person chooses a service at the address they were shown, or with null this computer. */
export function chooseVoiceService(home: string, caller: PermissionCaller, wanted: Pick<VoiceServiceChoice, "provider_id" | "model_id" | "origin"> | null): void {
  const service = homePermissionServiceFor(home), current = agreed(home);
  if (!wanted) { if (current) service.applySync(caller, [{ kind: "revoke", grantId: current.grant_id }]); return; }
  const choice = voiceServices(home).find(row => matches(row, wanted));
  if (!choice) throw voiceErrors.service_unavailable("The service to choose is gone or has moved", { key: "common.voice.problem-service-unavailable" });
  const { provider_id, model_id, origin, title } = choice;
  // Another service is another agreement: the old one ends first, which also stops what is being sent to it.
  service.applySync(caller, [...(current ? [{ kind: "revoke" as const, grantId: current.grant_id }] : []), { kind: "store", effect: "allow", input: {
    scope: HOME, subjectKey: PERSON, capability: capability.voiceTranscription, origin: "explicit_grant", source: "ui_toggle",
    subjectLabel: { literal: title }, coverage: { provider_id, model_id, origin, name: title } } }]);
}

/** What the recording is sent by: the agreement, the address, and the key and connection it goes with. Any change ends the send. */
function binding(home: string): { readonly grant_id: string; readonly key: string; readonly target: Usable } | null {
  const choice = agreed(home), target = choice && configuredTranscriptionModels(home).find(row => matches(asChoice(row), choice));
  if (!choice || !target) return null;
  return { grant_id: choice.grant_id, target, key: JSON.stringify([choice.grant_id, modelSendBinding(home, { ...target, model_id: target.model.model_id })]) };
}

/** The choice as it is now. A recording made under it goes by it or nowhere, whatever is chosen before it is sent. */
export function voiceChoice(home: string): VoiceChoice {
  const agreement = agreed(home);
  if (!agreement) return "device";
  const choice = chosenVoiceService(home);
  if (!choice) return "unavailable";
  // One recording keeps this object through every try: once it was on its way, no later refusal may say that it was not sent.
  const recorded = { sending: false };
  return { title: choice.title, host: new URL(choice.origin).host, max_bytes: TRANSCRIPTION_MAX_BYTES,
    stillAgreed: () => agreed(home)?.grant_id === agreement.grant_id,
    transcribe: (recording, language, signal) => transcribe(home, agreement.grant_id, recorded, recording, language, signal) };
}

async function transcribe(home: string, agreement: string, recorded: { sending: boolean }, recording: Uint8Array, language: string, signal: AbortSignal): Promise<string> {
  const unavailable = () => voiceErrors.service_unavailable("The chosen transcription service changed since the recording was made",
    { key: recorded.sending ? "common.voice.service-changed-sending" : "common.voice.problem-service-unavailable" });
  const before = binding(home);
  if (before?.grant_id !== agreement) throw unavailable();
  const { provider, model } = before.target, keyless = provider.auth_mode === "none";
  const current = () => { if (binding(home)?.key !== before.key) throw unavailable(); };
  // Withdrawn while it is on its way: the request ends at once (C-09).
  const withdrawn = new AbortController();
  const off = onHomePermissionRevoked(home, event => { if (event.capability === capability.voiceTranscription) withdrawn.abort(unavailable()); });
  try {
    const inference = await resolvePrologueInference(home);
    // `beforeDispatch` is asked again once the service has answered: what was heard is only used from the connection it was sent on.
    return await recordingModelUsage(home, { protocol: provider.api_format, model_id: model.model_id }, () => [provider], onUsage => inference.transcribe({
      protocol: provider.api_format, endpoint: modelEndpointUrl(provider), model: model.model_id, recording,
      language: language.split("-")[0]!.toLowerCase(), signal: AbortSignal.any([signal, withdrawn.signal]), beforeDispatch: () => { current(); recorded.sending = true; },
      credential_ref: keyless ? "" : provider.credential_ref,
      resolveCredential: () => { current(); return runWithMolisWorkHome(home, () => createFileSecretStore().get(provider.credential_ref))?.trim() ?? ""; }, onUsage,
    }));
  } finally { off(); }
}
